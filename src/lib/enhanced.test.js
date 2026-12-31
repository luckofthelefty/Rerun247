import test from 'node:test';
import assert from 'node:assert/strict';
import { twitchIngest, capabilities, configRequest, readConfig, encoderFamily, plainText, planSummary, trackName, MAX_TRACKS } from './enhanced.js';
import { feederArgs, standbyArgs, pusherArgs, gpuFits, hasTracks } from './ffargs.js';
import { cleanSettings, DEFAULTS, needsRestart } from './settings.js';

// What Twitch answered an NVIDIA RTX 4060 at 1080p60 on 2026-12-30, with the key left out.
const answer = () => ({
  meta: { config_id: '0f8fad5b-d9cb-469f-a165-70867728950e', required_encode_resource_estimate_percent: 31 },
  ingest_endpoints: [
    { protocol: 'RTMP', url_template: 'rtmp://ingest.global-contribute.live-video.net/app/{stream_key}' },
    { protocol: 'RTMPS', url_template: 'rtmps://ingest.global-contribute.live-video.net/app/{stream_key}' },
  ],
  encoder_configurations: [
    [1920, 1080, 60, 6000, 'p6', 'high', true, true], [1280, 720, 60, 2500, 'p6', 'high', true, false],
    [852, 480, 30, 1000, 'p5', 'high', false, false], [640, 360, 30, 500, 'p5', 'main', false, false], [284, 160, 30, 200, 'p5', 'main', false, false],
  ].map(([width, height, fps, bitrate, preset, profile, lookahead, aq]) => ({
    type: 'obs_nvenc_h264_tex', width, height, framerate: { numerator: fps, denominator: 1 }, canvas_index: 0,
    settings: { bitrate, bf: 3, keyint_sec: 2, lookahead, preset, profile, adaptive_quantization: aq, rate_control: 'CBR', tune: 'hq', multipass: 'qres', opts: '' },
  })),
  audio_configurations: { live: [{ codec: 'ffmpeg_aac', track_id: 1, channels: 2, settings: { bitrate: 160 } }] },
});
const KEY = 'live_123_abcDEF';

test('only Twitch\'s own servers count as Twitch', () => {
  assert.ok(twitchIngest('rtmps://live.twitch.tv/app'));
  assert.ok(twitchIngest('rtmp://iad05.contribute.live-video.net/app/live_1'));
  assert.ok(twitchIngest('rtmps://ingest.global-contribute.live-video.net/app/x'));
  for (const no of ['preview', 'out.flv', 'C:/tmp/out.flv', 'rtmp://example.com/app', 'https://live.twitch.tv/app', 'rtmp://twitch.tv.example.com/app', 'rtmp://nottwitch.tv/app', 'rtmp://user:pw@live.twitch.tv/app', '']) {
    assert.ok(!twitchIngest(no), no);
  }
});

test('the PC is described from what Windows said, the encoding card first', () => {
  const raw = {
    cpu: { Name: 'Intel(R) Core(TM) i9-10900 CPU @ 2.80GHz ', NumberOfCores: 10, NumberOfLogicalProcessors: 20, MaxClockSpeed: 2808 },
    os: { Version: '10.0.26200', BuildNumber: '26200', OSArchitecture: '64-bit' },
    cv: { DisplayVersion: '25H2', UBR: 9974 },
    gpus: [
      { Name: 'Parsec Virtual Display Adapter', PNPDeviceID: 'ROOT\\DISPLAY\\0000', AdapterRAM: 0, DriverVersion: '0.45' },
      { Name: 'Intel(R) UHD Graphics 630', PNPDeviceID: 'PCI\\VEN_8086&DEV_9BC5&SUBSYS_1', AdapterRAM: 1073741824, DriverVersion: '31.0.101.2125' },
      { Name: 'NVIDIA GeForce RTX 4060', PNPDeviceID: 'PCI\\VEN_10DE&DEV_2882&SUBSYS_2', AdapterRAM: 4293918720, DriverVersion: '32.0.16.1088' },
    ],
    mem: [{ MatchingDeviceId: 'PCI\\VEN_10DE&DEV_2882', 'HardwareInformation.qwMemorySize': 8585740288 }, { MatchingDeviceId: 'pci\\ven_8086&dev_9bc5' }],
  };
  const base = { cpuName: 'x', cores: 20, speedMHz: 2800, totalMem: 34206736384, freeMem: 1e10, release: '10.0.26200' };
  const c = capabilities(raw, base, 'libx264');
  assert.deepEqual(c.gpu.map((g) => g.model), ['NVIDIA GeForce RTX 4060', 'Intel(R) UHD Graphics 630'], 'a card of its own before the processor\'s graphics, and no virtual display');
  assert.deepEqual([c.gpu[0].vendor_id, c.gpu[0].device_id, c.gpu[0].dedicated_video_memory], [0x10de, 0x2882, 8585740288]);
  assert.equal(c.gpu[1].dedicated_video_memory, 1073741824);
  assert.deepEqual(c.cpu, { physical_cores: 10, logical_cores: 20, speed: 2808, name: 'Intel(R) Core(TM) i9-10900 CPU @ 2.80GHz' });
  assert.deepEqual(c.system, { version: '10.0', name: 'Windows', build: 26200, release: '25H2', revision: '9974', bits: 64, arm: false, armEmulation: false });
  // The card of the encoder chosen in Settings is offered first.
  assert.equal(capabilities(raw, base, 'h264_qsv').gpu[0].vendor_id, 0x8086);
  assert.equal(capabilities(raw, base, 'h264_nvenc').gpu[0].vendor_id, 0x10de);
  // With nothing from Windows there is still a description, and no card in it.
  const bare = capabilities(null, base);
  assert.equal(bare.gpu.length, 0);
  assert.equal(bare.cpu.logical_cores, 20);
  assert.equal(bare.system.build, 26200);
});

test('the request names this software, the picture and the limits that were set', () => {
  const s = { ...DEFAULTS, width: 1920, height: 1080, fps: 60 };
  const body = configRequest({ key: KEY, version: '0.2.0', caps: { gpu: [] }, settings: s });
  assert.deepEqual(body.client, { name: 'rerun247', version: '0.2.0', supported_codecs: ['h264'] });
  assert.equal(body.authentication, KEY);
  assert.equal(body.preferences.maximum_video_tracks, null);
  assert.equal(body.preferences.maximum_aggregate_bitrate, null);
  assert.deepEqual(body.preferences.canvases, [{ width: 1920, height: 1080, canvas_width: 1920, canvas_height: 1080, framerate: { numerator: 60, denominator: 1 } }]);
  const limited = configRequest({ key: KEY, version: '1', caps: {}, settings: { ...s, enhancedTracks: 3, enhancedBitrateK: 6000 } });
  assert.equal(limited.preferences.maximum_video_tracks, 3);
  assert.equal(limited.preferences.maximum_aggregate_bitrate, 6000);
});

test('Twitch\'s answer becomes the qualities, the sound and where to send', () => {
  const p = readConfig(answer(), { key: KEY, secure: true });
  assert.deepEqual(p.tracks.map(trackName), ['1080p60', '720p60', '480p30', '360p30', '160p30']);
  assert.deepEqual(p.tracks.map((t) => t.bitrateK), [6000, 2500, 1000, 500, 200]);
  assert.ok(p.tracks.every((t) => t.encoder === 'h264_nvenc' && t.bf === 3 && t.keyintSec === 2 && t.tune === 'hq' && t.multipass === 'qres'));
  assert.deepEqual(p.tracks.map((t) => t.preset), ['p6', 'p6', 'p5', 'p5', 'p5']);
  assert.deepEqual(p.tracks.map((t) => t.profile), ['high', 'high', 'high', 'main', 'main']);
  assert.deepEqual([p.tracks[0].lookahead, p.tracks[0].aq, p.tracks[1].aq, p.tracks[2].lookahead], [true, true, false, false]);
  assert.equal(p.audioBitrateK, 160);
  assert.equal(p.target, `rtmps://ingest.global-contribute.live-video.net/app/${KEY}?clientConfigId=0f8fad5b-d9cb-469f-a165-70867728950e`);
  assert.equal(p.key, KEY);
  assert.ok(readConfig(answer(), { key: KEY, secure: false }).target.startsWith('rtmp://ingest.'));
  // A key of its own for the broadcast, when Twitch gives one, is the one sent with.
  const own = answer();
  own.ingest_endpoints[1].authentication = 'sk_us-east_other?x=1';
  const q = readConfig(own, { key: KEY });
  assert.equal(q.key, 'sk_us-east_other?x=1');
  assert.ok(q.target.endsWith('/app/sk_us-east_other?x=1&clientConfigId=0f8fad5b-d9cb-469f-a165-70867728950e'));
  const sum = planSummary(p);
  assert.deepEqual([sum.on, sum.videoK, sum.audioK, sum.tracks.length, sum.tracks[0].name], [true, 10200, 160, 5, '1080p60']);
  assert.ok(!JSON.stringify(sum).includes(KEY), 'the page is never handed the key');
});

test('an answer that cannot be used says why, in words for the page', () => {
  const refused = { status: { result: 'error', html_en_us: '<p>Your <b>graphics card</b> is not supported.&nbsp;<a href="https://help.twitch.tv">More</a></p>' } };
  assert.throws(() => readConfig(refused, { key: KEY }), /Twitch said: Your graphics card is not supported\. More/);
  assert.throws(() => readConfig({}, { key: KEY }), /no qualities/);
  assert.throws(() => readConfig(null, { key: KEY }), /no qualities/);
  const mk = (change) => { const a = answer(); change(a); return a; };
  assert.throws(() => readConfig(mk((a) => { a.encoder_configurations[0].type = 'obs_nvenc_av1_tex'; }), { key: KEY }), /encoder this app does not have/);
  assert.throws(() => readConfig(mk((a) => { a.encoder_configurations[1].width = 'wide'; }), { key: KEY }), /could not read/);
  assert.throws(() => readConfig(mk((a) => { a.encoder_configurations[1].settings.bitrate = 0; }), { key: KEY }), /could not read/);
  assert.throws(() => readConfig(mk((a) => { a.meta.config_id = 'a b;rm'; }), { key: KEY }), /configuration id/);
  assert.throws(() => readConfig(mk((a) => { a.ingest_endpoints = [{ protocol: 'RTMPS', url_template: 'rtmps://example.com/app/{stream_key}' }]; }), { key: KEY }), /no server/);
  assert.throws(() => readConfig(mk((a) => { a.ingest_endpoints = [{ protocol: 'SRT', url_template: 'srt://ingest.global-contribute.live-video.net:9000?streamid={stream_key}' }]; }), { key: KEY }), /no server/);
  assert.throws(() => readConfig(mk((a) => { for (let i = 0; i < 4; i += 1) a.encoder_configurations.push(a.encoder_configurations[0]); }), { key: KEY }), /more than this app sends/);
  assert.throws(() => readConfig(answer(), { key: '' }), /no stream key/);
  // A warning is passed on with the plan and stops nothing.
  const warned = mk((a) => { a.status = { result: 'warning', html_en_us: 'Your driver is <i>old</i>.' }; });
  assert.equal(readConfig(warned, { key: KEY }).note, 'Your driver is old.');
  assert.ok(MAX_TRACKS >= 5);
});

test('nothing from the answer reaches a command line unchecked', () => {
  const a = answer();
  const st = a.encoder_configurations[0].settings;
  Object.assign(st, { preset: 'p5 -f null -', profile: 'high;calc', tune: '$(x)', multipass: '-y', bf: 99, keyint_sec: -4, bitrate: 6000.4 });
  a.encoder_configurations[0].framerate = { numerator: 60000, denominator: 1001 };
  const t = readConfig(a, { key: KEY }).tracks[0];
  assert.deepEqual([t.preset, t.profile, t.tune, t.multipass, t.bf, t.keyintSec, t.bitrateK, t.fpsText], ['p5', 'high', 'hq', '', 0, 2, 6000, '60000/1001']);
  assert.ok(Math.abs(t.fps - 59.94) < 0.01);
  for (const [type, family] of [['obs_nvenc_h264_tex', 'h264_nvenc'], ['jim_nvenc', 'h264_nvenc'], ['obs_qsv11_v2', 'h264_qsv'], ['h264_texture_amf', 'h264_amf'], ['obs_x264', 'libx264'],
    ['obs_nvenc_hevc_tex', ''], ['av1_texture_amf', ''], ['obs_qsv11_av1', ''], ['h265_texture_amf', ''], ['something new', ''], [undefined, '']]) {
    assert.equal(encoderFamily(type), family, String(type));
  }
  assert.equal(plainText('<script>x</script> a  &amp; b'), 'x a & b');
});

const s1080 = { ...DEFAULTS, width: 1920, height: 1080, fps: 60, encoder: 'h264_nvenc' };
const withPlan = () => { const p = readConfig(answer(), { key: KEY }); return { ...s1080, tracks: p.tracks, audioBitrateK: p.audioBitrateK }; };

test('a video is written in every quality, each with its own settings, from one picture', () => {
  const s = withPlan();
  assert.ok(hasTracks(s) && !hasTracks(s1080) && !hasTracks({ ...s1080, tracks: [s.tracks[0]] }));
  const a = feederArgs(s, 'in.mp4');
  const graph = a[a.indexOf('-filter_complex') + 1];
  assert.ok(graph.startsWith('[0:v:0]scale=1920:1080:force_original_aspect_ratio=decrease'), graph);
  assert.ok(graph.includes('format=yuv420p[pic];[pic]split=5[p0][p1][p2][p3][p4]'));
  assert.ok(graph.includes('[p0]null[v0]'), 'the full picture is not scaled again');
  assert.ok(graph.includes('[p1]scale=1280:720:flags=bicubic,setsar=1[v1]'), 'the same rate needs no change of rate');
  assert.ok(graph.includes('[p2]fps=30,scale=852:480:flags=bicubic,setsar=1[v2]'));
  assert.ok(graph.endsWith('[p4]fps=30,scale=284:160:flags=bicubic,setsar=1[v4]'));
  const text = a.join(' ');
  // The pictures first and the sound after them: the pusher and the gate go by that order.
  assert.ok(text.includes('-map [v0] -map [v1] -map [v2] -map [v3] -map [v4] -map 0:a:0'));
  assert.ok(text.includes('-c:v:0 h264_nvenc -preset:v:0 p6 -tune:v:0 hq -profile:v:0 high -rc:v:0 cbr -b:v:0 6000k -maxrate:v:0 6000k -bufsize:v:0 12000k -g:v:0 120 -bf:v:0 3'));
  assert.ok(text.includes('-forced-idr:v:0 1 -strict_gop:v:0 1 -no-scenecut:v:0 1 -multipass:v:0 qres -rc-lookahead:v:0 4 -spatial-aq:v:0 1'));
  assert.ok(text.includes('-c:v:4 h264_nvenc -preset:v:4 p5 -tune:v:4 hq -profile:v:4 main -rc:v:4 cbr -b:v:4 200k -maxrate:v:4 200k -bufsize:v:4 400k -g:v:4 60 -bf:v:4 3'));
  assert.ok(!text.includes('-rc-lookahead:v:2') && !text.includes('-spatial-aq:v:1'));
  assert.ok(text.includes('-c:a aac -b:a 160k'));
  assert.ok(text.endsWith('-f mpegts -mpegts_flags +initial_discontinuity -muxdelay 0 -muxpreload 0 pipe:1'));
  assert.ok(!a.includes('-vf') && !a.includes('-b:v'), 'none of the one-quality settings are left in');
});

test('the corner tag and the fade are put on once, before the qualities are split', () => {
  const s = withPlan();
  const overlay = { file: 'tag.png', x: 1400, y: 40, width: 480 };
  const a = feederArgs(s, 'in.mp4', { overlay, fade: { sec: 1, end: 600 } });
  const graph = a[a.indexOf('-filter_complex') + 1];
  assert.ok(graph.includes('[main][tag]overlay=x=1400:y=40:shortest=1:format=yuv420,fade=t=in:st=0:d=1,fade=t=out:st=598.50:d=1[pic];[pic]split=5'), graph);
  assert.equal(graph.split('overlay=').length, 2);
  assert.ok(a.join(' ').includes('afade=t=in'));
  // A file with no sound: the silence is the second input and the tag the third.
  const quiet = feederArgs(s, 'in.mp4', { hasAudio: false, overlay });
  assert.ok(quiet.join(' ').includes('-map [v4] -map 1:a:0'));
  assert.ok(quiet[quiet.indexOf('-filter_complex') + 1].includes('[2:v]scale=480:-1'));
});

test('the standby picture goes out in the same qualities, and the pusher passes them all on', () => {
  const s = withPlan();
  const a = standbyArgs(s, { seconds: 15 }).join(' ');
  assert.ok(a.includes('split=5') && a.includes('-map [v4] -map 1:a:0') && a.includes('-c:v:3 h264_nvenc'));
  const p = pusherArgs('rtmps://ingest.global-contribute.live-video.net/app/k?clientConfigId=x', { tracks: 5 }).join(' ');
  assert.ok(p.includes('-map 0:v:0 -map 0:v:1 -map 0:v:2 -map 0:v:3 -map 0:v:4 -map 0:a:0 -c copy -f flv'));
  assert.ok(pusherArgs('rtmps://live.twitch.tv/app/k').join(' ').includes('-i pipe:0 -map 0:v:0 -map 0:a:0 -c copy'));
  // With several qualities the chip's own chain is for Quick Sync tracks only, and these are NVIDIA's.
  const info = { width: 1920, height: 1080, codec: 'h264', pix: 'yuv420p' };
  assert.ok(gpuFits({ ...s1080, encoder: 'h264_qsv' }, info));
  assert.ok(!gpuFits({ ...s, encoder: 'h264_qsv' }, info));
});

test('a largest quality smaller than the picture, and the other encoders', () => {
  // With a limit on the bitrate Twitch may make the largest quality 720p of a 1080p picture.
  const a = answer();
  a.encoder_configurations = a.encoder_configurations.slice(1, 3);
  a.encoder_configurations[0].type = 'obs_qsv11_v2';
  a.encoder_configurations[0].settings = { bitrate: 2500, bframes: 2, keyint_sec: 2, profile: 'high', target_usage: 'TU4' };
  a.encoder_configurations[1].type = 'h264_texture_amf';
  a.encoder_configurations[1].settings = { bitrate: 1000, bf: 0, keyint_sec: 2, profile: 'main', preset: 'quality' };
  const p = readConfig(a, { key: KEY });
  const args = feederArgs({ ...s1080, tracks: p.tracks, audioBitrateK: 160 }, 'in.mp4');
  const graph = args[args.indexOf('-filter_complex') + 1];
  assert.ok(graph.includes('[p0]scale=1280:720:flags=bicubic,setsar=1,format=nv12[v0]'), graph);
  const text = args.join(' ');
  assert.ok(text.includes('-c:v:0 h264_qsv -preset:v:0 medium -profile:v:0 high -b:v:0 2500k -maxrate:v:0 2500k -bufsize:v:0 5000k -g:v:0 120 -bf:v:0 2 -forced_idr:v:0 1'));
  assert.ok(text.includes('-c:v:1 h264_amf -usage:v:1 transcoding -quality:v:1 quality -rc:v:1 cbr -profile:v:1 main -b:v:1 1000k'));
  const x = answer();
  x.encoder_configurations = x.encoder_configurations.slice(0, 2).map((e) => ({ ...e, type: 'obs_x264', settings: { bitrate: e.settings.bitrate, bf: 2, keyint_sec: 2, preset: 'veryfast', profile: 'high' } }));
  const soft = feederArgs({ ...s1080, tracks: readConfig(x, { key: KEY }).tracks }, 'in.mp4').join(' ');
  assert.ok(soft.includes('-c:v:1 libx264 -preset:v:1 veryfast -profile:v:1 high -b:v:1 2500k -maxrate:v:1 2500k -bufsize:v:1 5000k -g:v:1 120 -bf:v:1 2 -keyint_min:v:1 120 -sc_threshold:v:1 0'));
});

test('the settings: off until switched on, limits kept within reason, and a change restarts the broadcast', () => {
  assert.deepEqual([DEFAULTS.enhanced, DEFAULTS.enhancedTracks, DEFAULTS.enhancedBitrateK], [false, 0, 0]);
  const on = cleanSettings({ enhanced: 'on', enhancedTracks: '3', enhancedBitrateK: '6000' });
  assert.deepEqual([on.enhanced, on.enhancedTracks, on.enhancedBitrateK], [true, 3, 6000]);
  const auto = cleanSettings({ enhanced: 'on', enhancedTracks: '0', enhancedBitrateK: '' }, on);
  assert.deepEqual([auto.enhanced, auto.enhancedTracks, auto.enhancedBitrateK], [true, 0, 0]);
  const odd = cleanSettings({ enhanced: 'yes', enhancedTracks: 1, enhancedBitrateK: 200 });
  assert.deepEqual([odd.enhanced, odd.enhancedTracks, odd.enhancedBitrateK], [false, 0, 1500]);
  assert.equal(cleanSettings({ enhancedTracks: 40 }).enhancedTracks, MAX_TRACKS);
  // A save that does not mention them leaves them as they were.
  assert.equal(cleanSettings({ category: 'Always On' }, on).enhanced, true);
  assert.ok(!('tracks' in cleanSettings({ tracks: [{ encoder: 'x' }] })), 'the qualities only ever come from Twitch');
  assert.ok(needsRestart(DEFAULTS, on) && needsRestart(on, auto) && !needsRestart(on, { ...on, category: 'x' }));
});

// ---- Linux (the Docker version) ----

const PCI = ['# a comment', '1002  Advanced Micro Devices, Inc. [AMD/ATI]', '\t7480  Navi 33 [Radeon RX 7600/7600 XT/7600M XT/7600S/7700S / PRO W7600]',
  '8086  Intel Corporation', '\t46d0  Alder Lake-N [UHD Graphics]', '\t\t8086 0000  a subsystem line', '\t46d1  Alder Lake-N [UHD Graphics]', '\t9a49  TigerLake-LP GT2 [Iris Xe Graphics]',
  '10de  NVIDIA Corporation', '\t1bb1  GP104GL [Quadro P4000]', 'C 03  Display controller'].join('\n');

test('a card is named from the PCI id list by its two numbers', async () => {
  const { pciName } = await import('./enhanced.js');
  assert.deepEqual(pciName(PCI, 0x8086, 0x46d1), { vendor: 'Intel Corporation', device: 'Alder Lake-N [UHD Graphics]' });
  assert.deepEqual(pciName(PCI, 0x10de, 0x1bb1), { vendor: 'NVIDIA Corporation', device: 'GP104GL [Quadro P4000]' });
  assert.deepEqual(pciName(PCI, 0x8086, 0x1bb1), { vendor: 'Intel Corporation', device: '' }, 'another vendor\'s device is not taken');
  assert.deepEqual(pciName(PCI, 0x8086, 0x0000), { vendor: 'Intel Corporation', device: '' }, 'a subsystem line is not a device');
  assert.deepEqual(pciName('', 0x8086, 0x46d1), { vendor: '', device: '' });
});

test('a Linux machine is described from its own files, in the shape OBS sends from Linux', async () => {
  const { linuxCapabilities } = await import('./enhanced.js');
  const raw = {
    osRelease: 'PRETTY_NAME="Debian GNU/Linux 12 (bookworm)"\nNAME="Debian GNU/Linux"\nVERSION_ID="12"\nID=debian\n',
    cpuinfo: 'processor\t: 0\nmodel name\t: Intel(R) N100\nphysical id\t: 0\ncpu cores\t: 4\n\nprocessor\t: 1\nmodel name\t: Intel(R) N100\nphysical id\t: 0\ncpu cores\t: 4\n',
    cpuKHz: 3400000,
    cards: [{ node: 'renderD128', vendor: '0x8086', device: '0x46d1', vram: '', gtt: '' }, { node: 'renderD129', vendor: '0x1002', device: '0x7480', vram: '8573157376', gtt: '16000000000' }, { node: 'renderD130', vendor: '', device: '' }],
    pciIds: PCI,
    driver: 'Intel iHD driver for Intel(R) Gen Graphics - 25.2.6 (a1b2c3)',
    uname: { sysname: 'Linux', release: '6.1.0-28-amd64', version: '#1 SMP PREEMPT_DYNAMIC Debian 6.1.119-1 (2024-11-22)', machine: 'x86_64' },
  };
  const base = { cpuName: 'Intel(R) N100', cores: 4, speedMHz: 800, totalMem: 8e9, freeMem: 3e9, release: '6.1.0-28-amd64', arch: 'x64' };
  const c = linuxCapabilities(raw, base, 'h264_qsv');
  assert.deepEqual(c.gpu.map((g) => g.model), ['UHD Graphics', 'Radeon RX 7600/7600 XT/7600M XT/7600S/7700S / PRO W7600'], 'the encoding chip first, a node with no card left out');
  assert.deepEqual(c.gpu[0], { model: 'UHD Graphics', vendor_id: 0x8086, device_id: 0x46d1, dedicated_video_memory: 0, shared_system_memory: 0, driver_version: 'Intel iHD driver for Intel(R) Gen Graphics - 25.2.6 (a1b2c3)' });
  assert.deepEqual([c.gpu[1].dedicated_video_memory, c.gpu[1].shared_system_memory, c.gpu[1].driver_version], [8573157376, 16000000000, 'Unknown']);
  assert.deepEqual(c.cpu, { physical_cores: 4, logical_cores: 4, speed: 3400, name: 'Intel(R) N100' });
  assert.deepEqual(c.system, { version: 'Linux 6.1.0-28-amd64 #1 SMP PREEMPT_DYNAMIC Debian 6.1.119-1 (2024-11-22)', name: 'Debian GNU/Linux', build: 0, release: '12', revision: '', bits: 64, arm: false, armEmulation: false });
  assert.equal(c.gaming_features, null);
  // Without the encoder named, a card of its own goes before the processor's graphics.
  assert.equal(linuxCapabilities(raw, base, 'libx264').gpu[0].vendor_id, 0x1002);
  // With nothing read there is still a description, with no chip in it.
  const bare = linuxCapabilities(null, base);
  assert.equal(bare.gpu.length, 0);
  assert.deepEqual([bare.system.name, bare.system.release, bare.cpu.speed, bare.cpu.physical_cores], ['Linux-based distribution', 'unknown', 800, 4]);
  // A chip that is in no list still has a name, and a long version line is cut.
  const odd = linuxCapabilities({ cards: [{ vendor: '0x8086', device: '0xffff' }], uname: { sysname: 'Linux', release: 'r', version: 'v'.repeat(300), machine: 'aarch64' } }, base);
  assert.equal(odd.gpu[0].model, 'Graphics 8086:ffff');
  assert.equal(odd.system.version.length, 128);
  assert.ok(odd.system.arm);
});

const qsvAnswer = (type = 'obs_qsv11_v2') => {
  const a = answer();
  a.encoder_configurations = a.encoder_configurations.slice(0, 3).map((e) => ({ ...e, type, settings: { bitrate: e.settings.bitrate, bframes: 2, keyint_sec: 2, profile: 'high', target_usage: 'TU4' } }));
  return a;
};

test('VAAPI named by Twitch: Quick Sync where the machine encodes with it, VAAPI where it does not', () => {
  assert.equal(encoderFamily('ffmpeg_vaapi_tex'), 'h264_vaapi');
  assert.equal(encoderFamily('hevc_ffmpeg_vaapi_tex'), '');
  assert.deepEqual(readConfig(qsvAnswer('ffmpeg_vaapi_tex'), { key: KEY, hw: 'h264_qsv' }).tracks.map((t) => [t.encoder, t.preset]), [['h264_qsv', 'medium'], ['h264_qsv', 'medium'], ['h264_qsv', 'medium']]);
  const p = readConfig(qsvAnswer('ffmpeg_vaapi_tex'), { key: KEY, hw: 'h264_vaapi' });
  assert.deepEqual(p.tracks.map((t) => t.encoder), ['h264_vaapi', 'h264_vaapi', 'h264_vaapi']);
  const args = feederArgs({ ...s1080, encoder: 'h264_vaapi', tracks: p.tracks, audioBitrateK: 160 }, 'in.mp4');
  const text = args.join(' ');
  assert.ok(text.includes('-vaapi_device /dev/dri/renderD128'), 'the qualities are sent up to the chip, so it is named');
  assert.ok(args[args.indexOf('-filter_complex') + 1].includes('[p1]scale=1280:720:flags=bicubic,setsar=1,format=nv12,hwupload[v1]'));
  assert.ok(text.includes('-c:v:2 h264_vaapi -rc_mode:v:2 CBR -profile:v:2 high -b:v:2 1000k -maxrate:v:2 1000k -bufsize:v:2 2000k -g:v:2 60 -bf:v:2 2'));
  // NVENC tracks on a machine that has neither: no VAAPI device is asked for.
  assert.ok(!feederArgs(withPlan(), 'in.mp4').includes('-vaapi_device'));
});

test('with Quick Sync every quality is made on the chip, and only then', () => {
  const tracks = readConfig(qsvAnswer(), { key: KEY, hw: 'h264_qsv' }).tracks;
  const s = { ...s1080, encoder: 'h264_qsv', tracks, audioBitrateK: 160 };
  const info = { width: 1920, height: 1080, codec: 'h264', pix: 'yuv420p' };
  assert.ok(gpuFits(s, info));
  assert.ok(!gpuFits({ ...s, gpuPicture: false }, info));
  assert.ok(!gpuFits({ ...s, tracks: [tracks[0], { ...tracks[1], encoder: 'libx264' }] }, info), 'a quality another encoder makes has to come down to the processor');
  assert.ok(!gpuFits({ ...withPlan(), encoder: 'h264_qsv' }, info));
  const a = feederArgs(s, 'in.mp4', { gpu: true, overlay: { file: 'tag.png', x: 1400, y: 40, width: 480 }, fade: { sec: 1, end: 600 } });
  const graph = a[a.indexOf('-filter_complex') + 1];
  assert.ok(graph.startsWith('[0:v:0]scale_vaapi=w=1920:h=1080:format=nv12:extra_hw_frames=64,fps=60,hwmap=derive_device=qsv,format=qsv[main]'), graph);
  assert.ok(graph.includes('overlay_qsv=x=0:y=0:w=1920:h=1080:shortest=1[pic];[pic]split=3[p0][p1][p2]'), graph);
  assert.ok(graph.endsWith('[p0]null[v0];[p1]scale_qsv=w=1280:h=720[v1];[p2]fps=30,scale_qsv=w=852:h=480[v2]'), graph);
  assert.ok(!/\bscale=1280|format=yuv420p|hwdownload/.test(graph), 'nothing is scaled or brought down on the processor');
  const text = a.join(' ');
  assert.ok(text.includes('-hwaccel vaapi -hwaccel_device va -hwaccel_output_format vaapi'));
  assert.ok(text.includes('-map [v0] -map [v1] -map [v2] -map 0:a:0'));
  assert.ok(text.includes('-c:v:1 h264_qsv -preset:v:1 medium -profile:v:1 high -b:v:1 2500k'));
  // One quality on the chip is the chain it always was.
  const one = feederArgs({ ...s1080, encoder: 'h264_qsv' }, 'in.mp4', { gpu: true });
  assert.ok(one[one.indexOf('-filter_complex') + 1].endsWith('extra_hw_frames=24,fps=60,hwmap=derive_device=qsv,format=qsv[out]'));
  // The same video the software way: made once on the processor, each quality handed to Quick Sync.
  const soft = feederArgs(s, 'in.mp4');
  assert.ok(soft[soft.indexOf('-filter_complex') + 1].includes('[p1]scale=1280:720:flags=bicubic,setsar=1,format=nv12[v1]'));
});

test('whether this ffmpeg can send several qualities, and what the chip\'s driver is called', async () => {
  const { muxTrialArgs, driverTrialArgs, parseDriver } = await import('./ffargs.js');
  const m = muxTrialArgs().join(' ');
  assert.ok(m.includes('split=2[a][b] -map [a] -map [b]') && m.endsWith('-f flv pipe:1'));
  assert.ok(driverTrialArgs({ vaapiDevice: '/dev/dri/renderD129' }).join(' ').includes('-init_hw_device vaapi=va:/dev/dri/renderD129'));
  assert.ok(driverTrialArgs().join(' ').includes('vaapi=va:/dev/dri/renderD128'));
  const said = '[AVHWDeviceContext @ 0x55] libva: VA-API version 1.22.0\n[AVHWDeviceContext @ 0x55] Initialised VAAPI connection: version 1.22\n[AVHWDeviceContext @ 0x55] VAAPI driver: Intel iHD driver for Intel(R) Gen Graphics - 25.2.6 (a1b2c3).\n[AVHWDeviceContext @ 0x55] Driver not found in known nonstandard list, using standard behaviour.\n';
  assert.equal(parseDriver(said), 'Intel iHD driver for Intel(R) Gen Graphics - 25.2.6 (a1b2c3)');
  assert.equal(parseDriver('Failed to initialise VAAPI connection'), '');
});
