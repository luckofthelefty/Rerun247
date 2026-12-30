// The desktop app's own few choices, kept beside the service's data. Pure but for the two
// functions that read and write the file.
const fs = require('node:fs');

const DEFAULTS = {
  lan: false,          // the page can be opened from other devices at home
  toldTray: false,     // the "still running in the tray" note has been shown once
  width: 1320, height: 900,
};

function cleanConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const size = (v, min, max, fallback) => (Number.isFinite(Number(v)) ? Math.min(max, Math.max(min, Math.round(Number(v)))) : fallback);
  return {
    lan: r.lan === true,
    toldTray: r.toldTray === true,
    width: size(r.width, 900, 6000, DEFAULTS.width),
    height: size(r.height, 600, 4000, DEFAULTS.height),
  };
}

function readConfig(file) {
  try { return cleanConfig(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { return cleanConfig({}); }
}

function writeConfig(file, config) {
  const clean = cleanConfig(config);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(clean, null, 2));
  fs.renameSync(`${file}.tmp`, file);
  return clean;
}

// What the tray icon says when pointed at.
function trayText(status) {
  if (!status) return 'Rerun 24/7: starting';
  if (status.state === 'live') return `Rerun 24/7: live${status.title ? `\n${String(status.title).slice(0, 80)}` : ''}`;
  if (status.state === 'standby') return 'Rerun 24/7: live, on the standby picture';
  if (status.state === 'restarting') return 'Rerun 24/7: restarting the broadcast';
  if (status.state === 'needs-key') return 'Rerun 24/7: needs a stream key';
  return status.streaming ? 'Rerun 24/7: starting the stream' : 'Rerun 24/7: the stream is off';
}

module.exports = { DEFAULTS, cleanConfig, readConfig, writeConfig, trayText };
