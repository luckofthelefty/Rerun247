// Twitch Enhanced Broadcasting: what Twitch is asked, and what is made of its answer. Pure.
//
// With it the PC sends several qualities of the picture in one stream (1080p, 720p, 480p and
// so on, each encoded here), and Twitch hands them to viewers as the quality menu, with no
// transcoding on its side. Before a broadcast starts the software describes the PC to
// Twitch's configuration service and is told which qualities to send, with what encoder
// settings, and where. That exchange is what OBS does (its source is public, and was read
// for the shape of the request; none of its code is here), and the software names itself as
// what it is. Tried on a live channel on 2026-12-30: five qualities from an NVIDIA card.
export const CONFIG_URL = 'https://ingest.twitch.tv/api/v3/GetClientConfiguration';
export const SCHEMA = '2025-01-25';
export const CLIENT_NAME = 'rerun247';
export const MAX_TRACKS = 6;

const VENDORS = { nvidia: 0x10de, amd: 0x1002, intel: 0x8086 };
const VENDOR_OF = { h264_nvenc: VENDORS.nvidia, h264_amf: VENDORS.amd, h264_qsv: VENDORS.intel };

const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const whole = (v, min, max, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
};

// Whether an address is one of Twitch's own servers for sending a stream to.
export function twitchIngest(address) {
  let url;
  try { url = new URL(String(address || '')); } catch { return false; }
  if (url.protocol !== 'rtmp:' && url.protocol !== 'rtmps:') return false;
  if (url.username || url.password) return false;
  return /(^|\.)(twitch\.tv|live-video\.net)$/i.test(url.hostname);
}

// The PC as the configuration service is told about it.
//   raw   what Windows said (see machine-caps.js): { cpu, os, cv, gpus, mem }, any part may be missing
//   base  what Node knows by itself: { cpuName, cores, speedMHz, totalMem, freeMem, release }
//   first the encoder chosen in Settings, whose graphics card is listed first
export function capabilities(raw, base = {}, first = '') {
  const r = raw || {};
  const cpu = r.cpu || {};
  const os = r.os || {};
  const cv = r.cv || {};
  const logical = whole(cpu.NumberOfLogicalProcessors, 1, 1024, whole(base.cores, 1, 1024, 1));
  const version = String(os.Version || base.release || '10.0').split('.');
  const memOf = new Map();
  for (const m of Array.isArray(r.mem) ? r.mem : []) {
    const id = String((m && m.MatchingDeviceId) || '').toLowerCase();
    const size = num(m && m['HardwareInformation.qwMemorySize']);
    if (id && size > 0) memOf.set(id, size);
  }
  const gpus = [];
  for (const g of Array.isArray(r.gpus) ? r.gpus : []) {
    const pnp = String((g && g.PNPDeviceID) || '');
    const ids = /VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})/i.exec(pnp);
    if (!ids) continue; // a virtual display has no card behind it
    const key = `pci\\ven_${ids[1]}&dev_${ids[2]}`.toLowerCase();
    let dedicated = 0;
    for (const [id, size] of memOf) if (id.startsWith(key)) dedicated = Math.max(dedicated, size);
    gpus.push({
      model: String(g.Name || 'Graphics card').slice(0, 120),
      vendor_id: parseInt(ids[1], 16),
      device_id: parseInt(ids[2], 16),
      dedicated_video_memory: dedicated || Math.max(0, num(g.AdapterRAM)),
      shared_system_memory: Math.floor(num(base.totalMem) / 2),
      driver_version: String(g.DriverVersion || '').slice(0, 40),
    });
  }
  // The card that is to encode goes first: the one of the chosen encoder, else a card of
  // its own before the graphics inside the processor.
  const want = VENDOR_OF[first] || 0;
  const rank = (g) => (g.vendor_id === want ? 0 : g.vendor_id === VENDORS.intel ? 2 : 1);
  gpus.sort((a, b) => rank(a) - rank(b));
  return {
    cpu: {
      physical_cores: whole(cpu.NumberOfCores, 1, 1024, Math.max(1, Math.round(logical / 2))),
      logical_cores: logical,
      speed: whole(cpu.MaxClockSpeed, 1, 100000, whole(base.speedMHz, 1, 100000, 0)),
      name: String(cpu.Name || base.cpuName || '').trim().slice(0, 120),
    },
    memory: { total: Math.max(0, num(base.totalMem)), free: Math.max(0, num(base.freeMem)) },
    gaming_features: null,
    system: {
      version: `${version[0] || '10'}.${version[1] || '0'}`,
      name: 'Windows',
      build: whole(os.BuildNumber, 0, 1e7, whole(version[2], 0, 1e7, 0)),
      release: String(cv.DisplayVersion || '').slice(0, 20),
      revision: String(cv.UBR ?? '0').slice(0, 20),
      bits: 64,
      arm: /arm/i.test(String(os.OSArchitecture || base.arch || '')),
      armEmulation: false,
    },
    gpu: gpus,
  };
}

// The names of a card in the PCI id list (the file pciutils reads), by its two numbers.
//   text  the list: a vendor line is "8086  Intel Corporation", its devices follow, each
//         after one tab: "\t46d1  Alder Lake-N [UHD Graphics]"
export function pciName(text, vendorId, deviceId) {
  const hex = (n) => Number(n).toString(16).padStart(4, '0');
  const lines = String(text || '').split(/\r?\n/);
  const v = hex(vendorId); const d = hex(deviceId);
  let inside = false; let vendor = '';
  for (const line of lines) {
    if (!line || line[0] === '#') continue;
    if (line[0] !== '\t') {
      if (inside) break; // the next vendor: the device is not listed
      if (line.toLowerCase().startsWith(`${v}  `)) { inside = true; vendor = line.slice(6).trim(); }
    } else if (inside && line[1] !== '\t' && line.slice(1).toLowerCase().startsWith(`${d}  `)) {
      return { vendor, device: line.slice(7).trim() };
    }
  }
  return { vendor, device: '' };
}

// The same for a Linux machine, with what its own files say. OBS sends this shape from Linux
// (its source was read for which fields carry what; none of its code is here).
//   raw   { osRelease, cpuinfo, cpuKHz, cards: [{ vendor, device, vram, gtt }], pciIds, driver, uname: { sysname, release, version, machine } }
//         any part may be missing; cards are the ones with a render node in /sys/class/drm
//   base, first  as for capabilities()
export function linuxCapabilities(raw, base = {}, first = '') {
  const r = raw || {};
  const field = (text, name) => { const m = new RegExp(`^${name}=(.*)$`, 'm').exec(String(text || '')); return m ? m[1].replace(/"/g, '').trim() : ''; };
  const logical = whole(base.cores, 1, 1024, 1);
  const perChip = whole((/^cpu cores\s*:\s*(\d+)/m.exec(String(r.cpuinfo || '')) || [])[1], 1, 1024, 0);
  const chips = new Set(String(r.cpuinfo || '').match(/^physical id\s*:\s*\d+/gm) || []).size || 1;
  const gpus = [];
  for (const c of Array.isArray(r.cards) ? r.cards : []) {
    const vendor = parseInt(String((c && c.vendor) || ''), 16);
    const device = parseInt(String((c && c.device) || ''), 16);
    if (!(vendor > 0) || !(device > 0)) continue;
    const named = pciName(r.pciIds, vendor, device);
    // "GP104GL [Quadro P4000]" is known as what stands between the brackets.
    const inBrackets = /\[([^\]]+)\]/.exec(named.device);
    gpus.push({
      model: (inBrackets ? inBrackets[1] : named.device || `Graphics ${vendor.toString(16)}:${device.toString(16)}`).slice(0, 120),
      vendor_id: vendor,
      device_id: device,
      dedicated_video_memory: Math.max(0, num(c.vram)),
      shared_system_memory: Math.max(0, num(c.gtt)),
      driver_version: 'Unknown',
    });
  }
  const want = VENDOR_OF[first] || (first === 'h264_vaapi' ? VENDORS.intel : 0);
  const rank = (g) => (g.vendor_id === want ? 0 : g.vendor_id === VENDORS.intel ? 2 : 1);
  gpus.sort((a, b) => rank(a) - rank(b));
  // The driver that was asked is the one of the device the encoder uses: the first card's.
  if (gpus.length && r.driver) gpus[0].driver_version = String(r.driver).slice(0, 120);
  const u = r.uname || {};
  return {
    cpu: {
      physical_cores: perChip ? Math.min(logical, perChip * chips) : logical,
      logical_cores: logical,
      speed: whole(num(r.cpuKHz) / 1000, 1, 100000, whole(base.speedMHz, 1, 100000, 0)),
      name: String(base.cpuName || 'Unavailable').trim().slice(0, 120),
    },
    memory: { total: Math.max(0, num(base.totalMem)), free: Math.max(0, num(base.freeMem)) },
    gaming_features: null,
    system: {
      version: `${u.sysname || 'Linux'} ${u.release || base.release || ''} ${u.version || ''}`.trim().slice(0, 128),
      name: field(r.osRelease, 'NAME') || 'Linux-based distribution',
      build: 0,
      release: field(r.osRelease, 'VERSION_ID') || 'unknown',
      revision: '',
      bits: /64/.test(String(u.machine || base.arch || 'x64')) ? 64 : 32,
      arm: /aarch|arm/i.test(String(u.machine || base.arch || '')),
      armEmulation: false,
    },
    gpu: gpus,
  };
}

// What is sent to the configuration service. It carries the stream key: never logged.
//   s the settings; version the software's own; caps from capabilities()
export function configRequest({ key, version, caps, settings: s }) {
  const tracks = whole(s.enhancedTracks, 1, MAX_TRACKS, 0);
  const total = whole(s.enhancedBitrateK, 500, 100000, 0);
  return {
    service: 'IVS',
    schema_version: SCHEMA,
    authentication: String(key || ''),
    client: { name: CLIENT_NAME, version: String(version || '0'), supported_codecs: ['h264'] },
    capabilities: caps,
    preferences: {
      maximum_aggregate_bitrate: total || null,
      maximum_video_tracks: tracks || null,
      vod_track_audio: false,
      composition_gpu_index: 0,
      audio_samples_per_sec: 48000,
      audio_channels: 2,
      audio_max_buffering_ms: 960,
      audio_fixed_buffering: false,
      canvases: [{ width: s.width, height: s.height, canvas_width: s.width, canvas_height: s.height, framerate: { numerator: s.fps, denominator: 1 } }],
    },
  };
}

// The words of a message Twitch wrote as a piece of a web page.
export function plainText(html) {
  return String(html || '').replace(/<\/?(p|div|br|li|ul|ol|h\d)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim().slice(0, 300);
}

// Twitch names the encoder the way OBS does. Which of ffmpeg's that is; '' for one that is
// not H.264 or is not known here.
export function encoderFamily(type) {
  const t = String(type || '').toLowerCase();
  if (/hevc|h265|av1/.test(t)) return '';
  if (/nvenc/.test(t)) return 'h264_nvenc';
  if (/qsv/.test(t)) return 'h264_qsv';
  if (/amf/.test(t)) return 'h264_amf';
  if (/vaapi/.test(t)) return 'h264_vaapi';
  if (/x264/.test(t)) return 'libx264';
  return '';
}

const PRESETS = {
  h264_nvenc: ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'],
  libx264: ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'],
  h264_amf: ['speed', 'balanced', 'quality'],
};
// Quick Sync's "target usage" as Twitch writes it, in ffmpeg's words.
const QSV_USAGE = { tu1: 'veryslow', tu2: 'slower', tu3: 'slow', tu4: 'medium', tu5: 'fast', tu6: 'faster', tu7: 'veryfast' };
const among = (v, list, fallback) => (list.includes(String(v || '').toLowerCase()) ? String(v).toLowerCase() : fallback);

// One quality as it will be encoded. Everything from the answer is checked here, since it
// ends up on a command line: numbers within limits, words only from the lists above.
//   hw  the hardware encoder this machine encodes with (Settings, or what Automatic found)
function readTrack(e, hw = '') {
  let encoder = encoderFamily(e && e.type);
  // VAAPI and Quick Sync are two ways to the same Intel chip. A machine that encodes with
  // Quick Sync goes on doing so when Twitch names the other.
  if (encoder === 'h264_vaapi' && hw === 'h264_qsv') encoder = 'h264_qsv';
  if (!encoder) throw new Error(`Twitch asked for an encoder this app does not have (${String((e && e.type) || 'none named').slice(0, 40)})`);
  const width = whole(e.width, 64, 3840, 0);
  const height = whole(e.height, 64, 2160, 0);
  const fr = e.framerate || {};
  const fpsNum = whole(fr.numerator, 1, 240000, 0);
  const fpsDen = whole(fr.denominator, 1, 1001, 1);
  const st = e.settings || {};
  const bitrateK = whole(st.bitrate, 50, 51000, 0);
  if (!width || !height || !fpsNum || !bitrateK) throw new Error('Twitch described a quality this app could not read');
  const fps = fpsNum / fpsDen;
  if (fps < 1 || fps > 120) throw new Error('Twitch described a quality this app could not read');
  const t = {
    encoder,
    width: width & ~1,
    height: height & ~1,
    fps,
    fpsText: fpsDen === 1 ? String(fpsNum) : `${fpsNum}/${fpsDen}`,
    bitrateK,
    bf: whole(st.bf ?? st.bframes, 0, 4, 0),
    keyintSec: whole(st.keyint_sec, 1, 10, 2),
    profile: among(st.profile, ['baseline', 'main', 'high'], 'high'),
    preset: '',
    lookahead: st.lookahead === true || st.look_ahead === true,
    aq: st.adaptive_quantization === true || st.psycho_aq === true,
    tune: '',
    multipass: '',
  };
  if (encoder === 'h264_nvenc') {
    t.preset = among(st.preset ?? st.preset2, PRESETS.h264_nvenc, 'p5');
    t.tune = among(st.tune, ['hq', 'll', 'ull'], 'hq');
    t.multipass = among(st.multipass, ['disabled', 'qres', 'fullres'], '');
  } else if (encoder === 'h264_qsv') {
    t.preset = QSV_USAGE[String(st.target_usage || '').toLowerCase()] || 'medium';
  } else if (encoder === 'h264_amf') {
    t.preset = among(st.preset, PRESETS.h264_amf, 'balanced');
  } else {
    t.preset = among(st.preset, PRESETS.libx264, 'veryfast');
  }
  return t;
}

export const trackName = (t) => `${t.height}p${Math.round(t.fps)}`;

// What to do with the configuration service's answer:
//   { tracks, audioBitrateK, target, key, configId, note }
// target is the whole address to send to and key the secret part of it, for keeping both out
// of the log. Throws with words for the page when the answer cannot be used.
//   answer  the JSON that came back
//   key     the stream key from Settings
//   secure  whether the server in Settings is an rtmps one
//   hw      the hardware encoder this machine encodes with
export function readConfig(answer, { key, secure = true, hw = '' } = {}) {
  const a = answer && typeof answer === 'object' ? answer : {};
  const status = a.status || {};
  const said = plainText(status.html_en_us);
  if (String(status.result || '').toLowerCase() === 'error') throw new Error(said ? `Twitch said: ${said}` : 'Twitch would not give this PC a configuration');
  const list = Array.isArray(a.encoder_configurations) ? a.encoder_configurations : [];
  if (!list.length) throw new Error(said ? `Twitch said: ${said}` : 'Twitch named no qualities to send');
  if (list.length > MAX_TRACKS) throw new Error(`Twitch asked for ${list.length} qualities, more than this app sends`);
  const tracks = list.map((e) => readTrack(e, hw));
  const configId = String((a.meta && a.meta.config_id) || '');
  if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(configId)) throw new Error('Twitch gave no configuration id');

  const ends = (Array.isArray(a.ingest_endpoints) ? a.ingest_endpoints : [])
    .filter((e) => e && typeof e.url_template === 'string' && e.url_template.includes('{stream_key}') && twitchIngest(e.url_template.replace('{stream_key}', 'x')));
  const proto = (e) => String(e.protocol || '').toUpperCase();
  const end = ends.find((e) => proto(e) === (secure ? 'RTMPS' : 'RTMP')) || ends.find((e) => proto(e) === 'RTMPS') || ends.find((e) => proto(e) === 'RTMP');
  if (!end) throw new Error('Twitch named no server this app can send to');
  const useKey = typeof end.authentication === 'string' && end.authentication.trim() ? end.authentication.trim() : String(key || '');
  if (!useKey || /[\s/]/.test(useKey)) throw new Error('there is no stream key to send with');
  const withId = `${useKey}${useKey.includes('?') ? '&' : '?'}clientConfigId=${encodeURIComponent(configId)}`;

  const live = a.audio_configurations && Array.isArray(a.audio_configurations.live) ? a.audio_configurations.live[0] : null;
  return {
    tracks,
    audioBitrateK: whole(live && live.settings && live.settings.bitrate, 64, 320, 160),
    target: end.url_template.replace('{stream_key}', withId),
    key: useKey,
    configId,
    note: String(status.result || '').toLowerCase() === 'warning' ? said : '',
  };
}

// For the page: the qualities by name and what they come to.
export function planSummary(plan) {
  return {
    on: true,
    tracks: plan.tracks.map((t) => ({ name: trackName(t), width: t.width, height: t.height, fps: Math.round(t.fps * 100) / 100, bitrateK: t.bitrateK })),
    videoK: plan.tracks.reduce((sum, t) => sum + t.bitrateK, 0),
    audioK: plan.audioBitrateK,
    encoder: plan.tracks[0].encoder,
    note: plan.note || '',
  };
}
