import test from 'node:test';
import assert from 'node:assert/strict';
import { feederArgs, fadeFilters, standbyArgs, standbyResume, isVideoFile, pusherArgs, streamTarget, isPreview, toolMissing, parseProbe, parseProgress, withoutKey, gpuFits, veilAlpha, errorText } from './ffargs.js';

test('what ffmpeg said keeps the lines that name the cause, not the ones every failure ends with', () => {
  // ffmpeg 9.1 with an NVIDIA encoder that will not open, as it was printed.
  const said = [
    '[h264_nvenc @ 0000019659e85500] No capable devices found',
    '[vost#0:0/h264_nvenc @ 0000019659e85280] [enc:h264_nvenc @ 0000019659dde8c0] Error while opening encoder - maybe incorrect parameters such as bit_rate, rate, width or height.',
    '[vf#0:0 @ 0000019659ea34c0] Error sending frames to consumers: Generic error in an external library',
    '[vf#0:0 @ 0000019659ea34c0] Task finished with error: Generic error in an external library',
    '[vf#0:0 @ 0000019659ea34c0] Terminating thread with error: Generic error in an external library',
    '[vost#0:0/h264_nvenc @ 0000019659e85280] [enc:h264_nvenc @ 0000019659dde8c0] Could not open encoder before EOF',
    '[vost#0:0/h264_nvenc @ 0000019659e85280] Task finished with error: Invalid argument',
    '[vost#0:0/h264_nvenc @ 0000019659e85280] Terminating thread with error: Invalid argument',
    '[out#0/mpegts @ 0000019659df6b00] Nothing was written into output file, because at least one of its streams received no packets.',
  ];
  assert.equal(errorText(said), '[h264_nvenc] No capable devices found | [vost#0:0/h264_nvenc] [enc:h264_nvenc] Error while opening encoder - maybe incorrect parameters such as bit_rate, rate, width or height.');
  // Only the last few of a long run, and the closing lines when there is nothing else.
  assert.equal(errorText(['a', 'b', 'c', 'd']), 'b | c | d');
  assert.equal(errorText(said.slice(6)), '[vost#0:0/h264_nvenc] Task finished with error: Invalid argument | [vost#0:0/h264_nvenc] Terminating thread with error: Invalid argument | [out#0/mpegts] Nothing was written into output file, because at least one of its streams received no packets.');
  assert.equal(errorText([]), '');
});

const s = { width: 1920, height: 1080, fps: 60, videoBitrateK: 6000, audioBitrateK: 160, encoder: 'libx264', preset: 'veryfast' };

test('a feeder plays at its own speed with a keyframe every two seconds', () => {
  const a = feederArgs(s, 'in.mp4');
  assert.ok(a.indexOf('-re') < a.indexOf('-i'));
  assert.equal(a[a.indexOf('-g') + 1], '120');
  assert.equal(a[a.indexOf('-b:v') + 1], '6000k');
  assert.ok(a.join(' ').includes('scale=1920:1080'));
  assert.equal(a.at(-1), 'pipe:1');
  assert.ok(!a.includes('-ss'));
});

test('a feeder can start part way in, and adds silence to a file without sound', () => {
  const a = feederArgs(s, 'in.mp4', { startSec: 90.7 });
  assert.equal(a[a.indexOf('-ss') + 1], '90');
  assert.ok(a.indexOf('-ss') < a.indexOf('-i'));
  const mute = feederArgs(s, 'in.mp4', { hasAudio: false });
  assert.ok(mute.includes('anullsrc=r=48000:cl=stereo'));
  assert.ok(mute.includes('1:a:0'));
  assert.ok(mute.includes('-shortest'));
});

test('each encoder gets its own settings', () => {
  assert.ok(feederArgs({ ...s, encoder: 'h264_qsv' }, 'x').join(' ').includes('format=nv12'));
  const vaapi = feederArgs({ ...s, encoder: 'h264_vaapi' }, 'x');
  assert.ok(vaapi.includes('-vaapi_device'));
  assert.ok(vaapi.join(' ').includes('hwupload'));
  assert.ok(feederArgs({ ...s, encoder: 'h264_nvenc' }, 'x').includes('cbr'));
});

test('standby is a timed dark screen or picture with silence', () => {
  const a = standbyArgs(s, { seconds: 15 });
  assert.ok(a.join(' ').includes('color=c=0x14141a:s=1920x1080:r=60'));
  assert.equal(a[a.indexOf('-t') + 1], '15');
  assert.ok(standbyArgs(s, { image: 'brb.png' }).includes('brb.png'));
});

test('a standby video plays on a loop and carries on where the last stretch stopped', () => {
  assert.ok(isVideoFile('/media/standby/DVD.webm') && isVideoFile('a.MP4') && !isVideoFile('brb.png') && !isVideoFile(''));
  const long = { duration: 1200, hasAudio: false };
  // Partway in: from there, never with the loop flag, and no further than the video's end.
  const a = standbyArgs(s, { seconds: 120, image: 'DVD.webm', video: long, startSec: 240 });
  assert.deepEqual(a.slice(a.indexOf('-re'), a.indexOf('DVD.webm') + 1), ['-re', '-ss', '240.00', '-i', 'DVD.webm']);
  assert.ok(!a.includes('-stream_loop') && a.includes('anullsrc=r=48000:cl=stereo') && a.includes('1:a:0'));
  assert.equal(a[a.indexOf('-t') + 1], '120');
  const last = standbyArgs(s, { seconds: 120, image: 'DVD.webm', video: long, startSec: 1150 });
  assert.equal(last[last.indexOf('-t') + 1], '50');
  // From its start it loops; its own sound when it has some.
  const own = standbyArgs(s, { seconds: 120, image: 'DVD.webm', video: { duration: 1200, hasAudio: true } });
  assert.ok(own.includes('-stream_loop') && own.includes('0:a:0') && !own.includes('-ss') && !own.join(' ').includes('anullsrc'));
  // A short clip always starts at its start and is looped for the whole stretch.
  const clip = standbyArgs(s, { seconds: 120, image: 'clip.mp4', video: { duration: 8, hasAudio: false }, startSec: 5 });
  assert.ok(clip.includes('-stream_loop') && !clip.includes('-ss'));
  assert.equal(clip[clip.indexOf('-t') + 1], '120');
  // Where the next stretch begins.
  assert.equal(standbyResume(long, 240, 120, 120), 360);
  assert.equal(standbyResume(long, 1150, 50, 120), 0);
  assert.equal(standbyResume(long, 1100, 99, 120), 0); // a second from the end
  assert.equal(standbyResume({ duration: 8 }, 0, 120, 120), 0);
});

test('the pusher copies to Twitch, or to a file for a dry run', () => {
  assert.equal(streamTarget('rtmps://live.twitch.tv/app/', 'live_123'), 'rtmps://live.twitch.tv/app/live_123');
  assert.equal(streamTarget('rtmps://live.twitch.tv/app', ''), '');
  assert.equal(streamTarget('out.flv', ''), 'out.flv');
  const a = pusherArgs('rtmps://live.twitch.tv/app/live_123');
  assert.equal(a[a.indexOf('-c') + 1], 'copy');
  assert.ok(!a.includes('-y'));
  assert.ok(pusherArgs('out.flv').includes('-y'));
});

test('a file is read for its length and whether it has sound', () => {
  const p = parseProbe("Input #0, mov\n  Duration: 05:50:41.52, start: 0.000000\n  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080 [SAR 1:1], 60 fps\n  Stream #0:1: Audio: aac");
  assert.deepEqual(p, { codec: 'h264', pix: 'yuv420p', stretched: false, rotated: false, duration: 21041.52, hasVideo: true, hasAudio: true, width: 1920, height: 1080 });
  assert.equal(parseProbe('Stream #0:0: Video: h264, 1280x720').hasAudio, false);
  assert.equal(parseProbe('nothing').duration, null);
});

test('progress lines give the seconds written', () => {
  assert.equal(parseProgress('out_time_us=12500000'), 12.5);
  assert.equal(parseProgress('out_time_ms=12500000'), 12.5);
  assert.equal(parseProgress('frame=10'), null);
});

test('the stream key never reaches a log', () => {
  assert.equal(withoutKey('rtmp://x/app/live_123 failed', 'live_123'), 'rtmp://x/app/[key] failed');
});

test('"preview" as the server plays everything and sends it nowhere', () => {
  assert.equal(streamTarget(' Preview ', ''), 'preview');
  assert.equal(isPreview('preview'), true);
  assert.equal(isPreview('rtmps://live.twitch.tv/app'), false);
  const args = pusherArgs('preview');
  assert.deepEqual(args.slice(-3), ['-f', 'null', '-']);
  assert.equal(args.includes('flv'), false);
});

test('the corner tag is a looped picture laid over the video, and the video still ends the output', () => {
  const overlay = { file: '/data/gfx/tag.png', x: 1216, y: 56, width: 640 };
  const a = feederArgs(s, 'in.mp4', { overlay });
  assert.deepEqual(a.slice(a.indexOf('image2') - 1, a.indexOf('image2') + 7), ['-f', 'image2', '-loop', '1', '-framerate', '10', '-i', '/data/gfx/tag.png']);
  const graph = a[a.indexOf('-filter_complex') + 1];
  assert.ok(graph.includes('[1:v]scale=640:-1,format=yuva420p') && graph.includes('overlay=x=1216:y=56:shortest=1:format=yuv420'));
  // Laid on in the encoder's own format: a change of format after it costs a pass over every frame.
  assert.ok(graph.includes('fps=60,format=yuv420p[main]') && graph.endsWith('format=yuv420[out]'));
  assert.ok(feederArgs({ ...s, encoder: 'h264_qsv' }, 'x', { overlay }).join(' ').includes('fps=60,format=nv12[main]'));
  assert.ok(feederArgs({ ...s, encoder: 'h264_vaapi' }, 'x', { overlay }).join(' ').includes('format=yuv420,hwupload[out]'));
  assert.ok(!a.includes('-vf') && a.includes('[out]') && !a.includes('0:v:0'));
  // With silence added the picture is the third input.
  const quiet = feederArgs(s, 'in.mp4', { hasAudio: false, overlay });
  assert.ok(quiet[quiet.indexOf('-filter_complex') + 1].includes('[2:v]scale=640'));
  assert.ok(quiet.includes('1:a:0'));
  // Without a tag nothing changes.
  assert.ok(feederArgs(s, 'in.mp4').includes('-vf') && !feederArgs(s, 'in.mp4').includes('-filter_complex'));
});

test('a video fades in from black and, when its length is known, out to black, picture and sound', () => {
  const none = feederArgs(s, 'in.mp4').join(' ');
  assert.ok(!none.includes('fade='));
  // Twenty minutes played from the start: the fade out is over half a second before the end.
  const a = feederArgs(s, 'in.mp4', { fade: { sec: 1, end: 1200 } });
  const vf = a[a.indexOf('-vf') + 1];
  assert.match(vf, /fps=\d+,fade=t=in:st=0:d=1,fade=t=out:st=1198\.50:d=1,format=/);
  assert.equal(a[a.indexOf('-af') + 1], 'aresample=async=1000,afade=t=in:st=0:d=1,afade=t=out:st=1198.50:d=1');
  // A length that is not known for sure: it fades in and is never left black.
  const b = feederArgs(s, 'in.mp4', { fade: { sec: 2, end: null } }).join(' ');
  assert.ok(b.includes('fade=t=in:st=0:d=2') && !b.includes('t=out'));
  // Too little left for both fades: no fade out.
  assert.ok(!feederArgs(s, 'in.mp4', { fade: { sec: 1, end: 3.5 } }).join(' ').includes('t=out'));
  assert.deepEqual(fadeFilters({ sec: 0, end: 100 }), { video: '', audio: '' });
  // With the corner tag the fade comes after the tag is laid on, and before the frames go to the graphics chip.
  const overlay = { file: 'tag.png', x: 10, y: 10, width: 300 };
  const c = feederArgs({ ...s, encoder: 'h264_vaapi' }, 'x', { overlay, fade: { sec: 1, end: 600 } }).join(' ');
  assert.ok(c.includes('format=yuv420,fade=t=in:st=0:d=1,fade=t=out:st=598.50:d=1,hwupload[out]'));
});

test('ffmpeg that could not be started is told from a video that would not play', () => {
  assert.equal(toolMissing('spawn ffmpeg ENOENT'), true);
  assert.equal(toolMissing('spawn C:\\Users\\A B\\data\\tools\\ffmpeg.exe ENOENT'), true);
  assert.equal(toolMissing('spawn /usr/bin/ffmpeg EACCES'), true);
  assert.equal(toolMissing('Invalid data found when processing input'), false);
  assert.equal(toolMissing(''), false);
  assert.equal(toolMissing(undefined), false);
});

const qsv = { ...s, encoder: 'h264_qsv', vaapiDevice: '/dev/dri/renderD128' };
const hd = { codec: 'h264', pix: 'yuv420p', width: 1920, height: 1080, stretched: false, rotated: false };

test('the graphics chip is only given a picture it can take all the way', () => {
  assert.ok(gpuFits(qsv, hd));
  assert.ok(gpuFits(qsv, { ...hd, width: 1280, height: 720 }));
  assert.ok(gpuFits(qsv, { ...hd, width: 1366, height: 768 }), 'a hair off the shape is let through');
  assert.ok(gpuFits(qsv, { ...hd, codec: 'av1', pix: 'yuv420p10le' }));
  // Another shape would need bars, which the chip's chain cannot add.
  assert.ok(!gpuFits(qsv, { ...hd, width: 1440, height: 1080 }));
  assert.ok(!gpuFits(qsv, { ...hd, width: 1080, height: 1920 }));
  assert.ok(!gpuFits(qsv, { ...hd, stretched: true }) && !gpuFits(qsv, { ...hd, rotated: true }));
  // Forms the chip does not decode.
  assert.ok(!gpuFits(qsv, { ...hd, pix: 'yuv420p10le' }), '10 bit H.264');
  assert.ok(!gpuFits(qsv, { ...hd, pix: 'yuv444p' }) && !gpuFits(qsv, { ...hd, codec: 'mpeg2video' }));
  // Not known, not Quick Sync, or switched off.
  assert.ok(!gpuFits(qsv, null) && !gpuFits(qsv, parseProbe('')));
  assert.ok(!gpuFits({ ...qsv, encoder: 'libx264' }, hd) && !gpuFits({ ...qsv, encoder: 'h264_vaapi' }, hd));
  assert.ok(!gpuFits({ ...qsv, gpuPicture: false }, hd));
});

test('on the graphics chip the picture never comes down to the processor', () => {
  const overlay = { file: '/data/graphics/tag.png', x: 1300, y: 40, width: 580 };
  const a = feederArgs(qsv, 'in.mp4', { startSec: 120, overlay, fade: { sec: 1, end: 3600 }, gpu: true });
  const line = a.join(' ');
  assert.ok(a.indexOf('-hwaccel') < a.indexOf('-i') && a[a.indexOf('-hwaccel') + 1] === 'vaapi');
  assert.equal(a[a.indexOf('-hwaccel_output_format') + 1], 'vaapi');
  assert.ok(line.includes('vaapi=va:/dev/dri/renderD128') && line.includes('qsv=qs@va'));
  const graph = a[a.indexOf('-filter_complex') + 1];
  assert.ok(graph.startsWith('[0:v:0]scale_vaapi=w=1920:h=1080:format=nv12'));
  assert.ok(graph.includes('fps=60,hwmap=derive_device=qsv,format=qsv[main]'));
  assert.ok(graph.includes('[1:v]scale=580:-1,format=bgra,hwupload'));
  assert.ok(graph.includes('[main][tag]overlay_qsv=x=1300:y=40:shortest=1[tagged]'));
  assert.ok(graph.includes('[tagged][veil]overlay_qsv=x=0:y=0:w=1920:h=1080:shortest=1[out]'));
  assert.ok(graph.endsWith('[out]') && !/hwdownload|pad=|,fade=/.test(graph));
  assert.equal(a[a.indexOf('-map') + 1], '[out]');
  assert.equal(a[a.indexOf('-c:v') + 1], 'h264_qsv');
  // The sound still fades the software way.
  assert.ok(line.includes('afade=t=in:st=0:d=1,afade=t=out:st=3598.50:d=1'));
  // Each layer is only there when asked for, and the last step is always [out].
  assert.ok(feederArgs(qsv, 'in.mp4', { gpu: true }).join(' ').includes('format=qsv[out] -map [out]'));
  const tagOnly = feederArgs(qsv, 'in.mp4', { overlay, gpu: true }).join(' ');
  assert.ok(tagOnly.includes('overlay_qsv=x=1300:y=40:shortest=1[out]') && !tagOnly.includes('[veil]'));
  const fadeOnly = feederArgs(qsv, 'in.mp4', { fade: { sec: 1, end: null }, gpu: true }).join(' ');
  assert.ok(fadeOnly.includes('[main][veil]overlay_qsv') && !fadeOnly.includes('[tag]'));
  // A file with no sound: the tag is the third input.
  assert.ok(feederArgs(qsv, 'in.mp4', { hasAudio: false, overlay, gpu: true }).join(' ').includes('[2:v]scale=580:-1'));
});

test('without the graphics chip a feeder is what it was', () => {
  const overlay = { file: 'tag.png', x: 10, y: 10, width: 300 };
  const a = feederArgs(qsv, 'in.mp4', { overlay, fade: { sec: 1, end: 600 } }).join(' ');
  assert.ok(!/hwaccel|init_hw_device|overlay_qsv|scale_vaapi/.test(a));
  assert.ok(a.includes('scale=1920:1080') && a.includes('overlay=x=10:y=10'));
});

test('the black layer is solid at the start, clear in between and solid at the end', () => {
  assert.equal(veilAlpha(null), '');
  assert.equal(veilAlpha({ sec: 0, end: 100 }), '');
  assert.equal(veilAlpha({ sec: 1, end: null }), '255*clip(1-T/1\\,0\\,1)');
  assert.equal(veilAlpha({ sec: 2, end: 100 }), '255*clip(max(1-T/2\\,(T-97.50)/2)\\,0\\,1)');
  // Too short for both fades: only the one in, as the software fade does.
  assert.equal(veilAlpha({ sec: 2, end: 6 }), veilAlpha({ sec: 2, end: null }));
});

test('what ffmpeg says about a picture is read for the graphics chip', () => {
  const mp4 = parseProbe('  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709, progressive), 1920x1080 [SAR 1:1 DAR 16:9], 6000 kb/s, 60 fps, 60 tbr, 15360 tbn (default)\n  Stream #0:1: Audio: aac');
  assert.deepEqual([mp4.codec, mp4.pix, mp4.width, mp4.height, mp4.stretched, mp4.rotated], ['h264', 'yuv420p', 1920, 1080, false, false]);
  const webm = parseProbe('  Stream #0:0(eng): Video: vp9 (Profile 0), yuv420p(tv, bt709), 2560x1440, SAR 1:1 DAR 16:9, 60 fps');
  assert.deepEqual([webm.codec, webm.pix, webm.width], ['vp9', 'yuv420p', 2560]);
  const av1 = parseProbe('  Stream #0:0: Video: av1 (libdav1d) (Main), yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160');
  assert.deepEqual([av1.codec, av1.pix], ['av1', 'yuv420p10le']);
  assert.ok(parseProbe('  Stream #0:0: Video: mpeg2video (Main), yuv420p(tv), 720x480 [SAR 32:27 DAR 16:9], 29.97 fps').stretched);
  assert.ok(parseProbe('  Stream #0:0: Video: h264 (High), yuv420p, 1920x1080\n      displaymatrix: rotation of -90.00 degrees').rotated);
  assert.equal(parseProbe('').codec, null);
});
