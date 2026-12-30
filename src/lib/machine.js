// Reading what Linux says about the machine, and turning counters into rates. Pure.

// The first line of /proc/stat: { idle, total } in ticks since the machine started.
export function parseStat(text) {
  const m = String(text || '').match(/^cpu\s+([\d\s]+)$/m);
  if (!m) return null;
  const n = m[1].trim().split(/\s+/).map(Number);
  if (n.length < 4 || n.some((x) => !Number.isFinite(x))) return null;
  // user nice system idle iowait irq softirq steal: waiting for the disk counts as idle.
  const idle = n[3] + (n[4] || 0);
  const total = n.slice(0, 8).reduce((a, b) => a + b, 0);
  return { idle, total };
}

// How busy the processor was between two readings of /proc/stat, 0 to 100, or null.
export function cpuPercent(before, after) {
  if (!before || !after) return null;
  const total = after.total - before.total;
  if (!(total > 0)) return null;
  return Math.min(100, Math.max(0, 100 * (1 - (after.idle - before.idle) / total)));
}

// /proc/meminfo: { totalKB, availableKB }, or null.
export function parseMeminfo(text) {
  const get = (name) => { const m = String(text || '').match(new RegExp(`^${name}:\\s+(\\d+)\\s*kB`, 'm')); return m ? Number(m[1]) : NaN; };
  const totalKB = get('MemTotal');
  const availableKB = get('MemAvailable');
  return Number.isFinite(totalKB) && Number.isFinite(availableKB) ? { totalKB, availableKB } : null;
}

// /proc/loadavg: the 1, 5 and 15 minute load, or null.
export function parseLoad(text) {
  const n = String(text || '').trim().split(/\s+/).slice(0, 3).map(Number);
  return n.length === 3 && n.every(Number.isFinite) ? n : null;
}

// /proc/net/dev: bytes received and sent over every interface but the loopback, or null.
// Inside a container that is the container's own traffic: what it sends is the stream.
export function parseNetDev(text) {
  let rx = 0;
  let tx = 0;
  let any = false;
  for (const line of String(text || '').split('\n')) {
    const m = line.match(/^\s*([^:\s]+):\s*(.+)$/);
    if (!m || m[1] === 'lo') continue;
    const n = m[2].trim().split(/\s+/).map(Number);
    if (n.length < 9 || !Number.isFinite(n[0]) || !Number.isFinite(n[8])) continue;
    rx += n[0];
    tx += n[8];
    any = true;
  }
  return any ? { rx, tx } : null;
}

// The temperatures worth showing from every sensor found: [{ chip, label, c }] in, and out
//   { cpuC, others: [{ name, c }] }
// The processor's is its package reading, or its hottest core. A sensor that reads nothing
// sensible (unplugged ones say 0 or -273) is left out.
const CPU_CHIPS = /^(coretemp|k10temp|zenpower|cpu_thermal|x86_pkg_temp)$/i;
const NAMES = { acpitz: 'Board', nvme: 'NVMe drive', drivetemp: 'Drive', pch_cannonlake: 'Chipset', iwlwifi_1: 'Wi-Fi' };
export function pickTemps(sensors) {
  const ok = (sensors || []).filter((s) => Number.isFinite(s.c) && s.c > 1 && s.c < 150);
  const cpu = ok.filter((s) => CPU_CHIPS.test(s.chip));
  const pkg = cpu.find((s) => /package/i.test(s.label || ''));
  const cpuC = pkg ? pkg.c : cpu.length ? Math.max(...cpu.map((s) => s.c)) : null;
  // One line per chip that is not the processor: its hottest reading.
  const byChip = new Map();
  for (const s of ok) {
    if (CPU_CHIPS.test(s.chip)) continue;
    const key = s.id || s.chip;
    const had = byChip.get(key);
    if (!had || s.c > had.c) byChip.set(key, { name: s.name || NAMES[s.chip] || s.chip, c: s.c });
  }
  return { cpuC, others: [...byChip.values()].slice(0, 8) };
}

// How fast a counter grew between two readings, per second, or null. A counter that went
// backwards (the thing it counts started over) gives null for that once.
export function perSecond(before, after, beforeMs, afterMs) {
  if (!Number.isFinite(before) || !Number.isFinite(after) || !(afterMs > beforeMs) || after < before) return null;
  return (after - before) / ((afterMs - beforeMs) / 1000);
}

// What the stream is doing between two readings of the player:
//   { kbps, speed } where speed is seconds of video made per second of clock (1 is keeping
//   up) and is only known while the same video was playing at both readings.
export function streamRates(before, after) {
  if (!before || !after) return { kbps: null, speed: null };
  const bytes = perSecond(before.bytes, after.bytes, before.at, after.at);
  const sameFeeder = before.feeder && before.feeder === after.feeder;
  const made = sameFeeder ? perSecond(before.outSec, after.outSec, before.at, after.at) : null;
  return { kbps: bytes == null ? null : (bytes * 8) / 1000, speed: made };
}

// Adds a sample to the history and drops what is older than it keeps.
export function pushSample(list, sample, max = 240) {
  list.push(sample);
  if (list.length > max) list.splice(0, list.length - max);
  return list;
}

// The middle value of the last few readings: one odd reading does not count.
export function middle(values) {
  const v = (values || []).filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}
