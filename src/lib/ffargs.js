// The ffmpeg command lines. Pure.
//
// Two kinds of process. A feeder plays one video at its own speed and writes it out in the
// stream's one format (size, frame rate, codec settings). The pusher stays up for the whole
// broadcast, takes what the feeders write one after another, and sends it to Twitch
// unchanged. Twitch sees one unbroken stream however many videos go by.

export const ENCODERS = ['libx264', 'h264_qsv', 'h264_vaapi', 'h264_nvenc', 'h264_amf'];

function videoEncoder(s) {
  const fps = s.fps;
  const rate = ['-b:v', `${s.videoBitrateK}k`, '-maxrate', `${s.videoBitrateK}k`, '-bufsize', `${s.videoBitrateK * 2}k`];
  const gop = ['-g', String(fps * 2), '-keyint_min', String(fps * 2)]; // a keyframe every 2 seconds, as Twitch asks
  switch (s.encoder) {
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'medium', '-profile:v', 'high', ...rate, ...gop, '-bf', '2'];
    case 'h264_vaapi':
      return ['-c:v', 'h264_vaapi', '-profile:v', 'high', ...rate, ...gop, '-bf', '2'];
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'cbr', '-profile:v', 'high', ...rate, ...gop, '-bf', '2'];
    case 'h264_amf':
      // AMD on Windows. No B-frames: older cards refuse them for H.264.
      return ['-c:v', 'h264_amf', '-usage', 'transcoding', '-quality', 'balanced', '-rc', 'cbr', '-profile:v', 'high', ...rate, ...gop];
    default:
      return ['-c:v', 'libx264', '-preset', s.preset || 'veryfast', '-profile:v', 'high', ...rate, ...gop, '-sc_threshold', '0', '-bf', '2'];
  }
}

// Enhanced Broadcasting: one quality of several, with the settings Twitch asked for (a track
// from lib/enhanced.js, whose values were all checked there). Every option names its own
// video stream, since each quality has its own size, rate and bitrate. The keyframes are
// forced onto the same moments in every quality (a fixed distance, none added at a scene
// change), which is what lets a viewer's player change quality without a stutter.
function trackEncoder(t, i) {
  const v = (name) => `-${name}:v:${i}`;
  const gop = String(Math.round(t.fps * t.keyintSec));
  const rate = [v('b'), `${t.bitrateK}k`, v('maxrate'), `${t.bitrateK}k`, v('bufsize'), `${t.bitrateK * 2}k`, v('g'), gop, v('bf'), String(t.bf)];
  switch (t.encoder) {
    case 'h264_nvenc':
      return [v('c'), 'h264_nvenc', v('preset'), t.preset || 'p5', v('tune'), t.tune || 'hq', v('profile'), t.profile, v('rc'), 'cbr', ...rate,
        v('forced-idr'), '1', v('strict_gop'), '1', v('no-scenecut'), '1',
        ...(t.multipass ? [v('multipass'), t.multipass] : []),
        ...(t.lookahead ? [v('rc-lookahead'), '4'] : []),
        ...(t.aq ? [v('spatial-aq'), '1'] : [])];
    case 'h264_qsv':
      return [v('c'), 'h264_qsv', v('preset'), t.preset || 'medium', v('profile'), t.profile, ...rate, v('forced_idr'), '1'];
    case 'h264_vaapi':
      return [v('c'), 'h264_vaapi', v('rc_mode'), 'CBR', v('profile'), t.profile, ...rate];
    case 'h264_amf':
      return [v('c'), 'h264_amf', v('usage'), 'transcoding', v('quality'), t.preset || 'balanced', v('rc'), 'cbr', v('profile'), t.profile, ...rate];
    default:
      return [v('c'), 'libx264', v('preset'), t.preset || 'veryfast', v('profile'), t.profile, ...rate, v('keyint_min'), gop, v('sc_threshold'), '0'];
  }
}

// The picture at the stream's size, split into the qualities: each brought to its own rate
// and size, the full one untouched. The corner tag and the fade are put on once, before the
// split, so every quality carries them.
function tracksGraph(s, overlay, input, fade) {
  const soft = { ...s, encoder: 'libx264' }; // the picture is made on the processor, whatever encodes it
  const first = overlay
    ? overlayGraph(soft, overlay, input, fade).replace(/\[out\]$/, '[pic]')
    : `[0:v:0]${fitFilter(s)}${fadeFilters(fade).video},format=yuv420p[pic]`;
  const n = s.tracks.length;
  const parts = [first, `[pic]split=${n}${s.tracks.map((_, i) => `[p${i}]`).join('')}`];
  s.tracks.forEach((t, i) => {
    const steps = [];
    if (Math.abs(t.fps - s.fps) > 0.01) steps.push(`fps=${t.fpsText}`);
    if (t.width !== s.width || t.height !== s.height) steps.push(`scale=${t.width}:${t.height}:flags=bicubic`, 'setsar=1');
    if (t.encoder === 'h264_qsv') steps.push('format=nv12');
    if (t.encoder === 'h264_vaapi') steps.push('format=nv12', 'hwupload');
    parts.push(`[p${i}]${steps.join(',') || 'null'}[v${i}]`);
  });
  return parts.join(';');
}
export const hasTracks = (s) => !!(s && Array.isArray(s.tracks) && s.tracks.length > 1);

// The picture brought to the stream's size and rate, then handed to the encoder in the form it takes.
function fitFilter(s) {
  const { width: w, height: h, fps } = s;
  return `scale=${w}:${h}:force_original_aspect_ratio=decrease:flags=bicubic,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${fps}`;
}
function encoderFormat(s) {
  if (s.encoder === 'h264_vaapi') return 'format=nv12,hwupload';
  if (s.encoder === 'h264_qsv') return 'format=nv12';
  return 'format=yuv420p';
}

// The corner tag is a small picture laid over the video. Its file is read again ten times for
// every second of video (a looped picture is opened afresh for every frame), so a new file
// changes what is on screen while the video plays, about three seconds later. The video's end
// ends the output; the picture never ends.
//
// The video is put in the encoder's own pixel format first and the tag is laid onto that.
// Laying it on before the change of format meant a second pass over every whole frame, which
// took an Intel N100 from 3.1 times real time to 1.9 and below real time on a heavy recording.
const OVERLAY_FPS = 10;
function overlayInput(overlay) {
  return overlay ? ['-f', 'image2', '-loop', '1', '-framerate', String(OVERLAY_FPS), '-i', overlay.file] : [];
}
// A fade from black at the start of a video and to black at its end, picture and sound.
//   fade: { sec, end } sec is how long each fade takes; end is how many seconds this run of
//   the video lasts, or null when that is not known for sure, and then it only fades in.
// The fade out is over half a second before the end, so a length that is out by a rounded
// second never cuts it off; a video too short for both fades gets neither at its end.
// A wrong `end` would leave the rest of a video black, so it is only given for a file whose
// length was measured.
export function fadeFilters(fade) {
  const sec = fade && fade.sec > 0 ? Number(fade.sec) : 0;
  if (!sec) return { video: '', audio: '' };
  const out = fade.end > sec * 3 + 1 ? (fade.end - sec - 0.5).toFixed(2) : null;
  return {
    video: `,fade=t=in:st=0:d=${sec}${out ? `,fade=t=out:st=${out}:d=${sec}` : ''}`,
    audio: `,afade=t=in:st=0:d=${sec}${out ? `,afade=t=out:st=${out}:d=${sec}` : ''}`,
  };
}

function overlayGraph(s, overlay, input, fade = null) {
  const hw = s.encoder === 'h264_vaapi' || s.encoder === 'h264_qsv';
  const main = `[0:v:0]${fitFilter(s)},format=${hw ? 'nv12' : 'yuv420p'}[main]`;
  const tag = `[${input}:v]scale=${overlay.width}:-1,format=yuva420p[tag]`;
  const upload = s.encoder === 'h264_vaapi' ? ',hwupload' : '';
  return `${main};${tag};[main][tag]overlay=x=${overlay.x}:y=${overlay.y}:shortest=1:format=yuv420${fadeFilters(fade).video}${upload}[out]`;
}

// The same picture made on the Intel graphics chip from the file to the encoder, so the
// processor only moves the sound. Asked for by the owner on 2026-12-30: with the picture
// decoded, fitted, tagged and faded in software an Intel N100 ran three of its four
// cores at 80 to 96 C and only the encoding was on the chip.
//
// The chain is the one Jellyfin runs on this same ffmpeg build: decoded as VAAPI surfaces,
// brought to the stream's size there, handed to Quick Sync without a copy (hwmap), and the
// tag laid on by overlay_qsv from a small picture sent up to the chip. There is no fade on
// the chip, so the fade is a second layer: a small black picture stretched over the whole
// frame whose see-through value goes from solid to clear at the start and back at the end.
// Nothing here can pad, so it is only used for a picture of the stream's own shape (gpuFits).
const GPU_TAG = 'format=bgra,hwupload=derive_device=qsv:extra_hw_frames=64';
function gpuDevice(s) {
  return [
    '-init_hw_device', `vaapi=va:${s.vaapiDevice || '/dev/dri/renderD128'}`, '-init_hw_device', 'qsv=qs@va', '-filter_hw_device', 'qs',
    '-hwaccel', 'vaapi', '-hwaccel_device', 'va', '-hwaccel_output_format', 'vaapi',
  ];
}
// How solid the black layer is at each moment, 0 to 255: solid at the start and clear after
// `sec`, and when the end is known clear until `sec` before it and solid from then on.
export function veilAlpha(fade) {
  const sec = fade && fade.sec > 0 ? Number(fade.sec) : 0;
  if (!sec) return '';
  const out = fade.end > sec * 3 + 1 ? (fade.end - sec - 0.5).toFixed(2) : null;
  const level = out ? `max(1-T/${sec}\\,(T-${out})/${sec})` : `1-T/${sec}`;
  return `255*clip(${level}\\,0\\,1)`;
}
function gpuGraph(s, overlay, input, fade = null, end = 'out', spare = 24) {
  const { width: w, height: h, fps } = s;
  const parts = [`[0:v:0]scale_vaapi=w=${w}:h=${h}:format=nv12:extra_hw_frames=${spare},fps=${fps},hwmap=derive_device=qsv,format=qsv[main]`];
  let last = 'main';
  if (overlay) {
    parts.push(`[${input}:v]scale=${overlay.width}:-1,${GPU_TAG}[tag]`);
    parts.push(`[${last}][tag]overlay_qsv=x=${overlay.x}:y=${overlay.y}:shortest=1[tagged]`);
    last = 'tagged';
  }
  const alpha = veilAlpha(fade);
  if (alpha) {
    parts.push(`color=c=black:s=32x32:r=${fps},format=gbrap,geq=r=0:g=0:b=0:a=${alpha},${GPU_TAG}[veil]`);
    parts.push(`[${last}][veil]overlay_qsv=x=0:y=0:w=${w}:h=${h}:shortest=1[faded]`);
    last = 'faded';
  }
  // The last label is always the same, whatever the last step was.
  return parts.join(';').replace(new RegExp(`\\[${last}\\]$`), `[${end}]`);
}

// Enhanced Broadcasting on the chip: the picture made as above, then split, and each smaller
// quality brought to its own rate and size there too, so no frame comes back to the
// processor. Written from ffmpeg's documentation and not yet run on an Intel chip. A video
// this fails on is played again the software way (player.js).
function gpuTracksGraph(s, overlay, input, fade = null) {
  const n = s.tracks.length;
  const parts = [gpuGraph(s, overlay, input, fade, 'pic', 64), `[pic]split=${n}${s.tracks.map((_, i) => `[p${i}]`).join('')}`];
  s.tracks.forEach((t, i) => {
    const steps = [];
    if (Math.abs(t.fps - s.fps) > 0.01) steps.push(`fps=${t.fpsText}`);
    if (t.width !== s.width || t.height !== s.height) steps.push(`scale_qsv=w=${t.width}:h=${t.height}`);
    parts.push(`[p${i}]${steps.join(',') || 'null'}[v${i}]`);
  });
  return parts.join(';');
}

// Whether the chip can take this file's picture all the way. `info` is what parseProbe read.
// The codecs and forms are the ones an Intel chip of the last several years decodes; a file
// it turns out not to take fails at once and is played the software way (player.js).
const GPU_FORMS = {
  h264: ['yuv420p', 'yuvj420p'],
  hevc: ['yuv420p', 'yuvj420p', 'yuv420p10le'],
  vp9: ['yuv420p', 'yuv420p10le'],
  av1: ['yuv420p', 'yuv420p10le'],
};
export function gpuFits(s, info) {
  if (!s || s.encoder !== 'h264_qsv' || s.gpuPicture === false) return false;
  if (hasTracks(s) && !s.tracks.every((t) => t.encoder === 'h264_qsv')) return false;
  if (!info || !info.width || !info.height) return false;
  if (!(GPU_FORMS[info.codec] || []).includes(info.pix)) return false;
  if (info.rotated || info.stretched) return false;
  // The same shape as the stream, to within one part in a hundred (1366x768 and 1920x1088 are let through).
  return Math.abs(info.width * s.height - info.height * s.width) <= 0.01 * info.height * s.width;
}

// s.tracks, when there are several, are the qualities of Enhanced Broadcasting: the feeder
// then writes that many video streams, the full picture first, and the one sound.
function outputArgs(s, audioInput, overlay = null, fade = null, gpu = false) {
  const f = fadeFilters(fade);
  const many = hasTracks(s);
  const picture = many
    ? ['-filter_complex', (gpu ? gpuTracksGraph : tracksGraph)(s, overlay, audioInput + 1, fade), ...s.tracks.flatMap((_, i) => ['-map', `[v${i}]`])]
    : gpu
    ? ['-filter_complex', gpuGraph(s, overlay, audioInput + 1, fade), '-map', '[out]']
    : overlay
    ? ['-filter_complex', overlayGraph(s, overlay, audioInput + 1, fade), '-map', '[out]']
    : ['-map', '0:v:0', '-vf', `${fitFilter(s)}${f.video},${encoderFormat(s)}`];
  return [
    ...picture, '-map', `${audioInput}:a:0`, '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
    ...(many ? s.tracks.flatMap(trackEncoder) : videoEncoder(s)),
    '-c:a', 'aac', '-b:a', `${s.audioBitrateK}k`, '-ar', '48000', '-ac', '2', '-af', `aresample=async=1000${f.audio}`,
    '-max_muxing_queue_size', '1024',
    // Each video starts its own run of packets; the mark tells the pusher that is meant.
    '-f', 'mpegts', '-mpegts_flags', '+initial_discontinuity', '-muxdelay', '0', '-muxpreload', '0', 'pipe:1',
  ];
}

const HEAD = ['-hide_banner', '-nostdin', '-loglevel', 'error', '-nostats', '-progress', 'pipe:2'];
const SILENCE = ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];

function device(s) {
  const vaapi = hasTracks(s) ? s.tracks.some((t) => t.encoder === 'h264_vaapi') : s.encoder === 'h264_vaapi';
  return vaapi ? ['-vaapi_device', s.vaapiDevice || '/dev/dri/renderD128'] : [];
}

// Two tiny video streams into one FLV that goes nowhere: whether this ffmpeg can send
// several qualities in one stream at all. ffmpeg learned that with version 8; an older one
// refuses the second stream before it writes anything.
export function muxTrialArgs() {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=64x64:r=5', '-frames:v', '2',
    '-filter_complex', '[0:v]split=2[a][b]', '-map', '[a]', '-map', '[b]', '-c:v', 'libx264', '-preset', 'ultrafast', '-f', 'flv', 'pipe:1'];
}

// What ffmpeg says about the VAAPI device when asked to open it: the driver's own name and
// version are in there.
export function driverTrialArgs(s = {}) {
  return ['-hide_banner', '-nostdin', '-v', 'verbose', '-init_hw_device', `vaapi=va:${s.vaapiDevice || '/dev/dri/renderD128'}`, '-f', 'lavfi', '-i', 'color=s=16x16:r=1', '-frames:v', '1', '-f', 'null', '-'];
}
export function parseDriver(text) {
  const m = /VAAPI driver:\s*(.+?)\.?\s*$/m.exec(String(text || ''));
  return m ? m[1].trim() : '';
}

// Half a second of a moving test picture through the encoder into nothing, with the settings
// a video gets: whether this machine can encode that way at all (the Encoder setting's
// Automatic, see lib/encoder-pick.js). Not read at the speed it plays, so it is over at once.
export function trialArgs(s) {
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', ...device(s),
    '-f', 'lavfi', '-i', `testsrc2=s=${s.width}x${s.height}:r=${s.fps}`, '-frames:v', String(Math.max(10, Math.round(s.fps / 2))),
    '-vf', encoderFormat(s), ...videoEncoder(s), '-an', '-f', 'null', '-'];
}

// One video, from startSec on. A file with no sound gets silence, so every video has both.
// overlay: { file, x, y, width } lays the corner tag over the picture.
// fade: { sec, end } fades it in from black and, when its end is known, out to black.
// gpu: the picture is made on the graphics chip (see gpuGraph); the caller has asked gpuFits.
export function feederArgs(s, file, { startSec = 0, hasAudio = true, overlay = null, fade = null, gpu = false } = {}) {
  const seek = startSec > 0 ? ['-ss', String(Math.floor(startSec))] : [];
  const dev = gpu ? gpuDevice(s) : device(s);
  if (hasAudio) return [...HEAD, ...dev, '-re', ...seek, '-i', file, ...overlayInput(overlay), ...outputArgs(s, 0, overlay, fade, gpu)];
  return [...HEAD, ...dev, '-re', ...seek, '-i', file, ...SILENCE, ...overlayInput(overlay), '-shortest', ...outputArgs(s, 1, overlay, fade, gpu)];
}

// Whether a standby file is a video (played on a loop) and not a still picture.
export function isVideoFile(path) {
  return /\.(mp4|m4v|mov|mkv|webm|avi|ts|flv)$/i.test(String(path || '').trim());
}

// Where a standby video is after a stretch that began at startSec has played for a while. One
// no longer than a stretch always begins at its start, and so does one that is nearly over.
export function standbyResume(video, startSec, played, seconds) {
  if (!(video.duration > seconds)) return 0;
  const at = (startSec + Math.max(0, played)) % video.duration;
  return video.duration - at < 2 ? 0 : at;
}

// What is sent while there is nothing to play: a video on a loop or a picture if one was
// chosen, else a dark screen. It goes out a stretch at a time, so a video is given where the
// stretch before it stopped (startSec) and carries on from there.
//   video  { duration, hasAudio } when the file is a video
export function standbyArgs(s, { seconds = 15, image = '', video = null, startSec = 0 } = {}) {
  if (image && video) {
    // Started partway in, a stretch stops at the video's end and the next starts it over.
    // Started at the beginning it is looped, which is what plays a short clip over and over.
    // Never both: ffmpeg asked to start partway in and loop sat for most of a minute at the
    // video's end before going on (seen with a 20 minute webm).
    const from = video.duration > seconds ? startSec % video.duration : 0;
    const partway = from >= 0.05;
    const input = partway ? ['-re', '-ss', from.toFixed(2), '-i', image] : ['-re', '-stream_loop', '-1', '-i', image];
    const length = String(partway ? Math.min(seconds, Math.max(1, Math.round(video.duration - from))) : seconds);
    if (video.hasAudio) return [...HEAD, ...device(s), ...input, '-t', length, ...outputArgs(s, 0)];
    return [...HEAD, ...device(s), ...input, ...SILENCE, '-t', length, ...outputArgs(s, 1)];
  }
  const picture = image
    ? ['-re', '-loop', '1', '-framerate', String(s.fps), '-i', image]
    : ['-re', '-f', 'lavfi', '-i', `color=c=0x14141a:s=${s.width}x${s.height}:r=${s.fps}`];
  return [...HEAD, ...device(s), ...picture, ...SILENCE, '-t', String(seconds), ...outputArgs(s, 1)];
}

// Where the stream goes. Anything that is not an rtmp address is taken as a file to write,
// which is how the pipeline is tried without going live.
// tracks: how many video streams the feeders write (several with Enhanced Broadcasting). All
// of them go out in the one stream. The Windows app's own ffmpeg (9.1) writes that the way
// Twitch reads it; an old one (6.1) refuses a second video stream.
export function pusherArgs(target, { tracks = 1 } = {}) {
  const video = [];
  for (let i = 0; i < Math.max(1, tracks); i += 1) video.push('-map', `0:v:${i}`);
  return [
    '-hide_banner', '-nostdin', '-loglevel', 'warning', '-nostats',
    '-f', 'mpegts', '-i', 'pipe:0',
    ...video, '-map', '0:a:0', '-c', 'copy',
    ...(isPreview(target)
      ? ['-f', 'null', '-']
      : ['-f', 'flv', '-flvflags', 'no_duration_filesize', ...(isRtmp(target) ? [] : ['-y']), target]),
  ];
}

// "preview" as the server plays everything as it would for Twitch and sends it nowhere;
// the stream is then watched at /preview.ts.
// ffmpeg itself could not be started (the program is missing, or Windows would not run it).
// That is no video's fault, so none is set aside for it.
export function toolMissing(error) {
  return /\bspawn\b.*\bE[A-Z]{3,}\b/.test(String(error || ''));
}

export function isPreview(target) {
  return /^preview$/i.test(String(target || '').trim());
}

export function isRtmp(target) {
  return /^rtmps?:\/\//i.test(String(target || ''));
}

export function streamTarget(ingest, key) {
  const base = String(ingest || '').trim().replace(/\/+$/, '');
  if (isPreview(base)) return 'preview';
  if (!isRtmp(base)) return base; // a file path, for a dry run
  return key ? `${base}/${key}` : '';
}

// What `ffmpeg -i file` prints about a file: its length and whether it has picture and sound.
export function parseProbe(text) {
  const t = String(text || '');
  const d = t.match(/Duration:\s*(\d+):(\d\d):(\d\d(?:\.\d+)?)/);
  const size = t.match(/Stream #.*Video:.*?(\d{3,5})x(\d{3,5})/);
  // "Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9]"
  const kind = t.match(/Stream #[^\n]*Video:\s*(\w+)[^,\n]*,\s*(\w+)/);
  const sar = t.match(/Stream #[^\n]*Video:[^\n]*\[SAR (\d+):(\d+)/);
  const turn = t.match(/rotation of (-?[\d.]+) degrees/);
  return {
    codec: kind ? kind[1] : null,
    pix: kind ? kind[2] : null,
    stretched: !!sar && sar[1] !== sar[2],      // its dots are not square, so its true shape is not its size
    rotated: !!turn && Math.abs(Number(turn[1])) > 0.5,
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null,
    hasVideo: /Stream #.*Video:/.test(t),
    hasAudio: /Stream #.*Audio:/.test(t),
    width: size ? Number(size[1]) : null,
    height: size ? Number(size[2]) : null,
  };
}

// A line of ffmpeg's -progress output as seconds written so far, or null.
export function parseProgress(line) {
  const m = String(line || '').match(/^out_time_(?:us|ms)=(\d+)/);
  return m ? Number(m[1]) / 1e6 : null;
}

// What ffmpeg said when it gave up, for the log and for telling an encoder that would not
// start from a file that would not play. Its closing lines are the same whatever went wrong
// ("Task finished with error", "Nothing was written into output file"), so they are left
// out and the lines that name the cause are kept: the last few of those. With nothing but
// closing lines, those are what is given.
const CLOSING = /Task finished with error|Terminating thread with|Error sending frames to consumers|Nothing was written into output file|Could not open encoder before EOF|Conversion failed/i;
export function errorText(lines, keep = 3) {
  const all = (lines || []).map((line) => String(line).replace(/ @ [0-9a-f]{6,}\]/gi, ']').trim()).filter(Boolean);
  const telling = all.filter((line) => !CLOSING.test(line));
  return (telling.length ? telling : all).slice(-keep).join(' | ');
}

// The same text with the stream key taken out, for logs.
export function withoutKey(text, key) {
  return key ? String(text).split(key).join('[key]') : String(text);
}
