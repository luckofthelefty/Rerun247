// Enhanced Broadcasting: asks Windows what this PC is, and Twitch what it should send.
// The rules, and what is made of Twitch's answer, are in lib/enhanced.js.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { capabilities, configRequest, readConfig, CONFIG_URL } from './lib/enhanced.js';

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

function ownVersion() {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version || '0'; } catch { return '0'; }
}

// What Node knows about the machine without asking anything.
function base() {
  const cpus = os.cpus() || [];
  return { cpuName: cpus[0] ? cpus[0].model : '', cores: cpus.length || 1, speedMHz: cpus[0] ? cpus[0].speed : 0, totalMem: os.totalmem(), freeMem: os.freemem(), release: os.release(), arch: os.arch() };
}

// ask, send and platform are only handed in by the tests.
//   ask()        what Windows says about the PC
//   send(body)   posts the request and resolves with { ok, status, text }
export function createEnhance({ log = () => {}, platform = process.platform, ask = askWindows, send = null, version = ownVersion(), url = process.env.RERUN247_ENHANCED_URL || CONFIG_URL } = {}) {
  let windows = null; // asked once: the hardware does not change while the service runs
  const post = send || (async (body) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000) });
    return { ok: r.ok, status: r.status, text: await r.text() };
  });
  return {
    available: platform === 'win32',
    // What Twitch asks this PC to send for a broadcast with these settings. Throws with
    // words for the page. Neither the request nor the answer is ever logged: both can carry
    // the stream key.
    async plan(settings) {
      if (!windows) {
        try { windows = await ask(); } catch (e) { log(`Enhanced Broadcasting: ${e.message}`); }
      }
      const caps = capabilities(windows, base(), settings.encoder);
      if (!caps.gpu.length) throw new Error('no graphics card was found on this PC');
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
      return readConfig(json, { key: settings.streamKey, secure: /^rtmps:/i.test(String(settings.ingest || '')) });
    },
  };
}
