// Keeps an eye on the machine and on the stream as it leaves: the processor, its
// temperature, memory, the disk, what is sent to Twitch and whether the video is being made
// as fast as it plays. Read from what Linux shows a container (/proc and /sys). On a
// machine without those (Windows) the processor and memory are asked of Node, and there is
// no temperature and no network count. Rules in lib/machine.js.
import { readFile, readdir, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { cpus, totalmem, freemem } from 'node:os';
import { parseStat, cpuPercent, parseMeminfo, parseLoad, parseNetDev, pickTemps, perSecond, streamRates, pushSample, middle } from './lib/machine.js';

export function createMachine({ player, dataDir, root = process.env.MACHINE_ROOT || '/', tickMs = 5000 }) {
  const read = async (path) => { try { return await readFile(join(root, path), 'utf8'); } catch { return ''; } };
  const list = async (path) => { try { return await readdir(join(root, path)); } catch { return []; } };

  // Every temperature sensor the kernel shows: [{ chip, label, c, id }].
  async function sensors() {
    const out = [];
    for (const d of (await list('sys/class/hwmon')).filter((x) => /^hwmon\d+$/.test(x))) {
      const base = `sys/class/hwmon/${d}`;
      const chip = (await read(`${base}/name`)).trim();
      if (!chip) continue;
      for (const f of (await list(base)).filter((x) => /^temp\d+_input$/.test(x))) {
        const raw = Number((await read(`${base}/${f}`)).trim());
        const label = (await read(`${base}/${f.replace('_input', '_label')}`)).trim();
        if (Number.isFinite(raw)) out.push({ chip, label, c: raw / 1000, id: d });
      }
    }
    if (out.length) return out;
    for (const z of (await list('sys/class/thermal')).filter((x) => /^thermal_zone\d+$/.test(x))) {
      const chip = (await read(`sys/class/thermal/${z}/type`)).trim();
      const raw = Number((await read(`sys/class/thermal/${z}/temp`)).trim());
      if (chip && Number.isFinite(raw)) out.push({ chip, label: '', c: raw / 1000, id: z });
    }
    return out;
  }

  // The same two numbers /proc/stat gives, from Node: time spent idle and time in all.
  function osStat() {
    let idle = 0;
    let total = 0;
    for (const c of cpus()) { idle += c.times.idle; for (const t of Object.values(c.times)) total += t; }
    return total > 0 ? { idle, total } : null;
  }

  const cores = cpus().length;
  let before = null;     // the reading before this one: { at, stat, net }
  const plays = [];      // the player's last few readings, for rates over 15 seconds
  const speeds = [];     // the last two minutes of speed, one every 15 seconds
  const history = [];    // one sample every 15 seconds, an hour of them
  let disk = { at: 0, freeGB: null, totalGB: null };
  let ticks = 0;
  let now = { at: 0, cores };
  let timer = null;

  async function tick() {
    const at = Date.now();
    const stat = parseStat(await read('proc/stat')) || osStat();
    const net = parseNetDev(await read('proc/net/dev'));
    const mem = parseMeminfo(await read('proc/meminfo')) || { totalKB: totalmem() / 1000, availableKB: freemem() / 1000 };
    const load = parseLoad(await read('proc/loadavg'));
    const temps = pickTemps(await sensors());
    if (at - disk.at > 60000) {
      try {
        const f = await statfs(dataDir);
        disk = { at, freeGB: (f.bavail * f.bsize) / 1e9, totalGB: (f.blocks * f.bsize) / 1e9 };
      } catch { disk = { at, freeGB: null, totalGB: null }; }
    }
    const play = player.stats();
    pushSample(plays, play, 4);
    const rates = streamRates(plays[0], plays[plays.length - 1]);
    const up = before && net && before.net ? perSecond(before.net.tx, net.tx, before.at, at) : null;
    const down = before && net && before.net ? perSecond(before.net.rx, net.rx, before.at, at) : null;
    const sending = !!player.pusher;
    now = {
      at, cores, sending,
      cpu: before ? cpuPercent(before.stat, stat) : null,
      load: load ? load[0] : null,
      memTotalGB: mem ? mem.totalKB / 1e6 : null,
      memUsedGB: mem ? (mem.totalKB - mem.availableKB) / 1e6 : null,
      cpuC: temps.cpuC, temps: temps.others,
      diskFreeGB: disk.freeGB, diskTotalGB: disk.totalGB,
      // What the stream itself comes to, and what leaves this machine's network port in all.
      kbps: sending ? rates.kbps : null,
      speed: sending && play.feeder ? rates.speed : null,
      fps: sending ? play.fps : null,
      dropped: play.drop,
      // Whether the video that is on has its picture made on the graphics chip, and whether
      // the chip has been given up on for this run of the service.
      gpu: sending && play.feeder ? !!play.gpu : null,
      gpuGaveUp: play.gpuGaveUp || '',
      upKbps: up == null ? null : (up * 8) / 1000,
      downKbps: down == null ? null : (down * 8) / 1000,
    };
    before = { at, stat, net };
    ticks += 1;
    if (ticks % 3 === 0) {
      if (now.speed != null) pushSample(speeds, now.speed, 8); else speeds.length = 0;
      const round = (x, d = 0) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
      pushSample(history, { at, kbps: round(now.kbps), up: round(now.upKbps), speed: round(now.speed, 2), cpu: round(now.cpu), c: round(now.cpuC) }, 240);
    }
  }

  return {
    start() { tick().catch(() => {}); timer = setInterval(() => tick().catch(() => {}), tickMs); },
    stop() { clearInterval(timer); },
    tick,
    current: () => now,
    history: () => history,
    // The speed the video has been made at over the last two minutes, once there are two
    // minutes of it: under 1 the stream is falling behind. Null when not known.
    steadySpeed: () => (speeds.length >= 8 ? middle(speeds) : null),
  };
}
