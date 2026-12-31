// Enhanced Broadcasting: asks the machine what it is, and Twitch what it should send.
// The rules, and what is made of Twitch's answer, are in lib/enhanced.js.
import { execFile, spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import { capabilities, linuxCapabilities, configRequest, readConfig, CONFIG_URL } from './lib/enhanced.js';
import { muxTrialArgs, driverTrialArgs, parseDriver } from './lib/ffargs.js';

// One question to Windows: the processor, the Windows version and the graphics cards, with
// the memory of each card (the usual place caps it at 4 GB, the registry has the real size).
const ASK_WINDOWS = [
  "$ErrorActionPreference='SilentlyContinue'",
  '$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed',
  '$os = Get-CimInstance Win32_OperatingSystem | Select-Object Version,BuildNumber,OSArchitecture',
  "$cv = Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion' | Select-Object DisplayVersion,UBR",
  '$gpus = @(Get-CimInstance Win32_VideoController | Select-Object Name,PNPDeviceID,AdapterRAM,DriverVersion)',
  "$mem = @(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' | Select-Object MatchingDeviceId,'HardwareInformation.qwMemorySize')",
  '@{cpu=$cpu;os=$os;cv=$cv;gpus=$gpus;mem=$mem} | ConvertTo-Json -Depth 4 -Compress',
].join('; ');

function askWindows() {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ASK_WINDOWS],
      { windowsHide: true, timeout: 20000, maxBuffer: 4e6 }, (err, stdout) => {
        if (err) return reject(new Error('Windows did not say what graphics card this PC has'));
        try { return resolve(JSON.parse(String(stdout).trim())); } catch { return reject(new Error('Windows did not say what graphics card this PC has')); }
      });
  });
}

// ffmpeg run for a moment, for what it says. Resolves { code, text }; code is null when it
// did not start or did not finish in time.
function runFfmpeg(ffmpeg, args, ms = 15000) {
  return new Promise((resolve) => {
    let text = ''; let done = false; let child;
    const end = (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, text }); } };
    try { child = spawn(ffmpeg, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true }); } catch { return void resolve({ code: null, text: '' }); }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone already */ } end(null); }, ms);
    child.stderr.on('data', (d) => { if (text.length < 20000) text += d; });
    child.on('error', () => end(null));
    child.on('close', (code) => end(code));
  });
}

// The same question on Linux, answered by the machine's own files: the graphics chips that
// have a render node, the processor, the distribution. The driver's name is what ffmpeg
// says when it opens the chip. Inside a container /sys and /proc are the machine's own.
const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };
async function askLinux({ ffmpeg, run, vaapiDevice }) {
  const drm = '/sys/class/drm';
  let nodes = [];
  try { nodes = readdirSync(drm).filter((n) => /^renderD\d+$/.test(n)).sort(); } catch { /* no graphics at all */ }
  const cards = nodes.map((n) => ({
    node: n,
    vendor: read(`${drm}/${n}/device/vendor`).trim(),
    device: read(`${drm}/${n}/device/device`).trim(),
    vram: read(`${drm}/${n}/device/mem_info_vram_total`).trim(),
    gtt: read(`${drm}/${n}/device/mem_info_gtt_total`).trim(),
  }));
  const freq = '/sys/devices/system/cpu/cpu0/cpufreq';
  const driver = cards.length ? parseDriver((await run(ffmpeg, driverTrialArgs({ vaapiDevice }))).text) : '';
  return {
    osRelease: read('/etc/os-release'),
    cpuinfo: read('/proc/cpuinfo'),
    cpuKHz: Number(read(`${freq}/base_frequency`) || read(`${freq}/cpuinfo_max_freq`)) || 0,
    cards,
    pciIds: read('/usr/share/misc/pci.ids') || read('/usr/share/hwdata/pci.ids'),
    driver,
    uname: { sysname: os.type(), release: os.release(), version: os.version(), machine: os.machine() },
  };
}

function ownVersion() {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '0'; } catch { return '0'; }
}

// What Node knows about the machine without asking anything.
function base() {
  const cpus = os.cpus() || [];
  return { cpuName: cpus[0] ? cpus[0].model : '', cores: cpus.length || 1, speedMHz: cpus[0] ? cpus[0].speed : 0, totalMem: os.totalmem(), freeMem: os.freemem(), release: os.release(), arch: os.arch() };
}

// ask, send, run and platform are only handed in by the tests.
//   ask(s)       what the machine says about itself
//   send(body)   posts the request and resolves with { ok, status, text }
//   run(ffmpeg, args)  runs ffmpeg for a moment and resolves with { code, text }
//
// Windows: the app carries an ffmpeg that sends several qualities in one stream. Linux
// (Docker): the image's ffmpeg is tried once at the start, since only version 8 and newer
// can, and until then (and when it cannot) Enhanced Broadcasting is not offered.
export function createEnhance({ log = () => {}, platform = process.platform, ffmpeg = 'ffmpeg', run = runFfmpeg, ask = null, send = null, version = ownVersion(), url = process.env.RERUN247_ENHANCED_URL || CONFIG_URL } = {}) {
  const linux = platform === 'linux';
  const asks = ask || (linux ? (s) => askLinux({ ffmpeg, run, vaapiDevice: s && s.vaapiDevice }) : askWindows);
  let windows = null; // asked once: the hardware does not change while the service runs
  let can = platform === 'win32';
  let why = can ? '' : linux ? 'the ffmpeg here has not been tried yet' : 'it is only for Windows and Linux';
  const ready = !linux ? Promise.resolve() : run(ffmpeg, muxTrialArgs()).then((r) => {
    can = r.code === 0;
    why = can ? '' : r.code === null ? 'ffmpeg did not start' : 'the ffmpeg here cannot send several qualities in one stream (that takes ffmpeg 8 or newer)';
    if (!can) log(`Enhanced Broadcasting is not offered: ${why}`);
  });
  const post = send || (async (body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000) });
    return { ok: r.ok, status: r.status, text: await r.text() };
  });
  return {
    get available() { return can; },
    // Why it is not available, in words for the page and the log.
    get why() { return why; },
    // Settles once the ffmpeg has been tried (at once on Windows).
    ready,
    // What Twitch asks this PC to send for a broadcast with these settings. Throws with
    // words for the page. Neither the request nor the answer is ever logged: both can carry
    // the stream key.
    async plan(settings) {
      if (!windows) {
        try { windows = await asks(settings); } catch (e) { log(`Enhanced Broadcasting: ${e.message}`); }
      }
      const caps = (linux ? linuxCapabilities : capabilities)(windows, base(), settings.encoder);
      if (!caps.gpu.length) throw new Error(linux ? 'no graphics chip was found (in Docker, /dev/dri has to be passed to the container)' : 'no graphics card was found on this PC');
      const body = configRequest({ key: settings.streamKey, version, caps, settings });
      let answer;
      try {
        answer = await post(body);
      } catch (e) {
        throw new Error(`Twitch's configuration service did not answer${e && e.name === 'TimeoutError' ? ' in time' : ''}`);
      }
      let json = null;
      try { json = JSON.parse(answer.text); } catch { /* said below */ }
      if (!json || typeof json !== 'object') throw new Error(`Twitch's configuration service answered ${answer.status} with nothing this app can read`);
      return readConfig(json, { key: settings.streamKey, secure: /^rtmps:/i.test(String(settings.ingest || '')), hw: settings.encoder });
    },
  };
}
