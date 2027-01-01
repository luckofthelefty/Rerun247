// The control page. Plain script on Bootstrap 5, no build step.
const $ = (sel) => document.querySelector(sel);
let S = null;          // the last state from the server
let videos = [];       // the library, loaded when its tab is opened
let tab = 'air';
const libFilter = { q: '', source: '' };

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  return put(el, ...kids);
}

// Adds children; nothing for null or false.
function put(el, ...kids) {
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

// Puts new content in an element. A part that is left out (null) is skipped; handed to the
// browser as it is, it would be written out as the word null.
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
const icon = (name) => h('i', { class: `bi bi-${name}`, 'aria-hidden': 'true' });
// The encoder in use: with the setting on Automatic, the one the service's trials came out at.
const autoEncoder = () => (S.settings && S.settings.encoder === 'auto' && S.status && S.status.encoder && S.status.encoder.auto ? S.status.encoder : null);
const encoderNow = () => (autoEncoder() ? autoEncoder().name : S.settings.encoder);
// Enhanced Broadcasting for the broadcast that is on: its qualities, or why it is not in use.
const enhancedNow = () => (S.status && S.status.enhanced) || null;
// What the stream is set to come to: with Enhanced Broadcasting, all its qualities together.
const setKbps = () => { const e = enhancedNow(); return e && e.on ? e.videoK + e.audioK : S.settings.videoBitrateK + S.settings.audioBitrateK; };

async function api(path, body) {
  const res = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && json.error === 'password') { askPassword(); throw new Error('Sign in first.'); }
  if (!res.ok) throw new Error(json.error || `The server answered ${res.status}`);
  return json;
}

function toast(text, bad) {
  const el = $('#toast');
  $('#toast-text').textContent = text;
  el.classList.toggle('bad', !!bad);
  bootstrap.Toast.getOrCreateInstance(el, { delay: bad ? 6000 : 2500 }).show();
}

// Runs a call, says what went wrong, and reads the state again.
async function act(path, body, done) {
  try {
    const r = await api(path, body || {});
    if (done) toast(done);
    await refresh();
    return r;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

const length = (sec) => {
  if (sec == null) return '';
  if (sec < 60) return `${Math.round(sec)} sec`;
  const hrs = Math.floor(sec / 3600);
  const min = Math.floor((sec % 3600) / 60);
  return hrs ? `${hrs} h ${String(min).padStart(2, '0')} min` : `${min} min`;
};
const span = (ms) => {
  const min = Math.max(0, Math.round(ms / 60000));
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
};
const time = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const clock = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const day = (ms) => new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const niceDate = (ymd) => (ymd ? new Date(`${ymd}T12:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const gb = (bytes) => `${(bytes / 1e9).toFixed(1)} GB`;
const dots = (...parts) => parts.filter(Boolean).join(' · ');

// ---------- building blocks ----------
function card(title, meta, ...body) {
  return h('div', { class: 'card h-100' }, h('div', { class: 'card-header' }, h('h2', {}, title), meta ? h('span', { class: 'meta' }, meta) : null), body);
}
const cardBody = (...kids) => h('div', { class: 'card-body' }, kids);
const empty = (text) => h('div', { class: 'card-body text-secondary' }, text);
const btn = (label, onclick, cls = 'btn-plain', ic = '') => h('button', { type: 'button', class: `btn ${cls}`, onclick }, ic ? [icon(ic), ' '] : null, label);
const small = (label, onclick, cls = 'btn-plain') => h('button', { type: 'button', class: `btn btn-sm ${cls}`, onclick }, label);
const bar = (pct, cls = '', thin = false) => h('div', { class: `progress${thin ? ' thin' : ''}`, role: 'progressbar', 'aria-valuenow': Math.round(pct), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('div', { class: `progress-bar ${cls}`, style: `width:${pct}%` }));
const table = (heads, rows) => h('div', { class: 'table-responsive' }, h('table', { class: 'table table-hover align-middle' },
  h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col', class: t === '' ? 'acts' : '' }, t)))), h('tbody', {}, rows)));

// A button that has to be pressed twice, for things that cannot be taken back.
function twoPress(label, sure, fn, cls = 'btn-outline-danger', size = 'btn-sm') {
  const b = h('button', { type: 'button', class: `btn ${size} ${cls}`, onclick: () => {
    if (b.dataset.armed) return fn();
    b.dataset.armed = '1';
    b.textContent = sure;
    setTimeout(() => { delete b.dataset.armed; b.textContent = label; }, 4000);
    return null;
  } }, label);
  return b;
}

function field(label, control, col = 'col-md-4') {
  control.id = control.id || `f${Math.random().toString(36).slice(2, 9)}`;
  return h('div', { class: col }, h('label', { class: 'form-label', for: control.id }, label), control);
}
const input = (attrs) => h('input', { class: 'form-control', ...attrs });
const select = (options, value, attrs = {}) => h('select', { class: 'form-select', ...attrs }, options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t)));

function dialog(title, body, okLabel, onOk) {
  $('#modal-title').textContent = title;
  $('#modal-body').replaceChildren(body);
  const m = bootstrap.Modal.getOrCreateInstance($('#modal'));
  $('#modal-foot').replaceChildren(btn('Cancel', () => m.hide()), btn(okLabel, () => onOk(m), 'btn-primary'));
  m.show();
  return m;
}
const dialogOpen = () => $('#modal').classList.contains('show');

// ---------- unsaved changes ----------
// The pages with one Save at their end (Settings, Chat). Save stands at the end of the page,
// and floats at the bottom of the window from the first change until it is saved or put back.
//   read()     what Save would send, as text
//   discard()  draws the page again from what is saved
// While a page has unsaved changes nothing draws it again by itself (show, the timer below).
const forms = {};
const unsaved = (name) => !!(forms[name] && forms[name].dirty);
function saveBar(name, save, read, discard) {
  const was = read();
  const note = h('span', { class: 'save-note me-auto' }, 'You have unsaved changes');
  const back = btn('Discard', () => { delete forms[name]; discard(); markUnsaved(); });
  const bar = h('div', { class: 'save-bar' }, note, back, save);
  const check = () => {
    form.dirty = read() !== was;
    bar.classList.toggle('floating', form.dirty);
    note.hidden = !form.dirty;
    back.hidden = !form.dirty;
    markUnsaved();
  };
  const form = { dirty: false, check };
  forms[name] = form;
  check();
  return bar;
}
// A message at the bottom of the window stands above the floating bar.
function markUnsaved() { document.body.classList.toggle('has-save-bar', unsaved(tab)); }
for (const name of ['settings', 'chat']) {
  const look = () => { if (forms[name]) forms[name].check(); };
  for (const type of ['input', 'change']) $(`#${name}`).addEventListener(type, look);
  $(`#${name}`).addEventListener('click', () => setTimeout(look, 0)); // a row added or removed
}

function askPassword() {
  if (dialogOpen()) return;
  const pw = input({ type: 'password' });
  const go = async (m) => {
    const res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw.value }) });
    if (res.ok) { m.hide(); refresh(); } else toast('That is not the password.', true);
  };
  const m = dialog('Password', h('div', { class: 'row' }, field('Password for this page', pw, 'col-12')), 'Sign in', go);
  pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(m); });
}

// ---------- getting started ----------
// Videos from the web (YouTube, a Twitch VOD) need yt-dlp, which is optional. Without it the
// page leaves out what only matters for downloads.
const hasWeb = () => !!(S.ytdlp && S.ytdlp.version) || S.sources.some((x) => x.type === 'youtube');
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
const timeIn = (zone) => { try { return new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: zone }); } catch { return ''; } };
const zoneText = (zone) => String(zone || '').replace(/_/g, ' ');
const videosText = (n, more) => (n ? `${more ? 'over ' : ''}${n.toLocaleString('en-US')} ${n === 1 ? 'video' : 'videos'}` : 'no videos');

// A folder as it is known to someone who chose it on their own PC: from the connected
// folder of videos down, never the path it has inside the container.
function folderShown(path) {
  const root = S.media && S.media.root;
  if (!root || !path) return path || '';
  if (path === root) return 'The videos folder';
  const sep = root.includes('\\') ? '\\' : '/';
  return path.startsWith(root + sep) ? path.slice(root.length + 1).split(sep).join(' / ') : path;
}

// In the Windows app a folder is chosen in Windows' own dialog, and any folder on the PC
// can be one. Anywhere else it is chosen by pressing through the connected folder of videos.
const canPick = () => !!(window.desktop || (S.media && S.media.root));
async function pickFolder(after) {
  if (!window.desktop) { chooseFolder(after); return; }
  const path = await window.desktop.chooseFolder();
  if (!path) return;
  if (await act('/api/sources', { type: 'folder', path }, 'Added. Its videos are being read now.') && after) after();
}

// Choosing a folder by pressing through the connected folder of videos.
function chooseFolder(after) {
  const body = h('div');
  let here = null;
  const m = dialog('Choose a folder of videos', body, 'Use this folder', async () => {
    if (!here) return;
    if (!here.videos) { toast('There are no videos in this folder yet.', true); return; }
    const added = await act('/api/sources', { type: 'folder', path: here.path, ...(here.path === here.root ? { name: 'My videos' } : {}) }, 'Added. Its videos are being read now.');
    if (added) { m.hide(); if (after) after(); }
  });
  async function open(path) {
    try { here = await api('/api/folders', { path }); } catch (e) { here = null; body.replaceChildren(h('div', { class: 'text-danger' }, e.message)); return; }
    const have = S.sources.some((x) => x.type === 'folder' && x.path === here.path);
    const row = (ic, name, meta, to) => h('button', { type: 'button', class: 'list-group-item list-group-item-action d-flex justify-content-between align-items-center gap-3', onclick: () => open(to) },
      h('span', { class: 'clip' }, icon(ic), ` ${name}`), meta ? h('span', { class: 'text-secondary small text-nowrap' }, meta) : null);
    fill(body,
      h('div', { class: 'field-name' }, 'Folder'),
      h('div', { class: 'mb-1' }, here.shown ? `The videos folder / ${here.shown}` : 'The videos folder'),
      h('div', { class: 'text-secondary small mb-3' }, here.videos ? `${videosText(here.videos, here.more)}, the folders inside it included. They all play.` : 'No videos here yet.'),
      here.up || here.folders.length ? h('div', { class: 'list-group folder-list' },
        here.up ? row('arrow-up', 'Up one folder', '', here.up) : null,
        here.folders.map((x) => row('folder', x.name, videosText(x.videos, x.more), x.path))) : null,
      !here.videos && !here.up ? h('div', { class: 'd-flex align-items-center justify-content-between gap-3 mt-3' },
        h('span', { class: 'text-secondary' }, 'Put video files in the folder this install was pointed at, then look again.'), small('Look again', () => open(here.path))) : null,
      have ? h('div', { class: 'text-warning small mt-3' }, 'This folder is already a source.') : null,
    );
  }
  open('');
}

function streamKeyDialog(after) {
  const key = input({ type: 'password', autocomplete: 'off', placeholder: 'live_000000000_xxxxxxxxxxxxxxxxxxxx' });
  const go = async (m) => {
    if (!key.value.trim()) { key.focus(); return; }
    if (await act('/api/settings', { streamKey: key.value.trim() }, 'Saved.')) { m.hide(); if (after) after(); }
  };
  const m = dialog('Stream key', h('div', { class: 'row g-3' },
    field('Stream key of the channel the reruns go to', key, 'col-12'),
    h('div', { class: 'col-12 small text-secondary' }, 'On Twitch, signed in as that channel: Creator Dashboard, Settings, Stream, Primary Stream key, Copy. ',
      h('a', { href: 'https://dashboard.twitch.tv/settings/stream', target: '_blank', rel: 'noreferrer' }, 'Open that page'), '. The key is saved on this machine.')), 'Save', go);
  key.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(m); });
}

// Setting, changing or (with next left out) removing the page's password.
function passwordDialog(mode, after) {
  const set = S.auth.set;
  const cur = input({ type: 'password', autocomplete: 'current-password' });
  const next = input({ type: 'password', autocomplete: 'new-password' });
  const again = input({ type: 'password', autocomplete: 'new-password' });
  const remove = mode === 'remove';
  const go = async (m) => {
    if (!remove && next.value !== again.value) { toast('The two new passwords are not the same.', true); again.focus(); return; }
    if (!remove && next.value.length < 6) { toast('A password needs at least 6 characters.', true); next.focus(); return; }
    try {
      await api('/api/password', { current: cur.value, next: remove ? '' : next.value });
      toast(remove ? 'The page has no password now.' : 'Saved. Other browsers are asked for it.');
      m.hide();
      await refresh();
      if (after) after();
    } catch (e) { toast(e.message, true); }
  };
  dialog(remove ? 'Remove the password' : set ? 'Change the password' : 'Set a password', h('div', { class: 'row g-3' },
    set ? field('The password in use now', cur, 'col-12') : null,
    remove ? null : [field('New password (6 characters or more)', next, 'col-12'), field('The same once more', again, 'col-12')],
    remove ? null : h('div', { class: 'col-12 small text-secondary' }, 'Forgot it? Stop the service and delete admin.json in its data folder.')),
  remove ? 'Remove it' : 'Save', go);
}

// The first steps of a new install, on the On air tab until a folder and a stream key are
// in and the card is closed. An install that already had both never sees it. The rows are
// numbered by the stylesheet, so a row that Basic leaves out does not leave a gap.
function setupCard() {
  const s = S.settings;
  const needed = !s.hasStreamKey || !S.sources.length;
  if (needed) localStorage.setItem('ao:setup', '1');
  else if (localStorage.getItem('ao:setup') !== '1') return null;
  const zone = S.zone || '';
  const mine = browserZone();
  const zoneOff = !!mine && !!zone && mine !== zone && timeIn(mine) !== timeIn(zone);
  const names = S.sources.filter((x) => x.type !== 'singles').map((x) => x.name);
  const out = S.counts.videos - S.counts.playable;
  const outText = out > 0 ? ` ${out === S.counts.videos ? 'None of them' : `${out} of them`} can play now: shorter than ${s.minMinutes} minutes (Settings, Rotation) or switched off in the Library.` : '';
  const onSchedule = S.schedule.length;
  const preview = isPreview();
  const rows = [
    { done: !!S.sources.length, title: 'Choose your videos',
      text: S.sources.length ? `${videosText(S.counts.videos)} from ${names.join(', ') || 'videos added one at a time'}.${outText} More can be added on the Sources tab.` : 'Choose the folder your videos are in. Every video in it plays, the folders inside it included. The files stay where they are.',
      action: S.sources.length ? null : canPick() ? small('Choose a folder', () => pickFolder(), 'btn-primary') : h('a', { class: 'btn btn-sm btn-primary', href: '#sources' }, 'Open Sources') },
    { done: s.hasStreamKey, title: 'Paste your Twitch stream key',
      text: s.hasStreamKey ? 'Saved on this machine.' : 'The key Twitch gives the channel the reruns go to. It is how the video gets there.',
      action: s.hasStreamKey ? null : small('Enter the stream key', () => streamKeyDialog(), 'btn-primary') },
    { done: onSchedule > 0, optional: true, title: 'Put a show on the schedule',
      text: onSchedule ? `${onSchedule === 1 ? 'One time is' : `${onSchedule} times are`} on the schedule. The rest of the time your videos play in a random order.` : 'A show plays at the same time on the days you pick. Without one, your videos play in a random order.',
      action: !S.sources.length ? null : small(onSchedule ? 'Add another show' : 'Set up a schedule', () => scheduleWizard(), onSchedule || needed ? 'btn-plain' : 'btn-primary') },
    zoneOff ? { done: false, title: 'Check the clock',
      text: `Schedule times go by ${zoneText(zone)}, where it is ${timeIn(zone)}. This browser is in ${zoneText(mine)}, where it is ${timeIn(mine)}.`,
      action: small(`Use ${zoneText(mine)}`, () => act('/api/settings', { timeZone: mine }, 'Saved.')) } : null,
    { done: S.auth.set, optional: true, adv: true, title: 'Password for this page',
      text: S.auth.set ? 'This page asks for it in every browser, once.' : 'Without one, anyone who can open this page can run the stream.',
      action: S.auth.set ? null : small('Set a password', () => passwordDialog('set')) },
    { done: s.streaming, title: preview ? 'Start the preview' : 'Go live',
      text: s.streaming ? 'The stream is switched on.' : needed ? 'When your videos and the stream key are in, this starts the stream.' : preview ? 'This starts the preview.' : 'This starts streaming your videos to your Twitch channel.',
      action: s.streaming || needed ? null : small(preview ? 'Start the preview' : 'Go live', () => act('/api/settings', { streaming: true }, preview ? 'Starting the preview.' : 'Going live.'), 'btn-primary') },
  ].filter(Boolean);
  // The step to do now: the first one still open that is not optional, else the first open one.
  const now = rows.find((r) => !r.done && !r.optional) || rows.find((r) => !r.done);
  // One button stands out: the one for the step to do now.
  for (const r of rows) if (r.action && r !== now) r.action.classList.replace('btn-primary', 'btn-plain');
  const step = (r) => h('li', { class: `list-group-item d-flex align-items-start gap-3${r.adv ? ' adv' : ''}${r === now ? ' now' : ''}` },
    h('span', { class: `step-mark ${r.done ? 'done' : 'step-no'}` }, r.done ? icon('check-circle-fill') : null),
    h('div', { class: 'flex-grow-1 min-w-0' }, h('div', { class: 'step-title' }, r.title, r.optional && !r.done ? h('span', { class: 'text-secondary fw-normal' }, ' (optional)') : null), h('div', { class: 'small text-secondary keep-help' }, r.text)),
    r.action ? h('div', { class: 'flex-shrink-0' }, r.action) : null);
  return h('div', { class: 'mb-3' }, h('div', { class: 'card' },
    h('div', { class: 'card-header' }, h('h2', {}, 'Getting started'), needed ? null : small('Hide this', () => { localStorage.removeItem('ao:setup'); drawAir(); })),
    h('ul', { class: 'list-group list-group-flush steps' }, rows.map(step))));
}

// How the page looks on this device: light or dark, high contrast and the font. These are
// applied the moment they are changed and kept in this browser (theme.js), not with the
// stream's settings, so the Save button has nothing to do with them.
function lookCard() {
  const chosen = window.look.get();
  const theme = select([['system', 'Match this device'], ['light', 'Light'], ['dark', 'Dark']], chosen.theme, { id: 'look-theme' });
  theme.addEventListener('change', () => window.look.set('theme', theme.value));
  const font = select([['standard', 'Standard'], ['opendyslexic', 'OpenDyslexic, made for dyslexia'], ['atkinson', 'Atkinson Hyperlegible, letters that are hard to mix up'], ['lexend', 'Lexend, wide and evenly spaced']], chosen.font, { id: 'look-font' });
  font.addEventListener('change', () => window.look.set('font', font.value));
  const contrast = h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id: 'look-contrast', checked: window.look.now().contrast === 'high' });
  contrast.addEventListener('change', () => window.look.set('contrast', contrast.checked ? 'high' : 'normal'));
  return card('Appearance and accessibility', window.desktop ? 'Kept on this PC' : 'Kept in this browser', cardBody(h('div', { class: 'row g-3 keep-help' },
    field('Light or dark', theme, 'col-md-3'),
    field('Font', font, 'col-md-5'),
    h('div', { class: 'col-md-4 d-flex align-items-end' }, h('div', { class: 'form-check form-switch mb-2' }, contrast, h('label', { class: 'form-check-label', for: 'look-contrast' }, 'High contrast'))),
    h('div', { class: 'col-12 small text-secondary' }, 'These apply right away and only affect this page. High contrast is black and white with stronger lines.'))));
}
// The sun and moon button, the system's own setting or another window can change the look
// while the card is on screen: its controls follow.
document.addEventListener('lookchange', () => {
  const chosen = window.look.get();
  if ($('#look-theme')) $('#look-theme').value = chosen.theme;
  if ($('#look-font')) $('#look-font').value = chosen.font;
  if ($('#look-contrast')) $('#look-contrast').checked = window.look.now().contrast === 'high';
});

// ---------- navbar ----------
const STATES = { live: ['Live', 'state-live'], standby: ['Standby', 'state-wait'], restarting: ['Restarting', 'state-wait'], 'needs-key': ['Needs a stream key', 'state-wait'], off: ['Off', 'state-off'] };

function drawHeader() {
  const [label, cls] = STATES[S.status.state] || STATES.off;
  const previewOnly = isPreview();
  const pill = $('#pill');
  pill.textContent = previewOnly && S.status.state === 'live' ? 'Preview only' : label;
  pill.className = `state ${cls}`;
  const power = $('#power');
  const on = S.settings.streaming;
  power.hidden = false;
  power.textContent = on ? (previewOnly ? 'Stop the preview' : 'Stop the stream') : (previewOnly ? 'Start the preview' : 'Go live');
  power.className = `btn ${on ? 'btn-outline-danger' : 'btn-primary'}`;
  power.onclick = () => act('/api/settings', { streaming: !on }, on ? 'Stopping.' : (previewOnly ? 'Starting the preview.' : 'Going live.'));
}

// "preview" as the Twitch server plays everything and sends it nowhere.
const isPreview = () => /^preview$/i.test(String(S.settings.ingest || '').trim());
const previewUrl = () => `${location.origin}/preview.ts`;
function copyText(text) {
  const done = () => toast('Copied.');
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(done);
  // A page on plain http has no clipboard access, so the old way is used.
  const box = h('textarea', { style: 'position:fixed;opacity:0' });
  box.value = text;
  document.body.append(box);
  box.select();
  try { document.execCommand('copy'); done(); } catch { toast(text); }
  box.remove();
  return undefined;
}

// ---------- on air ----------
const FROM = { schedule: 'Scheduled', queue: 'Queued', rotation: 'Rotation', held: 'Carries on' };

// What is being downloaded, as one line.
function downloadLine() {
  const d = S.downloads;
  if (d.paused) return h('span', { class: 'tag tag-warn' }, 'Downloads are paused');
  if (!d.current) return h('span', { class: 'text-secondary' }, 'Nothing is downloading.');
  const c = d.current;
  return [h('div', { class: 'text-truncate' }, `Downloading ${c.title}`),
    h('div', { class: 'small text-secondary mono' }, [c.percent != null ? `${Math.round(c.percent)}%` : '', c.rate].filter(Boolean).join(', '))];
}

function readiness(item) {
  if (item.ready) return h('span', { class: 'tag tag-good' }, 'Ready');
  if (item.percent != null) return [h('span', { class: 'tag tag-warn' }, `Downloading ${Math.round(item.percent)}%`), item.rate ? h('div', { class: 'small text-secondary mono mt-1' }, item.rate) : null];
  if (item.error) return h('span', { class: 'tag tag-bad', title: item.error }, 'Could not download');
  return h('span', { class: 'tag' }, S.downloads.paused ? 'Downloads paused' : 'Not downloaded yet');
}

// ---- the stream and the machine: figures for now, and the last hour as three small charts ----
let H = [];        // the last hour, a sample every 15 seconds
let hAt = 0;       // when it was last fetched
let hDrawn = -1;   // the fetch the charts on the page were drawn from
let machineTiles = null;
let machineCharts = null;
let machineCard = null;
async function loadHistory() {
  try { H = await api('/api/machine/history'); hAt = Date.now(); } catch { /* the next try may work */ }
}
const svg = (tag, attrs = {}) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};
const whole = (n) => Math.round(n).toLocaleString('en-US');
const mbps = (kbps) => (kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbps` : `${whole(kbps)} kbps`);
const size = (g) => (g >= 1000 ? `${(g / 1000).toFixed(1)} TB` : `${g >= 100 ? whole(g) : g.toFixed(1)} GB`);

// One measure over the last hour. The scale is fixed (lo to hi), so the same height means the
// same thing from one look to the next; `mark` draws a dashed line at a limit.
function hourChart(key, title, say, { lo = 0, hi = 100, mark = null, markText = '' } = {}) {
  const now = Date.now();
  const from = now - 3600000;
  const pts = H.filter((p) => p[key] != null && p.at >= from);
  const box = h('div', { class: 'hour' }, h('div', { class: 'field-name' }, title));
  if (pts.length < 2) {
    box.append(h('div', { class: 'hour-none' }, 'Fills in as it runs'));
    return box;
  }
  const W = 320;
  const Ht = 64;
  const top = Math.max(hi, ...pts.map((p) => p[key]));
  const x = (at) => ((at - from) / 3600000) * W;
  const y = (v) => Ht - 2 - ((Math.min(top, Math.max(lo, v)) - lo) / (top - lo || 1)) * (Ht - 4);
  // A break of more than a minute between samples is a break in the line.
  let d = '';
  pts.forEach((p, i) => { d += `${i && p.at - pts[i - 1].at < 60000 ? 'L' : 'M'}${x(p.at).toFixed(1)} ${y(p[key]).toFixed(1)}`; });
  const pic = svg('svg', { viewBox: `0 0 ${W} ${Ht}`, preserveAspectRatio: 'none', class: 'hour-pic', role: 'img', 'aria-label': `${title}, the last hour` });
  pic.append(svg('line', { x1: 0, x2: W, y1: Ht - 1, y2: Ht - 1, class: 'hour-base' }));
  if (mark != null && mark < top) pic.append(svg('line', { x1: 0, x2: W, y1: y(mark), y2: y(mark), class: 'hour-mark' }));
  pic.append(svg('path', { d, class: 'hour-line', 'vector-effect': 'non-scaling-stroke' }));
  const cross = svg('line', { y1: 0, y2: Ht, class: 'hour-cross', 'vector-effect': 'non-scaling-stroke' });
  cross.style.display = 'none';
  pic.append(cross);
  const vals = pts.map((p) => p[key]);
  const rest = `Low ${say(Math.min(...vals))}, high ${say(Math.max(...vals))}${mark != null && markText ? `. ${markText}` : ''}`;
  const read = h('div', { class: 'hour-read' }, rest);
  // Pointing at the chart reads off the sample nearest the pointer.
  pic.addEventListener('pointermove', (e) => {
    const r = pic.getBoundingClientRect();
    const at = from + ((e.clientX - r.left) / r.width) * 3600000;
    const p = pts.reduce((a, b) => (Math.abs(b.at - at) < Math.abs(a.at - at) ? b : a));
    cross.setAttribute('x1', x(p.at));
    cross.setAttribute('x2', x(p.at));
    cross.style.display = '';
    read.textContent = `${time(p.at)}: ${say(p[key])}`;
  });
  pic.addEventListener('pointerleave', () => { cross.style.display = 'none'; read.textContent = rest; });
  box.append(pic, h('div', { class: 'd-flex justify-content-between hour-ends' }, h('span', {}, time(from)), h('span', {}, 'Now')), read);
  return box;
}

function machineBox() {
  const m = S.machine;
  if (!m || !m.at) return null;
  const s = S.settings;
  const tile = (name, value, sub, warn) => h('div', { class: 'col' },
    h('div', { class: 'field-name' }, name),
    h('div', { class: 'stat-value num' }, value),
    sub ? h('div', { class: `small ${warn ? 'text-warning' : 'text-secondary'}` }, sub) : null);
  const tiles = [];
  if (m.sending) {
    tiles.push(tile('Stream bitrate', m.kbps == null ? 'Measuring' : `${whole(m.kbps)} kbps`, `Set to ${whole(setKbps())} kbps`));
    if (m.speed != null) tiles.push(tile('Speed', `${m.speed.toFixed(2)}x`, m.speed < 0.95 ? 'Falling behind: viewers see it buffer' : dots('Keeping up', m.fps ? `${Math.round(m.fps)} fps` : ''), m.speed < 0.95));
  }
  if (m.sending && m.gpu != null && encoderNow() === 'h264_qsv' && s.gpuPicture && chipChain()) {
    tiles.push(tile('Picture made on', m.gpu ? 'Graphics chip' : 'Processor',
      m.gpu ? 'Decoded, fitted and encoded there' : m.gpuGaveUp === 'slow' ? 'The chip fell behind and was given up on' : m.gpuGaveUp ? 'The chip refused three videos in a row' : 'This video does not suit the chip', !m.gpu && m.gpuGaveUp));
  }
  if (m.upKbps != null) tiles.push(tile('Upload', mbps(m.upKbps), 'Everything this service sends'));
  if (m.cpu != null) tiles.push(tile('Processor', `${Math.round(m.cpu)}%`, m.load != null ? `Load ${m.load.toFixed(1)} on ${m.cores} cores` : ''));
  if (m.cpuC != null) tiles.push(tile('Processor temperature', `${Math.round(m.cpuC)} °C`, m.cpuC >= 90 ? 'Running hot' : (m.temps || []).map((t) => `${t.name} ${Math.round(t.c)} °C`).join(', '), m.cpuC >= 90));
  if (m.memTotalGB != null) tiles.push(tile('Memory', `${m.memUsedGB.toFixed(1)} of ${m.memTotalGB.toFixed(1)} GB`, 'In use on the whole machine'));
  if (m.diskFreeGB != null) tiles.push(tile('Disk', `${size(m.diskFreeGB)} free`, `Of ${size(m.diskTotalGB)}, where the videos are kept`));
  if (!tiles.length) return null;
  if (!machineCard) {
    machineTiles = h('div', { class: 'row row-cols-2 row-cols-md-4 row-cols-xxl-7 g-3' });
    machineCharts = h('div', { class: 'row g-4' });
    machineCard = h('div', { class: 'mb-3' }, card('Stream and machine', 'Now, and the last hour', cardBody(machineTiles, h('hr'), machineCharts)));
  }
  machineTiles.replaceChildren(...tiles);
  // The charts are only drawn again when there is new history, so pointing at one is not undone.
  if (hDrawn !== hAt) {
    hDrawn = hAt;
    const target = setKbps();
    // Where no temperature can be read (Windows) there are two charts and not three.
    const warm = m.cpuC != null || H.some((x) => x.c != null);
    const col = warm ? 'col-md-4' : 'col-md-6';
    fill(machineCharts,
      h('div', { class: col }, hourChart('kbps', 'Stream bitrate', (v) => `${whole(v)} kbps`, { hi: target * 1.25 })),
      !warm ? null : h('div', { class: 'col-md-4' }, hourChart('c', 'Processor temperature', (v) => `${Math.round(v)} °C`, { lo: 20, hi: 100, mark: 90, markText: 'The dashed line is 90 °C, where an alert is sent' })),
      h('div', { class: col }, hourChart('cpu', 'Processor', (v) => `${Math.round(v)}%`, { hi: 100 })));
  }
  return machineCard;
}

let nextDrag = -1; // the row of Up next that is being dragged; the page is not drawn again under it
function drawAir() {
  if (nextDrag >= 0) return;
  const st = S.status;
  const cur = st.current;
  const s = S.settings;

  let now;
  if (cur) {
    const pct = cur.duration ? Math.min(100, (cur.position / cur.duration) * 100) : 0;
    now = card('Now playing', FROM[cur.from], cardBody(
      h('div', { class: 'now-title' }, cur.title),
      h('div', { class: 'text-secondary mb-3' }, cur.date ? `Original stream date: ${niceDate(cur.date)}` : 'No stream date is known for this video'),
      h('div', { class: 'd-flex justify-content-between mb-1 num' }, h('span', {}, `${length(cur.position)} of ${length(cur.duration)}`), h('span', { class: 'mono text-secondary' }, `${Math.round(pct)}%`)),
      bar(pct),
      h('hr'),
      h('div', { class: 'row g-3' },
        h('div', { class: 'col-md-8' }, h('div', { class: 'field-name' }, 'Twitch title'), h('div', {}, st.streamTitle)),
        h('div', { class: 'col-md-4' }, h('div', { class: 'field-name' }, 'Category'), h('div', {}, s.category))),
      st.note ? h('div', { class: 'text-warning small mt-3' }, st.note) : null,
      h('hr'),
      h('div', { class: 'd-flex flex-wrap justify-content-end gap-2' },
        btn('Previous video', async () => { const r = await api('/api/previous', {}).catch(() => ({})); toast(r.title ? `Going back to: ${r.title}` : 'There is no earlier video to go back to.', !r.title); }, 'btn-plain', 'skip-start-fill'),
        btn('Start over', () => act('/api/start-over', {}, 'Starting this video over.'), 'btn-plain', 'arrow-counterclockwise'),
        btn('Pause', () => act('/api/pause', {}, 'Paused.'), 'btn-plain', 'pause-fill'),
        btn('Skip to the next video', () => act('/api/skip', {}, 'Skipped.'), 'btn-primary', 'skip-end-fill')),
    ));
  } else if (st.paused) {
    now = card('Now playing', 'Paused', cardBody(
      h('div', { class: 'mb-3' }, st.note || 'Paused.'),
      h('div', { class: 'd-flex justify-content-end' }, btn('Carry on', () => act('/api/play', {}, 'Carrying on.'), 'btn-primary', 'play-fill'))));
  } else {
    now = card('Now playing', null, empty(st.note || (s.streaming ? 'Getting ready.' : 'The stream is off. Press Go live to start it.')));
  }

  const tw = S.twitch;
  const t = st.twitch;
  const cachePct = S.cache.maxBytes ? Math.min(100, (S.cache.bytes / S.cache.maxBytes) * 100) : 0;
  const eb = enhancedNow();
  const cast = card('Broadcast', h('span', { class: 'mono' }, eb && eb.on ? `${eb.tracks.length} qualities · ${eb.videoK} kbps` : `${s.height}p${s.fps} · ${s.videoBitrateK} kbps`), cardBody(
    h('div', { class: 'icon-row mb-3' }, icon('clock'), st.liveSince
      ? h('div', {}, h('div', {}, `On air for ${span(st.ageMs)}`), h('div', { class: 'text-secondary' }, st.restartPlan ? `Restarts itself between ${time(st.restartPlan.from)} and ${time(st.restartPlan.by)}, after a video when one ends in that time` : `Restarts itself by ${day(st.restartBy)}`))
      : h('div', {}, 'Not on air')),
    h('div', { class: 'icon-row' }, icon(tw.connected ? 'eye' : 'exclamation-triangle'), tw.connected
      ? h('div', {}, t ? (t.live ? `Twitch shows ${tw.login} live in ${t.category || 'no category'}, ${t.viewers} watching` : `Twitch shows ${tw.login} offline`) : `Twitch is asked about ${tw.login}`)
      : h('div', { class: 'text-warning' }, 'Twitch is not connected. Connect it in Settings.')),
    tw.connected && !tw.canTitle ? h('div', { class: 'icon-row mt-3' }, icon('exclamation-triangle'), h('div', { class: 'text-warning' }, twTitleNote(tw))) : null,
    !autoEncoder() || (eb && eb.on) || ['off', 'needs-key'].includes(st.state) ? null : h('div', { class: 'icon-row mt-3' }, icon('cpu'), h('div', {}, `Encoder: ${autoEncoder().label}, chosen automatically`)),
    !eb ? null : h('div', { class: 'icon-row mt-3' }, icon(eb.on ? 'layers' : 'exclamation-triangle'), eb.on
      ? h('div', {}, h('div', {}, `Enhanced Broadcasting: ${eb.tracks.map((x) => x.name).join(', ')}`), eb.note ? h('div', { class: 'text-secondary' }, `Twitch said: ${eb.note}`) : null)
      : h('div', { class: 'text-warning' }, `Enhanced Broadcasting is not in use: ${eb.why}. The stream goes out in one quality.`)),
    ['off', 'needs-key'].includes(st.state) ? null : h('div', { class: 'icon-row mt-3' }, icon('play-btn'), h('div', { class: 'min-w-0' },
      h('div', {}, isPreview() ? 'Preview only' : 'Watch it on this network'),
      h('div', { class: 'text-secondary' }, 'In VLC: Media, Open Network Stream, and paste this address.'),
      h('div', { class: 'd-flex align-items-center gap-2 mt-1' }, h('code', { class: 'addr text-truncate' }, previewUrl()), small('Copy', () => copyText(previewUrl()))))),
    !hasWeb() ? null : h('div', {}, h('hr'),
      h('div', { class: 'd-flex justify-content-between mb-1' }, h('span', { class: 'text-secondary' }, 'Downloads on disk'), h('span', { class: 'mono' }, `${gb(S.cache.bytes)} of ${gb(S.cache.maxBytes)}`)),
      bar(cachePct, 'bg-success', true),
      h('div', { class: 'mt-2' }, downloadLine()),
      h('div', { class: 'd-flex flex-wrap gap-2 mt-2' },
        S.downloads.paused
          ? small('Resume downloads', () => act('/api/downloads', { paused: false }, 'Downloads carry on.'), 'btn-primary')
          : small('Pause downloads', () => act('/api/downloads', { paused: true }, 'Downloads are paused.')),
        twoPress('Delete downloads', 'Press again to delete', async () => {
          const r = await act('/api/downloads/clear', {});
          if (r) toast(r.files ? `Deleted ${r.files} ${r.files === 1 ? 'video' : 'videos'}, ${gb(r.bytes)}.` : 'Nothing to delete.');
        })),
      h('div', { class: 'small text-secondary mt-2' }, S.downloads.paused
        ? 'Videos that are on disk still play. One that is not on disk waits until downloads carry on.'
        : 'Delete downloads removes every downloaded video but the one on air. The next ones are fetched again unless downloads are paused.')),
    st.liveSince ? h('div', { class: 'adv' }, h('hr'), h('div', { class: 'd-grid' }, twoPress('Restart the broadcast', 'Press again to restart', () => act('/api/restart', {}, 'Restarting.'), 'btn-plain', ''))) : null,
  ));

  const queued = new Set(S.queue.map((q) => q.id));
  // A row is dragged, or stepped with its arrows, to another place. A show's episodes and the
  // video that carries on keep theirs.
  const movable = (item) => item.from === 'queue' || item.from === 'rotation';
  const shown = S.upcoming.map((x) => x.id); // the list as it is drawn, which is what a row's number counts in
  const moveNext = async (from, to) => {
    if (to < 0 || to >= shown.length || from === to) return;
    try { await api('/api/upnext/move', { ids: shown, from, to }); } catch (e) { toast(e.message, true); }
    await refresh();
  };
  const nextRow = (item, i) => {
    const can = movable(item);
    const row = h('tr', { class: 'next-row', draggable: can ? 'true' : null },
      h('td', { class: 'grip-cell' }, can ? h('span', { class: 'grip', 'aria-hidden': 'true', title: 'Drag to another place' }, icon('grip-vertical')) : null),
      h('td', {}, item.title),
      h('td', { class: 'text-secondary text-nowrap' }, niceDate(item.date)),
      h('td', { class: 'mono text-secondary' }, length(item.duration)),
      h('td', { class: 'mono text-secondary' }, clock(item.startsAt)),
      h('td', {}, h('span', { class: 'tag' }, FROM[item.from])),
      h('td', {}, readiness(item)),
      h('td', { class: 'acts' },
        can ? h('span', { class: 'btn-group btn-group-sm me-1' },
          h('button', { type: 'button', class: 'btn btn-plain', disabled: i === 0, 'aria-label': `Move ${item.title} up`, onclick: () => moveNext(i, i - 1) }, icon('chevron-up')),
          h('button', { type: 'button', class: 'btn btn-plain', disabled: i === shown.length - 1, 'aria-label': `Move ${item.title} down`, onclick: () => moveNext(i, i + 1) }, icon('chevron-down'))) : null,
        queued.has(item.id) ? small('Remove', () => act('/api/queue/remove', { videoId: item.id })) : null));
    const clear = () => { for (const el of row.parentNode ? row.parentNode.children : []) el.classList.remove('over'); };
    if (can) {
      row.addEventListener('dragstart', (e) => { nextDrag = i; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.id); });
      row.addEventListener('dragend', () => { nextDrag = -1; row.classList.remove('dragging'); clear(); drawAir(); });
    }
    row.addEventListener('dragover', (e) => { if (nextDrag < 0) return; e.preventDefault(); clear(); if (nextDrag !== i) row.classList.add('over'); });
    row.addEventListener('drop', (e) => { e.preventDefault(); const was = nextDrag; nextDrag = -1; if (was >= 0) moveNext(was, i); });
    return row;
  };
  const next = card('Up next', S.upcoming.length ? `Next ${S.upcoming.length}` : null, S.upcoming.length
    ? table(['', 'Title', 'Original date', 'Length', 'Approx. start', 'Source', 'State', ''], S.upcoming.map(nextRow))
    : empty(S.counts.videos ? 'Nothing can play. Check on the Sources tab that at least one source is in the rotation.' : 'Nothing yet. Add your videos on the Sources tab.'));

  const recent = S.history.slice(0, 7);
  const past = card('Played', recent.length ? `Last ${recent.length}` : null, recent.length
    ? h('ul', { class: 'list-group list-group-flush' }, recent.map((x) => h('li', { class: 'list-group-item d-flex justify-content-between gap-3' },
      h('span', { class: 'clip', title: x.title }, x.title, x.how === 'skip' ? h('span', { class: 'text-secondary' }, ' (skipped)') : x.how === 'cut' ? h('span', { class: 'text-secondary' }, ' (cut short)') : null),
      h('span', { class: 'mono text-secondary text-nowrap' }, time(x.at)))))
    : empty('Nothing has played yet.'));

  const open = localStorage.getItem('ao:log') === '1';
  const lines = S.logs.slice().reverse().map((l) => h('div', { class: /could not|failed|went down|did not take|would not|no longer|stopped:/i.test(l.text) ? 'warn' : '' }, h('span', { class: 't' }, `${new Date(l.at).toLocaleTimeString([], { hour12: false })}  `), l.text));
  const log = h('div', { class: 'card' },
    h('div', { class: 'card-header' }, h('h2', {}, 'Log'), small(open ? 'Collapse' : 'Show', () => { localStorage.setItem('ao:log', open ? '0' : '1'); drawAir(); })),
    open ? h('div', { class: 'log' }, lines.length ? lines : 'Nothing logged yet.') : null);

  const wrong = (S.alerts && S.alerts.problems) || [];
  const problems = wrong.length ? h('div', { class: 'mb-3' }, card(wrong.length > 1 ? `${wrong.length} problems` : 'A problem', S.alerts.on ? 'Alerts are on' : 'Alerts are off. Set them up in Settings',
    h('ul', { class: 'list-group list-group-flush' }, wrong.map((p) => h('li', { class: 'list-group-item' },
      h('div', { class: 'text-warning' }, p.title),
      h('div', { class: 'small text-secondary' }, dots(p.text, `for ${length(Math.max(60, (Date.now() - p.since) / 1000))}`, S.alerts.on ? (p.told ? 'told' : 'not told yet, it may pass') : ''))))))) : null;

  // The log is drawn again with everything else: it stays where it was scrolled to, on the
  // same lines when new ones have come in above them.
  const oldLog = $('#air .log');
  const logAt = oldLog && oldLog.scrollTop > 0 ? { top: oldLog.scrollTop, height: oldLog.scrollHeight } : null;
  fill($('#air'),
    setupCard(),
    problems,
    h('div', { class: 'row g-3 mb-3' }, h('div', { class: 'col-lg-8' }, now), h('div', { class: 'col-lg-4' }, cast)),
    machineBox(),
    h('div', { class: 'row g-3 mb-3' }, h('div', { class: 'col-lg-8' }, next), h('div', { class: 'col-lg-4' }, past)),
    log,
  );
  const newLog = logAt && $('#air .log');
  if (newLog) newLog.scrollTop = logAt.top + Math.max(0, newLog.scrollHeight - logAt.height);
}

// ---------- schedule ----------
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const two = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
const hourMinute = (text) => { const [hh, mm] = String(text).split(':').map(Number); return new Date(2000, 0, 1, hh, mm).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); };

// The next time the clock shows HH:MM, on the given weekday if one is named.
function nextAt(hhmm, weekday = null) {
  const [hh, mm] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setHours(hh, mm, 0, 0);
  for (let i = 0; i < 8; i += 1) {
    if (d.getTime() > Date.now() && (weekday == null || d.getDay() === weekday)) return stamp(d);
    d.setDate(d.getDate() + 1);
  }
  return stamp(d);
}

// target: { label, what: { video } | { source } }
function scheduleDialog(target) {
  const playlist = !!target.what.source;
  const soon = new Date(Date.now() + 3600000);
  soon.setMinutes(0, 0, 0);
  const repeat = select([['weekly', 'Every week'], ['daily', 'Every day'], ['none', 'Once']], playlist ? 'weekly' : 'none');
  const at = input({ type: 'datetime-local', value: stamp(soon) });
  const time = input({ type: 'time', value: `${two(soon.getHours())}:00` });
  const checks = DAYS.map((name, i) => {
    const box = h('input', { type: 'checkbox', class: 'btn-check', id: `day${i}`, autocomplete: 'off' });
    return { box, parts: [box, h('label', { class: 'btn btn-sm btn-outline-secondary', for: `day${i}` }, name.slice(0, 3))] };
  });
  const episodes = select([[1, 'The next episode'], [2, 'The next 2 episodes'], [3, 'The next 3 episodes'], [4, 'The next 4 episodes'], [0, 'The whole playlist, first to last']], 1);
  const mode = select([['cut', 'At that minute. What is playing carries on afterwards'], ['after', 'When the video playing then ends']], 'cut');
  const late = h('div', { class: 'form-text' }, `Skipped that time if the video before it runs more than ${S.settings.scheduleGraceMin} minutes over.`);
  const more = againFields();
  const dayRow = h('div', { class: 'col-12' }, h('div', { class: 'form-label' }, 'On'), h('div', { class: 'd-flex flex-wrap gap-1' }, checks.map((c) => c.parts)));
  const timeCol = field('At', time, 'col-sm-5');
  const atCol = field('When', at, 'col-sm-7');
  const show = () => {
    dayRow.hidden = repeat.value !== 'weekly';
    timeCol.hidden = repeat.value === 'none';
    atCol.hidden = repeat.value !== 'none';
    late.hidden = mode.value !== 'after';
  };
  repeat.onchange = show;
  mode.onchange = show;
  show();
  const body = h('div', {}, h('p', {}, target.label), h('div', { class: 'row g-3' },
    field('Repeat', repeat, 'col-sm-5'), timeCol, atCol, dayRow,
    playlist ? field('What plays', episodes, 'col-12') : null,
    h('div', { class: 'col-12' }, S.settings.randomWhole ? [h('div', { class: 'form-label' }, 'How it starts'), h('div', { class: 'form-text mt-0' }, WHOLE_NOTE)] : [field('How it starts', mode, ''), late]),
    field('Shown again, hours later', more.hours, 'col-sm-6'),
    field('Only when no longer than (hours)', more.max, 'col-sm-6'),
    h('div', { class: 'col-12 form-text mt-1' }, 'For viewers in other time zones: the same video once more that many hours after each showing. Leave the first box empty for one showing.'),
    h('div', { class: 'col-12' }, more.fillRow)));
  dialog('Schedule', body, 'Schedule it', async (m) => {
    let times = [];
    if (repeat.value === 'none') times = [at.value];
    else if (repeat.value === 'daily') times = [nextAt(time.value)];
    else times = checks.map((c, i) => (c.box.checked ? nextAt(time.value, i) : null)).filter(Boolean);
    if (!times.length || times.some((t) => !t)) return toast(repeat.value === 'weekly' ? 'Pick at least one day.' : 'Pick a time.', true);
    try {
      for (const t of times) await api('/api/schedule', { ...target.what, at: t, repeat: repeat.value, mode: mode.value, episodes: playlist ? Number(episodes.value) : 0, ...more.body() });
      toast('Scheduled.');
      m.hide();
    } catch (e) {
      toast(e.message, true);
    }
    await refresh();
    if (tab === 'schedule') drawSchedule();
    return null;
  });
}

// The playlists as shows (how many episodes, which is next), loaded for this tab.
let shows = [];
async function loadShows() {
  try { shows = await api('/api/shows'); } catch (e) { toast(e.message, true); }
}
const showLabel = (x) => (x.channel ? `Everything on ${x.name}` : x.name);
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const hoursOf = (sec) => (sec >= 3600 ? `${Math.round(sec / 3600)} h` : `${Math.round(sec / 60)} min`);
const episodesText = (n) => (n === 1 ? '1 episode' : `${n} episodes`);
const timesOf = (id) => S.schedule.filter((e) => e.source === id);
// "Fridays 8:00 PM", "Every day 8:00 PM", "Sat, Jan 3, 8:00 PM"
function shortWhen(e) {
  const t = hourMinute(e.at.slice(11));
  if (e.repeat === 'daily') return `Every day ${t}`;
  if (e.repeat === 'weekly') return `${DAYS[new Date(`${e.at.slice(0, 10)}T12:00`).getDay()]}s ${t}`;
  return e.next ? day(e.next) : 'Due now';
}
const playsText = (e) => (!e.source ? '' : e.episodes === 0 ? 'the whole playlist' : episodesText(e.episodes));
// "again 8 h and 16 h later, when no longer than 4 h": the repeat showings of a time on the schedule.
const againText = (e) => {
  const hours = (e.again || []).map((n) => `${n} h`);
  if (!hours.length) return '';
  const list = hours.length > 1 ? `${hours.slice(0, -1).join(', ')} and ${hours[hours.length - 1]}` : hours[0];
  return `again ${list} later${e.againMaxMin ? `, when no longer than ${length(e.againMaxMin * 60)}` : ''}`;
};
const WHOLE_NOTE = 'It starts at its time, or as soon as the video playing then has ended. After a long random stream it can be hours late, and the week shows the time it will really start.';
const FILL_NOTE = 'A fill-in plays only when it ends before the next showing starts. When it does not fit, random streams play and its episode waits for next time.';
let fillBoxes = 0;
// The boxes for repeat showings and the fill-in switch, and what they add to a new time on the schedule.
function againFields() {
  const hours = input({ placeholder: '8, 16', 'aria-label': 'Hours later it is shown again', inputmode: 'decimal' });
  const max = input({ type: 'number', min: 0, max: 24, step: 0.5, value: 4, 'aria-label': 'Only when it runs no longer than (hours)' });
  const id = `fill${fillBoxes += 1}`;
  const fill = h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id });
  const fillRow = h('div', {},
    h('div', { class: 'form-check form-switch mb-1' }, fill, h('label', { class: 'form-check-label', for: id }, 'Fill-in: only when there is room for it')),
    h('div', { class: 'small text-secondary' }, FILL_NOTE));
  return { hours, max, fillRow, body: () => ({ ...(hours.value.trim() ? { again: hours.value, againMaxMin: Math.round((Number(max.value) || 0) * 60) } : {}), ...(fill.checked ? { fill: true } : {}) }) };
}

// The panel at the side: a show's times, a form for a new one, and where it picks up.
// With no show it starts with a choice of one (the "Add a show" link of a day).
const panelOpen = () => $('#panel').classList.contains('show');
function schedulePanel(show, weekday = null) {
  const panel = bootstrap.Offcanvas.getOrCreateInstance($('#panel'));
  const again = async (keep) => {
    await refresh();
    await loadShows();
    drawSchedule();
    if (keep) schedulePanel(shows.find((x) => x.id === keep) || null, weekday);
  };
  $('#panel-title').textContent = show ? showLabel(show) : weekday == null ? 'Add a show' : `Add a show on ${DAYS[weekday]}`;
  if (!show) {
    const ready = shows.filter((x) => x.count > 0);
    const pick = select([['', 'Choose a show'], ...ready.filter((x) => x.kind === 'series').map((x) => [x.id, showLabel(x)]), ...ready.filter((x) => x.kind === 'archive').map((x) => [x.id, x.name])], '', { 'aria-label': 'Show' });
    pick.onchange = () => { const x = shows.find((k) => k.id === pick.value); if (x) schedulePanel(x, weekday); };
    $('#panel-body').replaceChildren(h('p', { class: 'text-secondary' }, 'Pick what goes in this slot. Its days and time come next.'), pick);
    panel.show();
    return;
  }

  // Its times so far.
  const times = timesOf(show.id);
  const current = times.length ? h('div', { class: 'panel-part' },
    h('div', { class: 'field-name mb-2' }, 'On the schedule'),
    h('ul', { class: 'list-group' }, times.map((e) => h('li', { class: 'list-group-item d-flex justify-content-between align-items-center gap-2' },
      h('div', {}, h('div', {}, shortWhen(e)), h('div', { class: 'small text-secondary' }, dots(playsText(e), e.fill ? 'fill-in' : '', S.settings.randomWhole ? '' : e.mode === 'cut' ? 'starts on time' : 'after the current video', againText(e)))),
      small('Remove', async () => { await api('/api/schedule/remove', { id: e.id }).catch((err) => toast(err.message, true)); again(show.id); }))))) : null;

  // A new time.
  const soon = new Date(Date.now() + 3600000);
  soon.setMinutes(0, 0, 0);
  const choice = (name, options, value) => {
    const boxes = options.map(([v, text, note]) => {
      const box = h('input', { type: 'radio', class: 'btn-check', name, id: `${name}-${v}`, value: v, checked: v === value, autocomplete: 'off' });
      return { v, box, parts: [box, h('label', { class: note ? 'choice' : 'btn btn-sm btn-plain', for: `${name}-${v}` }, note ? [h('div', { class: 'choice-name' }, text), h('div', { class: 'small text-secondary' }, note)] : text)] };
    });
    return { boxes, get value() { return (boxes.find((b) => b.box.checked) || boxes[0]).v; } };
  };
  const repeat = choice('rep', [['weekly', 'Every week'], ['daily', 'Every day'], ['none', 'Once']], 'weekly');
  const dayBoxes = [1, 2, 3, 4, 5, 6, 0].map((i) => {
    const box = h('input', { type: 'checkbox', class: 'btn-check', id: `pd${i}`, autocomplete: 'off', checked: weekday === i });
    return { i, box, parts: [box, h('label', { class: 'btn btn-sm btn-plain day-chip', for: `pd${i}` }, DAYS[i].slice(0, 3))] };
  });
  const time = input({ type: 'time', value: '20:00', 'aria-label': 'Time' });
  const at = input({ type: 'datetime-local', value: stamp(soon), 'aria-label': 'Date and time' });
  const count = input({ type: 'number', min: 1, max: 20, value: 1, class: 'form-control text-center', 'aria-label': 'Episodes each time' });
  const step = (by) => { count.value = Math.min(20, Math.max(1, (Number(count.value) || 1) + by)); say(); };
  const whole = h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id: 'whole' });
  const mode = choice('mode', [
    ['cut', 'Exactly on time', 'Cuts in. What was playing carries on afterwards.'],
    ['after', 'After the current video', `Waits for the video playing then to end. Skipped if that runs more than ${S.settings.scheduleGraceMin} minutes over.`],
  ], 'cut');
  const summary = h('div', { class: 'summary' });
  const more = againFields();
  const dayRow = h('div', { class: 'd-flex flex-wrap gap-1 mb-3' }, dayBoxes.map((d) => d.parts));
  const picked = () => dayBoxes.filter((d) => d.box.checked);
  function say() {
    const r = repeat.value;
    dayRow.hidden = r !== 'weekly';
    time.hidden = r === 'none';
    at.hidden = r !== 'none';
    count.disabled = whole.checked;
    const n = Math.min(20, Math.max(1, Number(count.value) || 1));
    const what = whole.checked ? 'the whole playlist' : episodesText(n);
    const names = picked().map((d) => `${DAYS[d.i]}s`);
    const days = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
    const when = r === 'none' ? (at.value ? day(new Date(at.value).getTime()) : '') : r === 'daily' ? `Every day at ${hourMinute(time.value || '20:00')}` : days ? `${days} at ${hourMinute(time.value || '20:00')}` : '';
    summary.replaceChildren(when
      ? h('div', {}, `${when}, ${what}${whole.checked ? '' : ' each time'}.`, show.next ? h('div', { class: 'small text-secondary' }, `First up: ${show.next.title}`) : null)
      : h('div', { class: 'text-secondary' }, 'Pick at least one day.'));
  }
  for (const el of [time, at, count, whole, ...dayBoxes.map((d) => d.box), ...repeat.boxes.map((b) => b.box), ...mode.boxes.map((b) => b.box)]) el.addEventListener('input', say);
  say();
  const save = btn('Add to the schedule', async () => {
    const r = repeat.value;
    const list = r === 'none' ? [at.value] : r === 'daily' ? [nextAt(time.value || '20:00')] : picked().map((d) => nextAt(time.value || '20:00', d.i));
    if (!list.length || list.some((t) => !t)) return toast(r === 'weekly' ? 'Pick at least one day.' : 'Pick a time.', true);
    try {
      for (const t of list) await api('/api/schedule', { source: show.id, at: t, repeat: r, mode: mode.value, episodes: whole.checked ? 0 : Math.min(20, Math.max(1, Number(count.value) || 1)), ...more.body() });
      toast('Scheduled.');
    } catch (e) { toast(e.message, true); }
    return again(show.id);
  }, 'btn-primary w-100', 'calendar-plus');
  const form = h('div', { class: 'panel-part' },
    h('div', { class: 'field-name mb-2' }, times.length ? 'Add another time' : 'When it is on'),
    h('div', { class: 'd-flex flex-wrap gap-1 mb-3' }, repeat.boxes.map((b) => b.parts)),
    dayRow,
    h('div', { class: 'mb-3' }, time, at),
    h('div', { class: 'field-name mb-2' }, 'Episodes each time'),
    h('div', { class: 'd-flex align-items-center gap-3 mb-3' },
      h('div', { class: 'input-group stepper' }, btn('', () => step(-1), 'btn-plain', 'dash'), count, btn('', () => step(1), 'btn-plain', 'plus')),
      h('div', { class: 'form-check form-switch mb-0' }, whole, h('label', { class: 'form-check-label', for: 'whole' }, 'The whole playlist'))),
    h('div', { class: 'adv' },
      h('div', { class: 'field-name mb-2' }, 'How it starts'),
      S.settings.randomWhole ? h('div', { class: 'small text-secondary mb-3' }, WHOLE_NOTE) : h('div', { class: 'd-grid gap-2 mb-3' }, mode.boxes.map((b) => b.parts)),
      h('div', { class: 'field-name mb-2' }, 'Shown again for other time zones'),
      h('div', { class: 'row g-2 mb-1' },
        h('div', { class: 'col-6' }, h('label', { class: 'small text-secondary' }, 'Hours later'), more.hours),
        h('div', { class: 'col-6' }, h('label', { class: 'small text-secondary' }, 'Only when no longer than (hours)'), more.max)),
      h('div', { class: 'small text-secondary mb-3' }, 'The same episodes once more, that many hours after each showing. Leave the first box empty for one showing.'),
      h('div', { class: 'mb-3' }, more.fillRow)),
    summary, save);

  // Where it picks up, and the order of its episodes.
  const pickUp = h('div', { class: 'panel-part' }, h('div', { class: 'field-name mb-2' }, 'Next episode'), h('div', { class: 'text-secondary small' }, 'Loading the episodes'));
  const orderPart = h('div', { class: 'panel-part', hidden: true });
  api('/api/episodes', { source: show.id }).then(({ episodes, byHand }) => {
    if (!episodes.length) return;
    const pick = select(episodes.map((v, i) => [v.id, `${i + 1}. ${v.title}${v.playable ? (v.duration ? ` (${length(v.duration)})` : '') : ' (will not play)'}`]), show.next ? show.next.id : episodes[0].id, { 'aria-label': 'Next episode' });
    pick.onchange = async () => { await api('/api/marks', { source: show.id, videoId: pick.value }).then(() => toast('Saved.'), (e) => toast(e.message, true)); again(show.id); };
    pickUp.replaceChildren(h('div', { class: 'field-name mb-2' }, 'Next episode'), pick,
      h('div', { class: 'form-text' }, 'Its next showing starts here and goes on down the list, then back to the first.'));

    // The episodes one under the other, to drag or step into another order. A whole channel is too long for that.
    if (show.channel || episodes.length > 80) return;
    let ids = episodes.map((v) => v.id);
    const title = new Map(episodes.map((v) => [v.id, v.title]));
    const long = new Map(episodes.map((v) => [v.id, length(v.duration)]));
    const list = h('ol', { class: 'episode-list' });
    const saveOrder = async (order) => {
      try { await api('/api/sources/order', { id: show.id, order }); } catch (e) { toast(e.message, true); }
      localStorage.setItem('ao:order:open', show.id);
      again(show.id);
    };
    const move = (from, to) => {
      if (to < 0 || to >= ids.length || from === to) return;
      const next = [...ids];
      next.splice(to, 0, next.splice(from, 1)[0]);
      ids = next;
      saveOrder(ids);
    };
    let dragged = -1;
    list.replaceChildren(...ids.map((id, i) => {
      const row = h('li', { class: 'episode-row', draggable: 'true' },
        h('span', { class: 'grip', 'aria-hidden': 'true' }, icon('grip-vertical')),
        h('span', { class: 'mono episode-no' }, String(i + 1)),
        h('span', { class: 'episode-title', title: title.get(id) }, title.get(id)),
        h('span', { class: 'mono episode-long' }, long.get(id)),
        h('span', { class: 'btn-group btn-group-sm' },
          h('button', { type: 'button', class: 'btn btn-plain', disabled: i === 0, 'aria-label': `Move ${title.get(id)} up`, onclick: () => move(i, i - 1) }, icon('chevron-up')),
          h('button', { type: 'button', class: 'btn btn-plain', disabled: i === ids.length - 1, 'aria-label': `Move ${title.get(id)} down`, onclick: () => move(i, i + 1) }, icon('chevron-down'))));
      row.addEventListener('dragstart', (e) => { dragged = i; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', id); });
      row.addEventListener('dragend', () => { dragged = -1; row.classList.remove('dragging'); for (const el of list.children) el.classList.remove('over'); });
      row.addEventListener('dragover', (e) => { if (dragged < 0) return; e.preventDefault(); for (const el of list.children) el.classList.toggle('over', el === row && dragged !== i); });
      row.addEventListener('drop', (e) => { e.preventDefault(); const was = dragged; dragged = -1; move(was, i); });
      return row;
    }));
    const open = localStorage.getItem('ao:order:open') === show.id;
    localStorage.removeItem('ao:order:open');
    const fold = h('details', { open }, h('summary', { class: 'field-name' }, byHand ? 'Episode order, set by hand' : 'Episode order'),
      h('div', { class: 'form-text mb-2' }, 'Drag an episode, or use its arrows. Episodes the playlist gains later go to the end.'),
      list,
      byHand ? h('button', { type: 'button', class: 'btn btn-link btn-sm p-0 mt-2', onclick: () => saveOrder([]) }, 'Go back to the order read from the titles') : null);
    orderPart.replaceChildren(fold);
    orderPart.hidden = false;
    // Asked for by name (the show's menu, or an episode was just moved): it is brought into view.
    if (open) fold.scrollIntoView({ block: 'nearest' });
  }).catch(() => {});

  const head = h('div', { class: 'd-flex gap-3 align-items-center mb-3' },
    cover(show, 'cover-small'),
    h('div', { class: 'min-w-0' }, h('div', { class: 'small text-secondary' }, dots(episodesText(show.count), hoursOf(show.seconds))),
      show.count ? h('div', { class: 'small text-secondary' }, `Next is episode ${show.at + 1}`) : null));
  $('#panel-body').replaceChildren(...[head, current, form, pickUp, orderPart].filter(Boolean));
  panel.show();
}

// A show's picture: the next episode's, or a plain tile when there is none.
function cover(show, cls = '') {
  const box = h('div', { class: `cover ${cls}` }, icon(show.kind === 'archive' ? 'calendar3' : 'collection-play'));
  if (show.next && show.next.thumb) {
    const img = h('img', { src: show.next.thumb, alt: '', loading: 'lazy' });
    img.onerror = () => img.remove();
    box.append(img);
  }
  return box;
}

// The time a showing was set for, with its day when that is not the day it now starts on.
const setFor = (at, starts) => (new Date(at).toDateString() === new Date(starts).toDateString() ? time(at) : `${DAYS[new Date(at).getDay()].slice(0, 3)} ${time(at)}`);
let scheduleFind = '';    // what is typed in the finder, kept across redraws
let scheduleFilter = 'all';
function drawSchedule() {
  // The week ahead, a column a day, the way a programme guide reads.
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const days = Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  // What is left of a stretch of time once the showings are taken out: the rotation fills it.
  const begins = (g) => g.startsAt || g.at; // later than its time when the showing before it runs over
  const taken = S.guide.filter((g) => g.seconds).map((g) => [begins(g), begins(g) + g.seconds * 1000]).sort((a, b) => a[0] - b[0]);
  const freeIn = (from, to) => {
    const out = [];
    let t = from;
    for (const [a, b] of taken) {
      if (b <= t || a >= to) continue;
      if (a > t) out.push([t, a]);
      t = Math.max(t, b);
    }
    if (t < to) out.push([t, to]);
    return out.filter(([a, b]) => b - a >= 5 * 60000);
  };
  const week = h('div', { class: 'week' }, days.map((d, i) => {
    const shown = S.guide.filter((g) => { const t = new Date(begins(g)); return t.getFullYear() === d.getFullYear() && t.getMonth() === d.getMonth() && t.getDate() === d.getDate(); });
    const midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const dayFrom = i === 0 ? Date.now() : d.getTime();
    const free = freeIn(dayFrom, midnight).map(([from, to]) => ({ free: true, at: from, to }));
    const on = [...shown, ...free].sort((a, b) => (a.free ? a.at : begins(a)) - (b.free ? b.at : begins(b)));
    return h('div', { class: `week-day${i === 0 ? ' today' : ''}` },
      h('div', { class: 'week-head' }, h('span', {}, i === 0 ? 'Today' : DAYS[d.getDay()].slice(0, 3)), h('span', { class: 'mono text-secondary' }, d.toLocaleDateString([], { month: 'short', day: 'numeric' }))),
      on.map((g) => {
        if (g.free) {
          return h('div', { class: 'week-free' },
            h('div', { class: 'mono' }, `${g.at !== dayFrom ? time(g.at) : i === 0 ? 'Now' : '12:00 AM'} to ${g.to === midnight ? 'midnight' : time(g.to)}`),
            h('div', { class: 'small' }, dots('Random streams', length((g.to - g.at) / 1000))));
        }
        if (g.other) {
          // Not a showing: a random stream, or a video queued by hand. It plays to its end.
          return h('div', { class: 'week-free' },
            h('div', { class: 'mono' }, `${time(begins(g))} to ${time(begins(g) + g.seconds * 1000)}`),
            h('div', { class: 'week-pick', title: (g.videos[0] || {}).title || '' }, (g.videos[0] || {}).title || 'A removed video'),
            h('div', { class: 'small' }, dots(g.other === 'random' ? 'Random stream' : g.other === 'held' ? 'Carries on' : 'Queued', length(g.seconds))));
        }
        const show = g.source && shows.find((x) => x.id === g.source);
        return h(show ? 'button' : 'div', { class: 'week-show', type: show ? 'button' : null, onclick: show ? () => schedulePanel(show) : null },
          h('div', { class: 'mono text-secondary' }, g.seconds ? `${time(begins(g))} to ${time(begins(g) + g.seconds * 1000)}` : time(g.at)),
          h('div', { class: 'week-name' }, g.name || (g.videos[0] || {}).title || 'A removed video'),
          g.noRoom ? h('div', { class: 'small text-secondary' }, 'Fill-in, no room this time. Random streams play')
            : g.skipped ? h('div', { class: 'small text-warning' }, 'Left out this time: the showing before it runs too long')
            : begins(g) - g.at > 60000 ? h('div', { class: 'small text-secondary' }, S.settings.randomWhole ? `Set for ${setFor(g.at, begins(g))}, moved back` : `Set for ${time(g.at)}, waits for the showing before it`) : null,
          g.skipped ? null : g.name
            ? h('div', { class: 'small text-secondary', title: g.videos.map((v) => v.title).join('\n') }, g.videos.length ? dots(g.again ? 'Shown again' : '', g.whole ? `Whole playlist, ${g.count} videos` : episodesText(g.count), length(g.seconds)) : 'Nothing in it can play')
            : (g.seconds ? h('div', { class: 'small text-secondary' }, dots(g.again ? 'Shown again' : '', length(g.seconds))) : null));
      }),
      h('div', { class: 'week-foot' },
        h('button', { type: 'button', class: 'btn btn-link btn-sm p-0 ms-auto', onclick: () => schedulePanel(null, d.getDay()) }, 'Add a show')));
  }));
  const guideCard = card('This week', S.settings.randomWhole
    ? 'As it will really run. A random stream plays to its end, and the showings behind it move back'
    : 'A showing starts at its time. Random streams from the rotation fill the rest', week);

  // Single videos given a time from the Library tab.
  const singles = S.schedule.filter((e) => !e.source);
  const singlesCard = singles.length ? card('Single videos with a time', `${singles.length}`, h('ul', { class: 'list-group list-group-flush' }, singles.map((e) => h('li', { class: 'list-group-item d-flex justify-content-between align-items-center gap-3' },
    h('div', { class: 'clip' }, h('div', { class: 'clip' }, e.what), h('div', { class: 'small text-secondary' }, dots(shortWhen(e), e.fill ? 'fill-in' : '', S.settings.randomWhole ? '' : e.mode === 'cut' ? 'starts on time' : 'after the current video'))),
    small('Remove', async () => { await act('/api/schedule/remove', { id: e.id }); drawSchedule(); }))))) : null;

  // The shows.
  const q = scheduleFind.trim().toLowerCase();
  const named = shows.filter((x) => !q || showLabel(x).toLowerCase().includes(q));
  const scheduled = (x) => timesOf(x.id).length > 0;
  const series = named.filter((x) => x.kind === 'series').sort((a, b) => Number(a.channel) - Number(b.channel));
  const archives = named.filter((x) => x.kind === 'archive');
  const asCards = scheduleFilter === 'scheduled' ? named.filter(scheduled) : scheduleFilter === 'archive' ? [] : series;
  const asChips = scheduleFilter === 'all' || scheduleFilter === 'archive' ? archives : [];

  const showCard = (x) => {
    const times = timesOf(x.id);
    const menu = h('div', { class: 'dropdown' },
      h('button', { type: 'button', class: 'btn btn-sm btn-plain', 'data-bs-toggle': 'dropdown', 'aria-expanded': 'false', 'aria-label': `More for ${showLabel(x)}` }, icon('three-dots')),
      h('ul', { class: 'dropdown-menu dropdown-menu-end' },
        h('li', {}, h('button', { type: 'button', class: 'dropdown-item', disabled: !x.first || (x.next && x.next.id === x.first), onclick: async () => { await api('/api/marks', { source: x.id, videoId: x.first }).then(() => toast('Back to the first episode.'), (e) => toast(e.message, true)); await loadShows(); drawSchedule(); } }, 'Start again from the first episode')),
        x.channel || x.count < 2 || x.count > 80 ? null : h('li', {}, h('button', { type: 'button', class: 'dropdown-item', onclick: () => { localStorage.setItem('ao:order:open', x.id); schedulePanel(x); } }, 'Change the episode order')),
        h('li', {}, h('button', { type: 'button', class: 'dropdown-item', onclick: async () => { await act('/api/sources/update', { id: x.id, rotation: !x.rotation }); await loadShows(); drawSchedule(); } }, x.rotation ? 'Take it out of the rotation' : 'Also play it in the rotation'))));
    return h('div', { class: 'col' }, h('div', { class: 'card show-card h-100' },
      h('button', { type: 'button', class: 'cover-button', onclick: () => schedulePanel(x), 'aria-label': `Schedule ${showLabel(x)}` }, cover(x)),
      h('div', { class: 'card-body' },
        h('div', { class: 'show-name clip', title: showLabel(x) }, showLabel(x)),
        h('div', { class: 'small text-secondary mb-2' }, x.reading ? 'Being read' : dots(episodesText(x.count), hoursOf(x.seconds), x.rotation ? 'in the rotation' : '')),
        x.count ? bar(((x.at + 1) / x.count) * 100, '', true) : null,
        x.next ? h('div', { class: 'show-next' }, h('span', { class: 'text-secondary' }, `Next, ${x.at + 1} of ${x.count}: `), h('span', { title: x.next.title }, x.next.title), x.next.duration ? h('span', { class: 'text-secondary' }, ` · ${length(x.next.duration)}`) : null) : h('div', { class: 'show-next text-secondary' }, x.reading ? '' : 'Nothing in it can play'),
        times.length ? h('div', { class: 'd-flex flex-wrap gap-1 mt-2' }, times.slice(0, 2).map((e) => h('span', { class: 'tag tag-good' }, shortWhen(e))), times.length > 2 ? h('span', { class: 'tag' }, `+${times.length - 2}`) : null) : null),
      h('div', { class: 'card-footer d-flex justify-content-between gap-2' },
        h('button', { type: 'button', class: `btn btn-sm ${times.length ? 'btn-plain' : 'btn-primary'}`, disabled: !x.count, onclick: () => schedulePanel(x) }, icon('calendar-plus'), ' ', times.length ? 'Change its times' : 'Schedule'),
        menu)));
  };

  const years = [...new Set(asChips.map((x) => x.year))].sort((a, b) => b - a);
  const archiveBlock = asChips.length ? h('div', { class: 'mt-4' },
    h('h3', { class: 'section-name' }, 'Monthly archives'),
    h('p', { class: 'text-secondary small mb-3' }, 'Every stream of a month, in the order they happened. Pick a month to give it a slot.'),
    years.map((y) => h('div', { class: 'year-row' },
      h('div', { class: 'mono year' }, String(y)),
      h('div', { class: 'd-flex flex-wrap gap-2' }, asChips.filter((x) => x.year === y).sort((a, b) => a.month - b.month).map((x) => h('button', {
        type: 'button', class: `btn btn-sm btn-plain month-chip${scheduled(x) ? ' on' : ''}`, title: `${x.name}: ${episodesText(x.count)}, ${hoursOf(x.seconds)}`, onclick: () => schedulePanel(x),
      }, scheduled(x) ? [icon('clock'), ' '] : null, MONTH_NAMES[x.month - 1].slice(0, 3), ' ', h('span', { class: 'text-secondary' }, String(x.count)))))))) : null;

  const find = input({ type: 'search', placeholder: 'Find a show', value: scheduleFind, 'aria-label': 'Find a show' });
  find.oninput = () => {
    scheduleFind = find.value;
    drawSchedule();
    const again = $('#schedule input[type=search]');
    again.focus();
    again.setSelectionRange(again.value.length, again.value.length);
  };
  const counts = { all: shows.length, series: shows.filter((x) => x.kind === 'series').length, archive: shows.filter((x) => x.kind === 'archive').length, scheduled: shows.filter(scheduled).length };
  const chips = [['all', 'All'], ['series', 'Series'], ['archive', 'Monthly archives'], ['scheduled', 'On the schedule']].map(([id, text]) => h('button', {
    type: 'button', class: `btn btn-sm chip${scheduleFilter === id ? ' active' : ''}`, 'aria-pressed': scheduleFilter === id ? 'true' : 'false',
    onclick: () => { scheduleFilter = id; drawSchedule(); },
  }, text, ' ', h('span', { class: 'chip-count' }, String(counts[id]))));
  const nothing = !asCards.length && !asChips.length;
  const showsBlock = h('div', { class: 'mt-4' },
    h('div', { class: 'd-flex flex-wrap align-items-center gap-3 mb-3' },
      h('h2', { class: 'section-title me-auto' }, 'Shows'),
      h('div', { class: 'd-flex flex-wrap gap-2' }, chips),
      h('div', { class: 'finder' }, find)),
    !shows.length ? h('div', { class: 'card' }, empty('Add the YouTube channel on the Sources tab. Its playlists are added too, and each one can be given its own days and times here.'))
      : nothing ? h('div', { class: 'card' }, empty(scheduleFilter === 'scheduled' && !q ? 'Nothing is on the schedule yet. Pick a show and press Schedule.' : 'No show by that name.'))
        : [asCards.length ? h('div', { class: 'row row-cols-1 row-cols-sm-2 row-cols-lg-3 row-cols-xl-4 g-3' }, asCards.map(showCard)) : null, archiveBlock]);

  const queue = card('Queue', S.queue.length ? `${S.queue.length}` : null,
    S.held ? h('div', { class: 'card-body border-bottom d-flex justify-content-between align-items-center gap-3' },
      h('div', { class: 'clip' }, h('div', { class: 'small text-secondary' }, `Carries on from ${length(S.held.position)} once the scheduled video is over`), h('div', { class: 'clip' }, S.held.title)),
      small('Drop', async () => { await act('/api/held/clear', {}); drawSchedule(); })) : null,
    S.queue.length
      ? h('ul', { class: 'list-group list-group-flush' }, S.queue.map((q) => h('li', { class: 'list-group-item d-flex justify-content-between align-items-center gap-3' },
        h('div', { class: 'clip' }, h('div', { class: 'clip' }, q.title), h('div', { class: 'small text-secondary' }, dots(niceDate(q.date), length(q.duration)))),
        small('Remove', async () => { await act('/api/queue/remove', { videoId: q.id }); drawSchedule(); }))))
      : empty('The queue is empty. Play next on the Library tab puts a video here, ahead of everything else.'));

  // replaceChildren writes a missing part out as the word "null", so only real parts go in.
  $('#schedule').replaceChildren(...[
    h('div', { class: 'basic-only lead-row' },
      h('div', {}, h('div', { class: 'step-title' }, S.schedule.length ? 'Shows play at their times. The rest of the time your videos play in a random order.' : 'Nothing is on the schedule yet. Your videos play in a random order.'),
        h('div', { class: 'small text-secondary' }, 'A show is a folder or a playlist that plays at the same time on the days you pick.')),
      btn(S.schedule.length ? 'Add a show to the schedule' : 'Set up your first schedule', () => scheduleWizard(), 'btn-primary', 'calendar-plus')),
    guideCard,
    showsBlock,
    h('div', { class: 'row g-3 mt-2' }, singlesCard ? h('div', { class: 'col-lg-6' }, singlesCard) : null, h('div', { class: singlesCard ? 'col-lg-6' : 'col-12' }, queue)),
  ].filter(Boolean));
}

// ---------- library ----------
async function loadVideos() {
  try { videos = await api('/api/videos'); } catch (e) { toast(e.message, true); }
  videos.sort((a, b) => b.sort - a.sort);
}

function editVideo(v) {
  const title = input({ value: v.titleOverride, placeholder: v.title });
  const date = input({ type: 'date', value: v.dateOverride || v.date });
  const body = h('div', { class: 'row g-3' }, field('Title shown on Twitch (empty uses the video\'s own)', title, 'col-12'), field('Date of the stream', date, 'col-sm-6'));
  dialog('Title and date', body, 'Save', async (m) => {
    await act('/api/videos/update', { id: v.id, titleOverride: title.value, dateOverride: date.value === v.date && !v.dateOverride ? '' : date.value }, 'Saved.');
    m.hide();
    await loadVideos();
    drawLibrary();
  });
}

function drawLibrary() {
  const minSec = S.settings.minMinutes * 60;
  const body = h('tbody');
  const count = h('span', { class: 'meta' });
  function drawRows() {
    const q = libFilter.q.toLowerCase();
    const list = videos.filter((v) => (!q || (v.titleOverride || v.title).toLowerCase().includes(q)) && (!libFilter.source || v.sources.includes(libFilter.source)));
    count.textContent = list.length > 300 ? `Newest 300 of ${list.length}; search to narrow it down` : `${list.length} videos`;
    body.replaceChildren(...list.slice(0, 300).map((v) => {
      const tooShort = v.duration != null && v.duration < minSec;
      return h('tr', {},
        h('td', {}, h('div', { class: 'form-check form-switch mb-0' }, h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', checked: v.enabled, 'aria-label': 'May play', onchange: (e) => { v.enabled = e.target.checked; act('/api/videos/update', { id: v.id, enabled: v.enabled }); } }))),
        h('td', {}, h('div', {}, v.titleOverride || v.title),
          v.error ? h('div', { class: 'small text-danger' }, `${v.error} `, h('a', { href: '#', onclick: (e) => { e.preventDefault(); act('/api/videos/update', { id: v.id, retry: true }, 'It will be tried again.'); } }, 'Try again')) : null),
        h('td', { class: 'text-secondary text-nowrap' }, niceDate(v.date)),
        h('td', { class: 'mono text-secondary' }, length(v.duration), tooShort ? h('div', { class: 'text-warning' }, 'too short') : null),
        h('td', { class: 'mono text-secondary' }, v.plays ? String(v.plays) : ''),
        h('td', { class: 'acts' }, h('div', { class: 'btn-group btn-group-sm' },
          small('Play next', () => act('/api/queue', { videoId: v.id }, 'Added to the queue.')),
          twoPress('Play now', 'Cut to it?', () => act('/api/queue', { videoId: v.id, now: true }, 'Playing it now.'), 'btn-plain'),
          small('Schedule', () => scheduleDialog({ label: v.titleOverride || v.title, what: { video: v.id } })),
          small('Edit', () => editVideo(v)))),
      );
    }));
  }
  const search = input({ type: 'search', placeholder: 'Search titles', value: libFilter.q, oninput: (e) => { libFilter.q = e.target.value; drawRows(); } });
  const src = select([['', 'Every source'], ...S.sources.map((x) => [x.id, x.name])], libFilter.source, { onchange: (e) => { libFilter.source = e.target.value; drawRows(); } });
  const urlBox = input({ placeholder: 'Address of one video: YouTube, a Twitch VOD' });
  const addOne = btn('Add this video', async () => {
    addOne.disabled = true;
    const r = await act('/api/videos/add', { url: urlBox.value }, 'Added.');
    addOne.disabled = false;
    if (r) { urlBox.value = ''; await loadVideos(); drawLibrary(); }
  });
  drawRows();
  fill($('#library'),
    h('div', { class: 'row g-3 mb-3' },
      h('div', { class: hasWeb() ? 'col-lg-5' : 'col-lg-8' }, search), h('div', { class: hasWeb() ? 'col-lg-2' : 'col-lg-4' }, src),
      hasWeb() ? h('div', { class: 'col-lg-5' }, h('div', { class: 'input-group' }, urlBox, addOne)) : null),
    h('div', { class: 'card' }, h('div', { class: 'card-header' }, h('h2', {}, 'Videos'), count),
      h('div', { class: 'table-responsive' }, h('table', { class: 'table table-hover align-middle' },
        h('thead', {}, h('tr', {}, ['May play', 'Title', 'Original date', 'Length', 'Plays', ''].map((t) => h('th', { scope: 'col' }, t)))), body))),
  );
}

// ---------- sources ----------
function drawSources() {
  const url = input({ placeholder: 'https://www.youtube.com/@channel or a playlist address' });
  const found = h('div');
  const add = btn('Add', async () => { if (await act('/api/sources', { type: 'youtube', url: url.value }, 'Added. Reading its videos now.')) drawSources(); }, 'btn-primary');
  const find = btn('Find its playlists', async () => {
    find.disabled = true;
    find.textContent = 'Looking';
    try {
      const { playlists } = await api('/api/playlists', { url: url.value });
      const have = new Set(S.sources.map((x) => x.url));
      const boxes = playlists.filter((p) => !have.has(p.url)).map((p) => {
        const box = h('input', { class: 'form-check-input', type: 'checkbox' });
        return { p, box };
      });
      const rot = h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id: 'rot-new' });
      found.replaceChildren(h('hr'),
        h('div', { class: 'field-name mb-2' }, boxes.length ? `${boxes.length} playlists on this channel` : 'Every playlist of this channel is already a source.'),
        h('div', { class: 'row row-cols-1 row-cols-md-2 row-cols-xl-3 g-1 mb-3' }, boxes.map(({ p, box }) => h('div', { class: 'col' }, h('label', { class: 'form-check' }, box, h('span', { class: 'form-check-label' }, p.title))))),
        boxes.length ? h('div', { class: 'd-flex flex-wrap align-items-center gap-3' },
          btn('Add the ticked playlists', async () => {
            for (const { p, box } of boxes) if (box.checked) await api('/api/sources', { type: 'youtube', url: p.url, name: p.title, rotation: rot.checked }).catch((e) => toast(e.message, true));
            await refresh();
            drawSources();
          }, 'btn-primary'),
          h('div', { class: 'form-check form-switch mb-0' }, rot, h('label', { class: 'form-check-label', for: 'rot-new' }, 'Also play them in the rotation (off: they are only for scheduling)'))) : '',
      );
    } catch (e) { toast(e.message, true); }
    find.disabled = false;
    find.textContent = 'Find its playlists';
  });
  const folder = input({ placeholder: S.platform === 'win32' ? 'A folder of video files on this PC, such as D:\\Videos' : 'A folder of video files on the machine this runs on, such as /media/twitch' });
  const addFolder = btn('Add folder', async () => { if (await act('/api/sources', { type: 'folder', path: folder.value }, 'Added.')) drawSources(); });
  // With a folder of videos connected, one is chosen by pressing through it. Typing a path
  // stays possible, for a folder that was connected some other way.
  const typed = localStorage.getItem('ao:sources:typed') === '1';
  const folderBody = canPick()
    ? cardBody(
      h('div', { class: 'd-flex flex-wrap align-items-center gap-3' },
        btn('Choose a folder', () => pickFolder(drawSources), 'btn-primary', 'folder2-open'),
        h('span', { class: 'text-secondary small' }, 'Every video in it plays, the folders inside it included. New files are found within six hours, or right away with Read again.')),
      typed ? h('div', { class: 'input-group mt-3' }, folder, addFolder) : h('div', { class: 'mt-2' }, small('Type a path instead', () => { localStorage.setItem('ao:sources:typed', '1'); drawSources(); }, 'btn-link p-0')))
    : cardBody(h('div', { class: 'input-group' }, folder, addFolder));
  const web = hasWeb();
  const yt = S.ytdlp || {};
  const install = btn(yt.installing ? 'Installing' : yt.stale ? 'Install a current copy' : 'Install yt-dlp', async () => {
    install.disabled = true;
    install.textContent = 'Installing';
    try {
      const r = await api('/api/ytdlp/install', {});
      toast(`yt-dlp ${r.version} is installed.`);
    } catch (e) { toast(e.message, true); }
    await refresh();
    drawSources();
  }, 'btn-plain', 'download');
  install.disabled = !!yt.installing;
  const webCard = card('Videos from YouTube or Twitch', 'Optional', cardBody(
    h('p', { class: 'text-secondary' }, 'A channel, a playlist or one video can be downloaded and played like a file. That needs yt-dlp, a separate free program (about 40 MB from its releases on GitHub).'),
    yt.canInstall ? install : h('div', { class: 'text-secondary small' }, 'It cannot be installed from here on this machine. Put yt-dlp on the PATH and start the service again.'),
    yt.error ? h('div', { class: 'small text-danger mt-2' }, `The last try did not work: ${yt.error}`) : null));
  // The yt-dlp in use is behind and cannot update itself. The service fetches a copy of its
  // own when it can, so this shows only when that did not work or cannot be done here.
  const staleCard = !yt.stale ? null : card('yt-dlp is out of date', null, cardBody(
    h('p', { class: 'mb-2' }, `This machine's yt-dlp is ${yt.stale.version} and ${yt.stale.latest} is out. It cannot update itself: ${yt.stale.why}. An old yt-dlp gets its downloads refused.`),
    yt.canInstall
      ? h('div', { class: 'd-flex flex-wrap align-items-center gap-3' }, install,
        h('span', { class: 'text-secondary small' }, 'About 40 MB, kept in the data folder.'))
      : h('div', { class: 'text-secondary small' }, 'Update it the way it was installed, then start the service again.'),
    yt.error ? h('div', { class: 'small text-danger mt-2' }, `The last try did not work: ${yt.error}`) : null));

  // A channel's playlists are sources of their own. They fold away under the channel.
  const parent = (x) => x.from && S.sources.find((p) => p.id === x.from);
  const tops = S.sources.filter((x) => !parent(x));
  const shown = new Set(JSON.parse(localStorage.getItem('ao:sources:open') || '[]'));
  const fold = (id) => {
    if (shown.has(id)) shown.delete(id); else shown.add(id);
    localStorage.setItem('ao:sources:open', JSON.stringify([...shown]));
    drawSources();
  };
  const rows = tops.flatMap((x) => {
    const own = S.sources.filter((k) => k.from === x.id);
    return [{ x, own }, ...(shown.has(x.id) ? own.map((k) => ({ x: k, own: [], under: x })) : [])];
  });
  const folderKind = (path) => { const shown = folderShown(path); return shown === path || shown === 'The videos folder' ? shown : `Folder: ${shown}`; };
  const kind = (x, under) => (x.type === 'folder' ? folderKind(x.path) : x.type === 'singles' ? 'Videos added one at a time' : x.channel ? 'Channel, without Shorts' : under ? `Playlist of ${under.name}` : 'Playlist');
  const list = card('Sources', tops.length ? `${tops.length}` : null, S.sources.length
    ? table(['Name', 'Kind', 'Videos', 'Last read', 'In the rotation', ''], rows.map(({ x, own, under }) => h('tr', {},
      h('td', { class: under ? 'ps-4' : '' }, x.name,
        own.length ? h('div', {}, small(shown.has(x.id) ? `Hide its ${own.length} playlists` : `Show its ${own.length} playlists`, () => fold(x.id), 'btn-link p-0')) : null,
        x.error ? h('div', { class: 'small text-danger' }, x.error) : null),
      h('td', { class: 'text-secondary' }, kind(x, under)),
      h('td', { class: 'mono' }, String(x.count || 0)),
      h('td', { class: 'text-secondary text-nowrap' }, x.type === 'singles' ? '' : x.refreshing ? 'Reading now' : x.lastRefresh ? day(x.lastRefresh) : 'Not read yet'),
      h('td', {}, h('div', { class: 'form-check form-switch mb-0' }, h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', checked: x.rotation !== false, 'aria-label': 'In the rotation', onchange: (e) => act('/api/sources/update', { id: x.id, rotation: e.target.checked }) }))),
      h('td', { class: 'acts' }, h('div', { class: 'd-inline-flex gap-2' },
        x.type !== 'singles' ? small('Read again', () => act('/api/sources/refresh', { id: x.id }, 'Reading it again.')) : null,
        twoPress('Remove', 'Press again', async () => { await act('/api/sources/remove', { id: x.id }); drawSources(); }))),
    )))
    : empty(web ? 'No sources yet. Add the YouTube channel above to bring in every VOD on it, without the Shorts. Its playlists are added too.' : 'No sources yet. Choose the folder your videos are in.'));

  fill($('#sources'),
    staleCard ? h('div', { class: 'mb-3' }, staleCard) : null,
    h('div', { class: 'row g-3 mb-3' },
      web ? h('div', { class: 'col-lg-7' }, card('Add a YouTube channel or playlist', null, cardBody(h('div', { class: 'input-group' }, url, add, find), found))) : null,
      h('div', { class: web ? 'col-lg-5' : 'col-lg-7' }, card('Add a folder of videos', null, folderBody)),
      web ? null : h('div', { class: 'col-lg-5' }, webCard)),
    h('div', { class: 'mb-3' }, list),
    web || (S.copies || []).length ? recordingsCard() : null,
  );
}

// Folders of recordings that play in place of the download from YouTube.
const WHY = {
  'left out': 'Left out',
  'no video': 'No video on the channel matches it',
  'not measured': 'Being measured',
  taken: 'Another file already stands for this video',
};
function recordingsCard() {
  const folders = S.copies || [];
  const shown = new Set(JSON.parse(localStorage.getItem('ao:copies:open') || '[]'));
  const fold = (id) => {
    if (shown.has(id)) shown.delete(id); else shown.add(id);
    localStorage.setItem('ao:copies:open', JSON.stringify([...shown]));
    drawSources();
  };
  const playlists = S.sources.filter((x) => x.type === 'youtube' && !x.channel && x.count > 0);
  const path = input({ placeholder: S.platform === 'win32' ? 'A folder on this PC, such as D:\\Recordings' : 'A folder on the machine this runs on, such as /media/youtube' });
  const how = select([['', 'Match files by the YouTube id in their names'], ...playlists.map((p) => [p.id, `Whole streams of: ${p.name}`])], '', { 'aria-label': 'How the files are matched' });
  const add = btn('Add', async () => { if (await act('/api/copies', { path: path.value, playlist: how.value }, 'Added. Looking through it now.')) drawSources(); }, 'btn-primary');
  const name = (id) => (S.sources.find((x) => x.id === id) || {}).name;
  const inUse = folders.reduce((n, c) => n + c.used, 0);

  const blocks = folders.map((c) => {
    const open = shown.has(c.id);
    const head = h('div', { class: 'card-body border-top d-flex flex-wrap justify-content-between align-items-center gap-3' },
      h('div', { class: 'min-w-0' },
        h('div', { class: 'mono clip' }, c.path),
        h('div', { class: 'small text-secondary' }, dots(
          c.lastScan ? `${c.used} of ${c.files.length} files in use` : 'Being looked through',
          c.playlist ? `whole streams of ${name(c.playlist) || 'a removed playlist'}` : 'matched by the id in the file name')),
        c.error ? h('div', { class: 'small text-danger' }, c.error) : null),
      h('div', { class: 'd-inline-flex gap-2' },
        small(open ? 'Hide files' : 'Show files', () => fold(c.id)),
        small('Look again', () => act('/api/copies/scan', {}, 'Looking through the folders again.')),
        twoPress('Remove', 'Press again', async () => { await act('/api/copies/remove', { id: c.id }); drawSources(); })));
    if (!open) return head;
    const rows = [...c.files].sort((a, b) => Number(!!a.why) - Number(!!b.why) || (a.name < b.name ? -1 : 1)).map((f) => h('tr', {},
      h('td', { class: 'file-name' }, f.name),
      h('td', { class: 'mono' }, gb(f.size)),
      h('td', { class: f.why ? 'text-secondary' : '' }, f.why ? WHY[f.why] || f.why : f.videos.join(' + ')),
      h('td', { class: 'acts' }, h('div', { class: 'form-check form-switch mb-0 d-inline-block' }, h('input', {
        class: 'form-check-input', type: 'checkbox', role: 'switch', checked: f.why !== 'left out', 'aria-label': `Use ${f.name}`,
        onchange: async (e) => { await act('/api/copies/update', { id: c.id, name: f.name, skip: !e.target.checked }); drawSources(); },
      })))));
    return [head, table(['File', 'Size', 'Plays for', 'Use'], rows)];
  });

  return card('Recordings you already have', folders.length ? `${inUse} in use` : null,
    cardBody(
      h('p', { class: 'text-secondary mb-3' }, 'A recording on this machine that matches a video on the channel plays in place of the download from YouTube. A file that matches no video is not played.'),
      h('div', { class: 'row g-2' }, h('div', { class: 'col-lg-5' }, path), h('div', { class: 'col-lg-5' }, how), h('div', { class: 'col-lg-2 d-grid' }, add))),
    blocks);
}

// ---------- settings ----------
// Making the picture on the graphics chip is a Linux thing (VAAPI into Quick Sync): on a
// Windows PC the choice and its tile are not shown.
const chipChain = () => (S.platform || 'linux') === 'linux';

function drawSettings() {
  const s = S.settings;
  const f = {};
  // Drawn again by something else on the page (Connect, a password): what was changed and not saved is kept.
  const kept = unsaved('settings') ? forms.settings.changed() : {};
  const text = (key, label, col, attrs = {}) => { f[key] = input({ value: s[key] ?? '', ...attrs }); return field(label, f[key], col); };
  // A field that holds a file's path. In the Windows app it has a button that opens
  // Windows' own dialog; the path can still be typed.
  const filePath = (key, label, col, kind) => {
    if (!window.desktop) return text(key, label, col);
    f[key] = input({ value: s[key] ?? '' });
    const choose = btn('Choose', async () => { const p = await window.desktop.chooseFile(kind); if (p) { f[key].value = p; f[key].dispatchEvent(new Event('input', { bubbles: true })); } });
    const cell = field(label, f[key], col);
    cell.append(h('div', { class: 'input-group' }, f[key], choose));
    return cell;
  };
  const choice = (key, label, options, col) => { f[key] = select(options, s[key]); return field(label, f[key], col); };

  const preset = S.presets.find((p) => p.width === s.width && p.height === s.height && p.fps === s.fps);
  f.quality = select([...S.presets.map((p) => [p.name, `${p.name}, ${p.videoBitrateK} kbps`]), ...(preset ? [] : [['', `${s.width}x${s.height} at ${s.fps}`]])], preset ? preset.name : '');
  f.key = input({ type: 'password', placeholder: s.hasStreamKey ? 'Saved. Type a new one to change it' : 'Paste the stream key', autocomplete: 'off' });
  const preview = h('div', { class: 'col-12 text-secondary' });
  const showPreview = async () => { try { preview.textContent = `Example: ${(await api('/api/preview-title', { titleTemplate: f.titleTemplate.value, dateStyle: f.dateStyle.value })).title}`; } catch { /* keep the last one */ } };

  const tw = S.twitch;
  f.twitchChannel = input({ value: s.twitchChannel || '', placeholder: 'Its name on Twitch' });
  // With Rerun 24/7's own Twitch app there is nothing to register: the box is only for a
  // person who wants sign-ins to go through an app of their own, and Basic leaves it out.
  const sharedApp = !!(tw.app && tw.app.shared);
  f.twitchClientId = input({ value: s.twitchClientId || '', placeholder: sharedApp ? 'Leave empty to use Rerun 24/7\'s' : '' });
  // One sign-in: connected, waiting for its code, or a button. The two boxes above are saved
  // first, so a sign-in goes by what is on the page.
  const signIn = (who, a, label, as, extra = null) => {
    const saveNames = () => act('/api/settings', { twitchClientId: f.twitchClientId.value, twitchChannel: f.twitchChannel.value });
    let body;
    if (a.connected) {
      body = h('div', { class: 'd-flex align-items-center justify-content-between gap-3 flex-wrap' }, h('span', {}, h('span', { class: 'tag tag-good me-2' }, 'Connected'), a.login),
        h('span', { class: 'd-flex gap-2' }, extra, twoPress('Disconnect', 'Press again', async () => { await act('/api/twitch/disconnect', { who }); drawSettings(); })));
    } else if (a.pending && !a.pending.error) {
      body = h('div', {}, h('div', {}, 'Open ', h('a', { href: a.pending.verifyUrl, target: '_blank', rel: 'noreferrer' }, 'twitch.tv/activate'), ` in a browser that is signed in to Twitch as ${as}, and enter this code:`), h('div', { class: 'code my-2' }, a.pending.userCode), h('div', { class: 'small text-secondary' }, 'This page updates when it is done.'));
    } else {
      body = h('div', {},
        a.needsLogin ? h('div', { class: 'text-warning mb-2' }, `The sign-in of ${a.login} ran out. Connect it again.`) : null,
        a.pending && a.pending.error ? h('div', { class: 'text-danger mb-2' }, a.pending.error) : null,
        btn('Connect', async () => { if (await saveNames()) await act('/api/twitch/connect', { who }); drawSettings(); }, who === 'bot' ? 'btn-plain' : 'btn-primary'));
    }
    return h('div', {}, h('div', { class: 'field-name' }, label), body);
  };
  const ownerNote = tw.owner.connected && !tw.owner.isChannel
    ? h('div', { class: 'text-warning small mt-2' }, `This sign-in is ${tw.owner.login}. Only ${tw.login} can set the title on ${tw.login}. If ${tw.owner.login} is the chat bot, press "It is the chat bot", then connect here as ${tw.login}.`)
    : tw.unknown ? h('div', { class: 'text-warning small mt-2' }, `Twitch has no channel called ${tw.login}. Check the name above.`) : null;
  const toBot = tw.owner.connected && !tw.bot.connected ? small('It is the chat bot', async () => { await act('/api/twitch/to-bot', {}); drawSettings(); }) : null;
  const twBody = h('div', {},
    h('div', { class: 'row g-3' }, field('Rerun channel', f.twitchChannel, 'col-sm-6'), field(sharedApp ? 'Your own Twitch app (optional)' : 'Client ID of your Twitch app', f.twitchClientId, sharedApp ? 'col-sm-6 adv' : 'col-sm-6')),
    h('hr'),
    signIn('channel', tw.owner, 'The rerun channel: sets the title and category', tw.login || 'the rerun channel', toBot), ownerNote,
    h('hr'),
    signIn('bot', tw.bot, 'Chat bot account: answers in chat (optional)', 'the bot\'s account'),
    h('div', { class: 'small text-secondary mt-2' }, tw.bot.connected ? `${tw.bot.login} answers in the chat of ${tw.login || 'the rerun channel'}. Make it a moderator there.` : 'With none, the rerun channel answers as itself.'),
    h('div', { class: 'small text-secondary mt-3' }, sharedApp
      ? 'Press Connect, then type the code Twitch asks for. Twitch signs in whichever account the browser is logged in to. Use a private window for the second one.'
      : 'Twitch signs in whichever account the browser is logged in to. Use a private window for the second one. The Client ID comes from an app you register once at dev.twitch.tv/console: any name, http://localhost as the redirect address, client type Public.'),
    sharedApp ? h('div', { class: 'small text-secondary mt-2 adv' }, 'To have sign-ins go through a Twitch app of your own, register one at dev.twitch.tv/console (any name, http://localhost as the redirect address, client type Public) and paste its Client ID above. Accounts that are already connected stay connected through the app they signed in with.') : null);

  // The clock the schedule goes by, and the page's password.
  const zones = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return []; } })();
  const mine = browserZone();
  f.timeZone = select([['', 'The clock of the machine this runs on'], ...[...new Set([s.timeZone, ...zones].filter(Boolean))].map((z) => [z, zoneText(z)])], s.timeZone || '');
  const zoneOff = !!mine && mine !== S.zone && timeIn(mine) !== timeIn(S.zone);
  const clockCard = card('Clock', `${zoneText(S.zone)}, ${timeIn(S.zone)}`, cardBody(h('div', { class: 'row g-3' },
    field('Schedule times and stream dates go by', f.timeZone, 'col-12'),
    h('div', { class: 'col-12 small text-secondary' }, 'A time on the schedule is a time on this clock, and the date in a title is the day it was there.'),
    zoneOff ? h('div', { class: 'col-12 d-flex flex-wrap align-items-center justify-content-between gap-3' },
      h('span', { class: 'small text-warning' }, `This browser is in ${zoneText(mine)}, where it is ${timeIn(mine)}. Times on this page are shown as they are here.`),
      small(`Use ${zoneText(mine)}`, async () => { if (await act('/api/settings', { timeZone: mine }, 'Saved.')) { f.timeZone.value = mine; drawSettings(); } })) : null)));
  const au = S.auth;
  const pwCard = card('Password for this page', au.set ? 'Set' : 'None', cardBody(
    h('p', { class: 'text-secondary' }, au.fromEnv ? 'The password is set as ADMIN_PASSWORD in the compose file. Change it there.'
      : au.set ? 'Each browser is asked for it once. The address for VLC needs it too, as ?pw= at its end.'
        : 'Without one, anyone who can open this page can run the stream. Set one when other people use the same network.'),
    au.fromEnv ? null : h('div', { class: 'd-flex gap-2' },
      btn(au.set ? 'Change the password' : 'Set a password', () => passwordDialog('set', drawSettings), au.set ? 'btn-plain' : 'btn-primary'),
      au.set ? btn('Remove it', () => passwordDialog('remove', drawSettings), 'btn-outline-danger') : null)));

  // The corner tag in the two chosen colors, about half its size on the stream.
  f.tagColor = input({ type: 'color', class: 'form-control form-control-color', value: s.tagColor });
  f.tagAccent = input({ type: 'color', class: 'form-control form-control-color', value: s.tagAccent });
  const tagLook = h('div', { class: 'tag-preview', 'aria-hidden': 'true' },
    h('div', { class: 'tp-top' }, h('span', { class: 'tp-label' }, 'Now playing'), h('span', { class: 'tp-aside' }, 'Dec 29, 2026')),
    h('div', { class: 'tp-title' }, 'A long night with friends'));
  const paintTag = () => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(f.tagColor.value.slice(i, i + 2), 16));
    const light = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 > 0.6;
    tagLook.style.setProperty('--tp-panel', f.tagColor.value);
    tagLook.style.setProperty('--tp-accent', f.tagAccent.value);
    tagLook.style.setProperty('--tp-title', light ? '#111111' : '#ffffff');
  };
  f.tagColor.addEventListener('input', paintTag);
  f.tagAccent.addEventListener('input', paintTag);
  paintTag();

  // Alerts: where a message goes when something is wrong.
  const al = S.alerts || { on: false, problems: [] };
  f.alerts = select([['on', 'On'], ['off', 'Off']], s.alerts ? 'on' : 'off');
  f.alertsUrl = input({ type: 'password', autocomplete: 'off', placeholder: s.hasAlertsUrl ? 'Saved. Paste a new one to change it' : 'https://discord.com/api/webhooks/' });
  const alState = !s.hasAlertsUrl ? 'No address yet.'
    : !s.alerts ? 'Switched off.'
      : al.error ? `The last message could not be sent: ${al.error}`
        : al.lastSentAt ? `Last message sent ${day(al.lastSentAt)}.` : 'Ready. No messages sent yet.';
  const alertsCard = card('Alerts', 'A message when something is wrong, and when it is over', cardBody(h('div', { class: 'row g-3' },
    field('Send alerts', f.alerts, 'col-md-2'),
    field('Discord webhook address', f.alertsUrl, 'col-md-5'),
    text('alertsMention', 'Mention (a Discord user ID, optional)', 'col-md-3'),
    text('alertsRemindHours', 'Say again every (hours)', 'col-md-2', { type: 'number', min: 0, max: 48 }),
    h('div', { class: 'col-12 d-flex align-items-center justify-content-between gap-3 flex-wrap' },
      h('span', { class: `small ${s.hasAlertsUrl && s.alerts && al.error ? 'text-warning' : 'text-secondary'}` }, alState),
      s.hasAlertsUrl ? h('span', { class: 'd-flex gap-2' },
        small('Send a test', async () => { const r = await api('/api/alerts/test', {}).catch((e) => ({ ok: false, error: e.message })); toast(r.ok ? 'Sent. Look in Discord.' : `Not sent: ${r.error}`, !r.ok); await refresh(); drawSettings(); }),
        twoPress('Forget the address', 'Press again', async () => { await act('/api/settings', { alertsUrl: 'none' }); drawSettings(); })) : null),
    h('div', { class: 'col-12 small text-secondary' },
      h('div', {}, 'Told: the stream off the air or only on the standby picture, Twitch not showing the channel, the Twitch sign-in running out, the chat bot or the schedule page not working, the disk nearly full, the stream being switched off, and the service starting again. A problem is told once it has lasted a few minutes, and again when it is over.'),
      h('div', {}, 'The server of the schedule page is given the same address. It says so itself when it has not heard from this service for 25 minutes: the machine, the service or the internet at home is down.'),
      h('div', {}, 'To get an address: in Discord, a channel\'s settings, Integrations, Webhooks, New Webhook, Copy Webhook URL.')))));

  const save = btn('Save settings', async () => {
    const p = S.presets.find((x) => x.name === f.quality.value);
    const body = { ...(p ? { width: p.width, height: p.height, fps: p.fps, videoBitrateK: p.videoBitrateK } : {}) };
    for (const k of Object.keys(f)) if (!['quality', 'key', 'alertsUrl'].includes(k)) body[k] = f[k].value;
    if (f.key.value) body.streamKey = f.key.value;
    if (f.alertsUrl.value.trim()) {
      if (!/^https:\/\/\S+$/.test(f.alertsUrl.value.trim())) { toast('The alert address has to start with https://', true); f.alertsUrl.focus(); return; }
      body.alertsUrl = f.alertsUrl.value.trim();
    }
    if (await act('/api/settings', body, 'Saved.')) { delete forms.settings; drawSettings(); }
  }, 'btn-primary');

  fill($('#settings'),
    h('div', { class: 'row g-3 mb-3' },
      h('div', { class: 'col-lg-7' }, card('Stream', null, cardBody(h('div', { class: 'row g-3' },
        field('Stream key of the rerun channel', f.key, 'col-md-6'),
        text('ingest', 'Twitch server', 'col-md-6'),
        field('Picture', f.quality, 'col-md-6'),
        choice('encoder', 'Encoder', S.platform === 'win32'
          ? [['auto', 'Automatic: a graphics card if one works'], ['libx264', 'Software (x264), the processor'], ['h264_nvenc', 'NVIDIA graphics card'], ['h264_qsv', 'Intel graphics (Quick Sync)'], ['h264_amf', 'AMD graphics card']]
          : [['auto', 'Automatic: a graphics chip if one works'], ['libx264', 'Software (x264)'], ['h264_qsv', 'Intel Quick Sync'], ['h264_vaapi', 'Intel or AMD (VAAPI)'], ['h264_nvenc', 'NVIDIA']], 'col-md-6'),
        !chipChain() ? null : field('With Intel Quick Sync, the picture is made', (f.gpuPicture = select([['on', 'On the graphics chip from start to finish'], ['off', 'On the processor, and only encoded on the chip']], s.gpuPicture ? 'on' : 'off')), 'col-12'),
        !S.canEnhance ? null : field('Enhanced Broadcasting', (f.enhanced = select([['off', 'Off: one quality is sent'], ['on', 'On: the qualities Twitch asks this PC for']], s.enhanced ? 'on' : 'off')), 'col-md-6'),
        !S.canEnhance ? null : field('Most qualities to send', (f.enhancedTracks = select([['0', 'Twitch decides'], ['2', '2'], ['3', '3'], ['4', '4'], ['5', '5']], String(s.enhancedTracks || 0))), 'col-md-3'),
        !S.canEnhance ? null : field('Most bitrate in all (kbps)', (f.enhancedBitrateK = input({ type: 'number', min: 1500, max: 30000, step: 100, value: s.enhancedBitrateK || '', placeholder: 'Twitch decides' })), 'col-md-3'),
        h('div', { class: 'col-12 small text-secondary' },
          h('div', {}, S.canEnhance ? 'A change to the stream key, the server, the picture, the encoder or Enhanced Broadcasting restarts the broadcast, and the video picks up where it was.' : 'A change to the stream key, the server, the picture or the encoder restarts the broadcast, and the video picks up where it was.'),
          s.encoder !== 'auto' ? null : h('div', {}, `Automatic tries the graphics encoders this machine could have (${S.platform === 'win32' ? 'NVIDIA, AMD, then Intel' : 'NVIDIA, Intel Quick Sync, then VAAPI'}) and uses the first that works, else the processor. It looks again each time the broadcast is restarted.${autoEncoder() ? ` Right now: ${autoEncoder().label}.` : ''}`),
          !chipChain() ? null : h('div', {}, 'Where the picture is made changes with the next video. On the graphics chip the processor no longer decodes or fits it. A video with a different aspect ratio, or one the chip cannot decode, is made on the processor.'),
          !S.canEnhance ? null : h('div', {}, `Enhanced Broadcasting gives viewers a quality menu (1080p, 720p, 480p and lower). This ${window.desktop ? 'PC' : 'machine'} makes every quality on its graphics card, with the Picture above as the largest, and Twitch chooses the qualities and bitrates each time the broadcast starts. It needs an NVIDIA, AMD or Intel graphics card and Twitch as the server. If it cannot be used the stream goes out in one quality, and the On air tab says why.`),
          !S.canEnhance ? null : h('div', {}, `To choose the qualities Twitch is sent a description of this ${window.desktop ? 'PC' : 'machine'} along with the stream key: its processor, memory, ${window.desktop ? 'Windows' : 'system'} version, and graphics card with its driver. OBS sends the same.`),
          h('div', {}, 'To try it without Twitch, type preview as the Twitch server. The On air tab gives an address to watch it at in VLC.')))))),
      h('div', { class: 'col-lg-5' }, card('Twitch account', null, cardBody(twBody)))),
    h('div', { class: 'row g-3 mb-3' },
      h('div', { class: 'col-lg-7' }, card('Title and category', null, cardBody(h('div', { class: 'row g-3' },
        text('titleTemplate', 'Title, with {date} and {title}', 'col-12', { oninput: showPreview }),
        choice('dateStyle', 'Date written as', [['short', 'Dec 29, 2026'], ['long', 'December 29, 2026'], ['numeric', '12/29/2026'], ['iso', '2026-12-29']], 'col-md-6'),
        text('category', 'Category', 'col-md-6'),
        preview)))),
      h('div', { class: 'col-lg-5' }, card('Rotation', null, cardBody(h('div', { class: 'row g-3' },
        choice('order', 'Order', [['shuffle', 'Shuffled, every video once before any repeats'], ['newest', 'Newest first'], ['oldest', 'Oldest first']], 'col-12'),
        text('minMinutes', 'Leave out videos under (minutes)', 'col-md-6', { type: 'number', min: 0 }),
        text('scheduleGraceMin', 'Drop a scheduled video missed by (minutes)', 'col-md-6', { type: 'number', min: 5 }),
        field('When a showing comes due during a random stream', (f.randomWhole = select([['off', 'The showing cuts in. The stream carries on after it'], ['on', 'The stream plays to its end. The showing waits']], s.randomWhole ? 'on' : 'off')), 'col-12'),
        h('div', { class: 'col-12 small text-secondary' }, 'With streams played to their end, the showings that came due meanwhile play after it in order, however late, and the week moves back with them. It catches up in the openings of the week, and the next random stream starts only once it has. Fill-ins are left out while it is behind.')))))),
    h('div', { class: 'mb-3' }, card('On-screen graphics', 'A tag in the top right corner', cardBody(h('div', { class: 'row g-3' },
      choice('graphics', 'Now playing and Up next', [['off', 'Off'], ['corner', 'On']], 'col-md-3'),
      text('graphicsNowSec', '"Now playing" stays up (seconds)', 'col-md-3', { type: 'number', min: 5, max: 120 }),
      text('graphicsEveryMin', 'It comes back every (minutes, 0 for never)', 'col-md-3', { type: 'number', min: 0, max: 240 }),
      text('graphicsNextMin', '"Up next" shows this long before (minutes)', 'col-md-3', { type: 'number', min: 0, max: 30 }),
      text('fadeSec', 'Fade to black between videos (seconds, 0 for a plain cut)', 'col-md-6', { type: 'number', min: 0, max: 5 }),
      field('Tag color', f.tagColor, 'col-6 col-md-auto'),
      field('Its accent', f.tagAccent, 'col-6 col-md-auto'),
      h('div', { class: 'col-md' }, h('div', { class: 'form-label' }, 'How the tag looks'), tagLook),
      h('div', { class: 'col-12 small text-secondary' }, 'A change takes effect with the next video.'))))),
    h('div', { class: 'mb-3' }, lookCard()),
    h('div', { class: 'mb-3' }, alertsCard),
    h('div', { class: 'row g-3 mb-3' }, h('div', { class: 'col-lg-7' }, clockCard), h('div', { class: 'col-lg-5' }, pwCard)),
    h('div', { class: 'mb-3' }, card(hasWeb() ? 'Restart and downloads' : 'Restart and standby', null, cardBody(h('div', { class: 'row g-3' },
      text('sessionHours', 'Restart the broadcast before it is this old (hours)', 'col-md-3', { type: 'number', min: 1, max: 47.25, step: 0.25 }),
      text('restartGapSec', 'Seconds off air at a restart', 'col-md-3', { type: 'number', min: 5 }),
      text('restartEveryHours', 'Also restart it every (hours, 0 for never)', 'col-md-3', { type: 'number', min: 0, max: 40, step: 0.25 }),
      text('restartWaitHours', 'Let a video finish first if it ends within (hours)', 'col-md-3', { type: 'number', min: 0, max: 6, step: 0.25 }),
      hasWeb() ? text('prefetch', 'Videos downloaded ahead', 'col-md-3', { type: 'number', min: 1, max: 5 }) : null,
      hasWeb() ? text('cacheMaxGB', 'Most disk space for downloads (GB)', 'col-md-3', { type: 'number', min: 5 }) : null,
      filePath('standbyImage', 'Picture or looping video shown while nothing is ready (a file path, optional)', hasWeb() ? 'col-md-4' : 'col-md-6', 'picture'),
      hasWeb() ? filePath('cookiesFile', 'YouTube cookies file (only if YouTube asks for a sign-in)', 'col-md-4', 'any') : null,
      hasWeb() ? text('ytdlpArgs', `Extra yt-dlp options (yt-dlp ${S.ytdlp.version || 'on the PATH'})`, 'col-md-4') : null)))),
  );
  // After the cards, since some of the fields are made along with them.
  const values = () => Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
  const first = values();
  $('#settings').append(saveBar('settings', save, () => JSON.stringify(values()), drawSettings));
  forms.settings.changed = () => Object.fromEntries(Object.entries(values()).filter(([k, v]) => v !== first[k]));
  for (const [k, v] of Object.entries(kept)) if (f[k]) f[k].value = v;
  paintTag();
  forms.settings.check();
  f.dateStyle.addEventListener('change', showPreview);
  showPreview();
}

// Why the title is not being set on Twitch.
function twTitleNote(tw) {
  if (tw.owner.connected && !tw.owner.isChannel) return `The channel sign-in is ${tw.owner.login}. The title and category are not being set. Connect as ${tw.login} in Settings.`;
  return `${tw.login} is not signed in. The title and category are not being set. Connect it in Settings.`;
}

// ---------- chat ----------
// Who may use a command (src/lib/chat-commands.js). Each takes in the ones under it.
const CHAT_LEVELS = [['everyone', 'Everyone'], ['sub', 'Subscribers'], ['vip', 'VIPs'], ['mod', 'Moderators'], ['broadcaster', 'The channel only']];
// What a command of her own can have filled in.
const CHAT_VALUES = [
  ['{user}', 'who typed it'], ['{touser}', 'the name typed after it, or who typed it'], ['{title}', 'the video that is on'], ['{date}', 'the day it was streamed'],
  ['{next}', 'what is on next'], ['{nexttime}', 'when that starts'], ['{vod}', 'the video on YouTube'], ['{link}', 'the schedule page'], ['{main}', 'the main channel'], ['{channel}', 'this channel'],
];

// The list as the bot has it: what each built-in command is for.
const CHAT_COMMANDS = [
  ['nowplaying', false, 'Shows the Now playing banner and says what is on'],
  ['upnext', false, 'Shows the Up next banner and says what follows'],
  ['schedule', false, 'Posts what is set for today, with the link to the week'],
  ['when', false, 'Says when a show is on next: !when fallout'],
  ['vod', false, 'Links the video that is on, on YouTube'],
  ['live', false, 'Links the main channel and says whether it is live'],
  ['commands', false, 'Lists the commands'],
  ['skip', true, 'Goes to the next video'],
  ['pause', true, 'Holds the video and shows the standby picture'],
  ['play', true, 'Carries on after a pause'],
  ['restart', true, 'Starts the video that is on over'],
  ['previous', true, 'Plays the video before this one again; this one comes back after it'],
  ['rewind', true, 'Goes back: !rewind 30, !rewind 5m'],
  ['ff', true, 'Goes forward: !ff 30, !ff 5m'],
  ['seek', true, 'Goes to a time in the video: !seek 1:23:00'],
  ['queue', true, 'Puts a video next: !queue dead aim, or a YouTube link'],
  ['tag', true, 'Hides or shows the banner: !tag off, !tag on'],
];

function drawChat() {
  const s = S.settings;
  const c = s.chat;
  const st = S.chat;
  const tw = S.twitch;
  const check = (id, on, label) => {
    const box = h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', id, checked: on });
    return [box, h('div', { class: 'form-check form-switch mb-0' }, box, h('label', { class: 'form-check-label', for: id }, label))];
  };
  const [on, onRow] = check('chat-on', c.on, 'Answer commands in chat');
  const [announce, announceRow] = check('chat-announce', c.liveAnnounce, 'Say so in chat when the main channel goes live');
  const [notes, notesRow] = check('chat-restart', c.restartNotes, 'Say so in chat before the stream restarts, as it does, and when it is back');
  const f = {
    mainChannel: input({ value: c.mainChannel }),
    bannerSec: input({ type: 'number', min: 3, max: 60, value: c.bannerSec }),
    pauseMaxMin: input({ type: 'number', min: 1, max: 240, value: c.pauseMaxMin }),
    timedMin: input({ type: 'number', min: 0, max: 720, value: c.timedMin }),
    timedText: input({ value: c.timedText, maxlength: 400 }),
    restartLeadMin: input({ type: 'number', min: 1, max: 30, value: c.restartLeadMin }),
    restartSoonText: input({ value: c.restartSoonText, maxlength: 300 }),
    restartNowText: input({ value: c.restartNowText, maxlength: 300 }),
    restartBackText: input({ value: c.restartBackText, maxlength: 300 }),
    scheduleUrl: input({ value: s.scheduleUrl || '', placeholder: 'https://' }),
    publishUrl: input({ value: s.publishUrl || '', placeholder: 'https://' }),
    publishKey: input({ type: 'password', autocomplete: 'off', placeholder: s.hasPublishKey ? 'Saved. Type a new one to change it' : 'The key the page was set up with' }),
  };

  let state;
  if (st.link === 'on') state = h('span', {}, h('span', { class: 'tag tag-good me-2' }, 'Reading chat'), st.channel && st.channel !== st.login ? `of ${st.channel}, answering as ${st.login}` : `as ${st.login}`);
  else if (st.link === 'connecting') state = h('span', {}, h('span', { class: 'tag tag-warn me-2' }, 'Connecting'), st.note);
  else if (c.on) state = h('span', {}, h('span', { class: 'tag tag-warn me-2' }, 'Not reading chat'), st.note || (tw.connected ? '' : 'Connect Twitch in Settings first.'));
  else state = h('span', {}, h('span', { class: 'tag me-2' }, 'Off'), 'Switch it on to answer commands in chat.');

  const rows = CHAT_COMMANDS.map(([id, control, what]) => {
    const set = c.commands[id];
    const row = {
      id, control, what,
      on: h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', checked: set.on, 'aria-label': `${id} on` }),
      names: input({ value: set.names.map((n) => `!${n}`).join(' '), 'aria-label': `What people type for ${id}` }),
      level: select(CHAT_LEVELS, set.level, { 'aria-label': `Who can use ${id}`, style: 'min-width: 9.5rem' }),
      cooldown: input({ type: 'number', min: 0, max: 3600, value: set.cooldown, 'aria-label': `Seconds between uses of ${id}`, style: 'max-width: 6.5rem' }),
    };
    row.el = h('tr', {},
      h('td', {}, h('div', { class: 'form-check form-switch mb-0' }, row.on)),
      h('td', { style: 'min-width: 13rem' }, row.names),
      h('td', {}, row.level),
      h('td', {}, row.cooldown),
      h('td', { class: 'text-secondary' }, what));
    return row;
  });

  // The built-in commands in two folded groups, so the page is not one table of seventeen
  // rows: folded, a group is its commands in a line, with the ones switched off struck out.
  // The rows are on the page either way, so Save reads them whether a group is open or not.
  const commandGroup = (key, title, note, mine) => {
    const store = `rerun:commands:${key}`;
    let open = localStorage.getItem(store) === '1';
    const chips = h('div', { class: 'cmd-chips' });
    const count = h('span', { class: 'small text-secondary text-nowrap' });
    const rowsBox = h('div', { class: 'cmd-rows' }, table(['On', 'What people type', 'Who', 'Seconds between uses', 'What it does'], mine.map((r) => r.el)));
    const toggle = h('button', { type: 'button', class: 'btn btn-sm btn-plain', 'aria-expanded': 'false' });
    const sum = () => {
      fill(chips, mine.map((r) => h('span', { class: `cmd-chip${r.on.checked ? '' : ' off'}`, title: r.on.checked ? r.what : `${r.what} (switched off)` }, r.names.value.trim().split(/\s+/)[0] || `!${r.id}`)));
      const n = mine.filter((r) => r.on.checked).length;
      count.textContent = n === mine.length ? `All ${n} on` : `${n} of ${mine.length} on`;
    };
    const set = () => {
      rowsBox.hidden = !open;
      chips.hidden = open;
      toggle.textContent = open ? 'Fold away' : 'Change';
      toggle.setAttribute('aria-expanded', String(open));
      sum();
    };
    toggle.onclick = () => { open = !open; localStorage.setItem(store, open ? '1' : '0'); set(); };
    rowsBox.addEventListener('change', sum);
    set();
    return h('div', { class: 'cmd-group' },
      h('div', { class: 'd-flex align-items-center justify-content-between gap-3 flex-wrap' },
        h('div', {}, h('div', { class: 'step-title' }, title), h('div', { class: 'small text-secondary' }, note)),
        h('div', { class: 'd-flex align-items-center gap-3' }, count, toggle)),
      chips, rowsBox);
  };
  const commandsCard = card('Commands', 'Moderators and the channel skip cooldowns',
    commandGroup('info', 'About what is on', 'What is playing, what follows and where to find it.', rows.filter((r) => !r.control)),
    commandGroup('control', 'Running the stream', 'Skip, pause, go back and forward. For moderators unless that is changed.', rows.filter((r) => r.control)));

  // Her own commands: a row each, added and removed here and kept when Save is pressed.
  const own = [];
  const ownBody = h('tbody', {});
  const ownNone = h('div', { class: 'text-secondary px-3 py-4' }, 'None yet. A command of your own is a word people type and a line the bot answers with, such as !discord and the invite link.');
  const ownTable = h('div', { class: 'table-responsive' }, h('table', { class: 'table table-hover align-middle' },
    h('thead', {}, h('tr', {}, ['On', 'What people type', 'Who', 'Seconds between uses', 'What the bot says', ''].map((t) => h('th', { scope: 'col', class: t === '' ? 'acts' : '' }, t)))), ownBody));
  const showOwn = () => { ownNone.hidden = own.length > 0; ownTable.hidden = own.length === 0; };
  const addOwn = (set, focus) => {
    const row = {
      on: h('input', { class: 'form-check-input', type: 'checkbox', role: 'switch', checked: set.on !== false, 'aria-label': 'On' }),
      names: input({ value: (set.names || []).map((n) => `!${n}`).join(' '), placeholder: '!discord', 'aria-label': 'What people type' }),
      level: select(CHAT_LEVELS, set.level || 'everyone', { 'aria-label': 'Who can use it', style: 'min-width: 9.5rem' }),
      cooldown: input({ type: 'number', min: 0, max: 3600, value: set.cooldown ?? 30, 'aria-label': 'Seconds between uses', style: 'max-width: 6.5rem' }),
      text: input({ value: set.text || '', maxlength: 400, placeholder: 'What the bot answers', 'aria-label': 'What the bot says' }),
    };
    row.el = h('tr', {},
      h('td', {}, h('div', { class: 'form-check form-switch mb-0' }, row.on)),
      h('td', { style: 'min-width: 11rem' }, row.names),
      h('td', {}, row.level),
      h('td', {}, row.cooldown),
      h('td', { style: 'min-width: 20rem' }, row.text),
      h('td', { class: 'text-end' }, small('Remove', () => { own.splice(own.indexOf(row), 1); row.el.remove(); showOwn(); })));
    own.push(row);
    ownBody.append(row.el);
    showOwn();
    if (focus) row.names.focus();
  };
  (c.custom || []).forEach((set) => addOwn(set));
  showOwn();

  const tryText = input({ placeholder: '!np', 'aria-label': 'A command to try' });
  const tryAs = select(CHAT_LEVELS.map(([v, t]) => [v, v === 'everyone' ? 'A viewer' : v === 'sub' ? 'A subscriber' : v === 'vip' ? 'A VIP' : v === 'mod' ? 'A moderator' : 'The channel itself']), 'everyone', { 'aria-label': 'Try it as', style: 'max-width: 12rem' });
  const tryOut = h('div', { class: 'small mt-3', hidden: true });
  const run = async () => {
    if (!tryText.value.trim()) return;
    try {
      const r = await api('/api/chat/try', { text: tryText.value, as: tryAs.value });
      tryOut.hidden = false;
      tryOut.replaceChildren(r.said ? h('div', {}, h('span', { class: 'text-secondary' }, 'The bot would say: '), r.said) : h('div', { class: 'text-secondary' }, `The bot stays quiet: ${r.why || 'nothing to say'}.`));
    } catch (e) { toast(e.message, true); }
  };
  tryText.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });

  const pub = S.publish;
  const pubState = !pub.on ? 'Not set up: the week is not being sent anywhere.'
    : pub.error ? `The last try failed: ${pub.error}`
      : pub.lastOk ? `Last sent ${day(pub.lastOk)}.` : 'Nothing has been sent yet.';

  const saved = () => JSON.stringify([on.checked, announce.checked, notes.checked, ...Object.values(f).map((el) => el.value),
    rows.map((r) => [r.on.checked, r.names.value, r.level.value, r.cooldown.value]),
    own.map((r) => [r.on.checked, r.names.value, r.level.value, r.cooldown.value, r.text.value])]);
  const save = btn('Save', async () => {
    const commands = {};
    for (const r of rows) commands[r.id] = { on: r.on.checked, names: r.names.value, level: r.level.value, cooldown: r.cooldown.value };
    // A row with a name and no line, or a line and no name, would be dropped without a word.
    const half = own.find((r) => !r.names.value.trim() !== !r.text.value.trim());
    if (half) { toast('A command of your own needs both what people type and what the bot says.', true); (half.names.value.trim() ? half.text : half.names).focus(); return; }
    const custom = own.filter((r) => r.names.value.trim()).map((r) => ({ on: r.on.checked, names: r.names.value, level: r.level.value, cooldown: r.cooldown.value, text: r.text.value }));
    const body = {
      chat: { on: on.checked, liveAnnounce: announce.checked, mainChannel: f.mainChannel.value, bannerSec: f.bannerSec.value, pauseMaxMin: f.pauseMaxMin.value, timedMin: f.timedMin.value, timedText: f.timedText.value, restartNotes: notes.checked, restartLeadMin: f.restartLeadMin.value, restartSoonText: f.restartSoonText.value, restartNowText: f.restartNowText.value, restartBackText: f.restartBackText.value, commands, custom },
      scheduleUrl: f.scheduleUrl.value, publishUrl: f.publishUrl.value,
    };
    if (f.publishKey.value) body.publishKey = f.publishKey.value;
    if (await act('/api/settings', body, 'Saved.')) { delete forms.chat; await refresh(); drawChat(); }
  }, 'btn-primary');

  $('#chat').replaceChildren(
    h('div', { class: 'row g-3 mb-3' },
      h('div', { class: 'col-lg-7' }, h('div', { class: 'mb-3' }, card('Chat bot', 'Answers as the rerun channel itself', cardBody(
        h('div', { class: 'mb-3' }, state),
        h('div', { class: 'row g-3' },
          h('div', { class: 'col-12' }, onRow),
          field('A banner asked for in chat stays up (seconds)', f.bannerSec, 'col-md-6'),
          field('A pause ends by itself after (minutes)', f.pauseMaxMin, 'col-md-6'),
          field('Main channel', f.mainChannel, 'col-md-6'),
          h('div', { class: 'col-md-6 d-flex align-items-end' }, announceRow),
          field('A line every (minutes, 0 for never)', f.timedMin, 'col-md-4'),
          field('The line, posted only while people are chatting', f.timedText, 'col-md-8')),
        !tw.canChat && tw.connected ? h('div', { class: 'text-warning small mt-3' }, 'No Twitch sign-in can read and write chat. Connect the chat bot\'s account in Settings, or connect the rerun channel again.') : null))),
        card('Around a restart', 'What the bot says in chat', cardBody(h('div', { class: 'row g-3' },
          h('div', { class: 'col-md-8' }, notesRow),
          field('Warn this long before (minutes)', f.restartLeadMin, 'col-md-4'),
          field('The warning, with {minutes} for how long', f.restartSoonText, 'col-12'),
          field('As it restarts', f.restartNowText, 'col-12'),
          field('Once it is back', f.restartBackText, 'col-12'),
          h('div', { class: 'col-12 small text-secondary' },
            h('div', {}, 'The warning is for a restart that can be seen coming: the one every few hours and the one before Twitch\'s limit. A restart asked for by hand or by a change in Settings only gets the other two lines.'),
            h('div', {}, window.desktop ? 'Closing the app says nothing in chat. When it starts with the stream switched on it says the line for being back, and a dropped connection gets only that line too.' : 'The same lines are said when the service itself is stopped and started for an update. A dropped connection gets only the line once it is back.'),
            h('div', {}, 'Each line also takes what your own commands take: {title}, {date}, {next}, {nexttime}, {vod} (the video on YouTube), {link} (the schedule page), {main} and {channel}. An empty one is left out.'),
            h('div', {}, 'An emptied line goes back to its starting wording.')))))),
      h('div', { class: 'col-lg-5' },
        h('div', { class: 'mb-3' }, card('Try a command', 'Not posted to chat', cardBody(
          h('div', { class: 'd-flex gap-2' }, tryText, tryAs, btn('Try', run)),
          h('div', { class: 'small text-secondary mt-2' }, 'What a command does, it really does: !skip here skips the video. Save first to try a change.'),
          tryOut))),
        card('Schedule page', 'The week, on a page viewers can open', cardBody(h('div', { class: 'row g-3' },
          field('Its address, posted by !schedule', f.scheduleUrl, 'col-12'),
          field('Where the week is sent', f.publishUrl, 'col-12'),
          field('Key', f.publishKey, 'col-12'),
          h('div', { class: 'col-12 d-flex align-items-center justify-content-between gap-3' },
            h('span', { class: `small ${pub.error ? 'text-warning' : 'text-secondary'}` }, pubState),
            pub.on ? small('Send now', async () => { const r = await api('/api/publish', {}).catch((e) => ({ error: e.message })); toast(r.sent ? 'Sent.' : `Not sent: ${r.error || 'nothing to send to'}`, !r.sent); await refresh(); drawChat(); }) : null)))))),
    h('div', { class: 'mb-3' }, commandsCard),
    h('div', { class: 'mb-3' }, card('Your own commands', 'Lines the bot answers with',
      ownNone, ownTable,
      cardBody(
        h('div', { class: 'd-flex align-items-start justify-content-between gap-3 flex-wrap' },
          h('div', { class: 'small text-secondary', style: 'max-width: 46rem' },
            h('div', { class: 'mb-1' }, 'A built-in command\'s name cannot be reused. These are filled in when the bot answers:'),
            h('div', {}, CHAT_VALUES.map(([v, t], i) => [i ? ', ' : '', h('code', { class: 'text-body' }, v), ` ${t}`]))),
          btn('Add a command', () => addOwn({}, true)))))),
    saveBar('chat', save, saved, drawChat),
  );
}

// ---------- plumbing ----------
const DRAW = { air: drawAir, schedule: drawSchedule, library: drawLibrary, sources: drawSources, chat: drawChat, settings: drawSettings };

// Basic shows where the videos come from and the videos themselves as one tab, Videos.
const basicView = () => document.body.dataset.view !== 'advanced';
async function show(name) {
  tab = DRAW[name] ? name : 'air';
  if (tab === 'sources' && basicView()) tab = 'library';
  const both = tab === 'library' && basicView();
  for (const a of document.querySelectorAll('#tabs .nav-link')) a.classList.toggle('active', a.dataset.tab === tab);
  for (const sec of document.querySelectorAll('main > section')) sec.hidden = sec.id !== tab && !(both && sec.id === 'sources');
  // On a phone the links sit in a menu, which is put away once one is chosen.
  const menu = document.getElementById('menu');
  if (menu.classList.contains('show')) bootstrap.Collapse.getOrCreateInstance(menu).hide();
  if (!S) return;
  if (tab === 'library') await loadVideos();
  if (tab === 'schedule') await loadShows();
  if (both) drawSources();
  if (!unsaved(tab)) DRAW[tab]();
  markUnsaved();
}
window.addEventListener('hashchange', () => show(location.hash.slice(1)));

async function refresh() {
  try {
    const first = !S;
    S = await api('/api/state');
    if (tab === 'air' && Date.now() - hAt > 15000) await loadHistory();
    drawHeader();
    if (first) { if (typeof settleView === 'function') settleView(); show(location.hash.slice(1) || 'air'); }
    else if (tab === 'air') drawAir();
  } catch { /* the next try may work */ }
}

// The pages with forms are only redrawn when nothing on them is being typed into.
setInterval(async () => {
  const mark = () => S && JSON.stringify([S.sources, S.twitch, S.schedule, S.queue, S.marks, S.copies, S.chat.link, S.chat.note, S.publish.on, S.publish.error, S.auth, S.ytdlp, S.zone, S.media]);
  const before = mark();
  await refresh();
  if (!S || tab === 'air' || (tab === 'library' && !basicView())) return;
  const typing = document.activeElement && ['INPUT', 'SELECT'].includes(document.activeElement.tagName);
  if (typing || unsaved(tab) || dialogOpen() || panelOpen() || before === mark()) return;
  if (tab === 'schedule') await loadShows();
  // In Basic the Videos tab is the sources and the library: the sources are what changes here.
  if (tab === 'library') { drawSources(); return; }
  DRAW[tab]();
}, 3000);
refresh();
