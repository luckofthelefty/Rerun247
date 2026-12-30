import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStat, cpuPercent, parseMeminfo, parseLoad, parseNetDev, pickTemps, perSecond, streamRates, pushSample, middle } from './machine.js';

test('the processor is read from two looks at /proc/stat', () => {
  const a = parseStat('cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 1 2 3 4\n');
  const b = parseStat('cpu  150 0 150 1300 200 0 0 0 0 0\n');
  assert.deepEqual(a, { idle: 800, total: 1000 });
  // 800 ticks on, 700 of them idle or waiting for the disk.
  assert.equal(cpuPercent(a, b), 12.5);
  assert.equal(cpuPercent(a, a), null);
  assert.equal(parseStat('nothing here'), null);
  assert.equal(cpuPercent(null, b), null);
});

test('memory, load and the network counters are read', () => {
  assert.deepEqual(parseMeminfo('MemTotal:        7870204 kB\nMemFree: 1 kB\nMemAvailable:    4423384 kB\n'), { totalKB: 7870204, availableKB: 4423384 });
  assert.equal(parseMeminfo('MemTotal: 5 kB'), null);
  assert.deepEqual(parseLoad('1.80 2.00 2.10 3/770 427\n'), [1.8, 2, 2.1]);
  assert.equal(parseLoad(''), null);
  const dev = 'Inter-|   Receive  |  Transmit\n face |bytes packets|bytes\n    lo:   17488     158    0    0    0     0          0         0    17488     158    0    0    0     0       0          0\n  eth0: 26011815  380356    0    0    0     0          0         0 2793054454  836764    0    0    0     0       0          0\n';
  assert.deepEqual(parseNetDev(dev), { rx: 26011815, tx: 2793054454 });
  assert.equal(parseNetDev('lo: 1 2 3 4 5 6 7 8 9 10\n'), null);
});

test('the processor temperature is its package reading, and other chips get a line each', () => {
  const t = pickTemps([
    { chip: 'acpitz', label: '', c: 27.8 },
    { chip: 'coretemp', label: 'Package id 0', c: 65 },
    { chip: 'coretemp', label: 'Core 0', c: 67 },
    { chip: 'nvme', label: 'Composite', c: 41, id: 'hwmon2' },
    { chip: 'nvme', label: 'Sensor 1', c: 44, id: 'hwmon2' },
    { chip: 'drivetemp', label: '', c: 0 },
  ]);
  assert.equal(t.cpuC, 65);
  assert.deepEqual(t.others, [{ name: 'Board', c: 27.8 }, { name: 'NVMe drive', c: 44 }]);
  assert.equal(pickTemps([{ chip: 'k10temp', label: 'Tctl', c: 50 }, { chip: 'k10temp', label: 'Tdie', c: 48 }]).cpuC, 50);
  assert.equal(pickTemps([]).cpuC, null);
});

test('counters become rates, and one that started over gives nothing that once', () => {
  assert.equal(perSecond(1000, 3000, 0, 2000), 1000);
  assert.equal(perSecond(3000, 1000, 0, 2000), null);
  assert.equal(perSecond(1, 2, 5, 5), null);
  const a = { at: 0, bytes: 0, feeder: 3, outSec: 100 };
  const b = { at: 10000, bytes: 7500000, feeder: 3, outSec: 109.5 };
  assert.deepEqual(streamRates(a, b), { kbps: 6000, speed: 0.95 });
  // Another video started in between: the speed is not known across the join.
  assert.equal(streamRates(a, { ...b, feeder: 4, outSec: 2 }).speed, null);
  assert.deepEqual(streamRates(null, b), { kbps: null, speed: null });
});

test('the history keeps its newest samples, and the middle of a few readings ignores an odd one', () => {
  const list = [];
  for (let i = 0; i < 7; i += 1) pushSample(list, i, 5);
  assert.deepEqual(list, [2, 3, 4, 5, 6]);
  assert.equal(middle([1, 0.2, 1, 1.01, null]), 1);
  assert.equal(middle([]), null);
});
