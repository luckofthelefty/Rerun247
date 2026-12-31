// Basic and Advanced: one switch at the top of the page. Basic shows what someone needs to
// get videos playing and a show on the schedule; Advanced shows everything. Nothing is
// drawn differently for it: after a page is drawn, the parts named below are marked `adv`
// and the stylesheet hides them in Basic, so every setting keeps its value either way.
// Also here: the walkthrough that puts a first show on the schedule.

const VIEW_KEY = 'rerun:view';
const viewNow = () => (document.body.dataset.view === 'advanced' ? 'advanced' : 'basic');
const isBasic = () => viewNow() === 'basic';

// What only Advanced shows, by page: whole cards by their title, fields by the start of
// their label, table columns by their heading, and buttons by their words.
const ADVANCED = {
  air: {
    cards: ['Stream and machine', 'Played', 'Log'],
    columns: ['Source'],
  },
  schedule: {
    buttons: ['Series', 'Monthly archives', 'On the schedule'],
  },
  library: {
    columns: ['Plays'],
    buttons: ['Schedule', 'Edit'],
    controls: ['Every source'],
  },
  sources: {
    cards: ['Recordings you already have'],
    columns: ['Kind', 'Last read'],
    buttons: ['Find its playlists', 'Type a path instead'],
  },
  chat: {
    cards: ['Try a command', 'Schedule page', 'Your own commands'],
    fields: ['A banner asked for in chat', 'A pause ends by itself', 'Main channel', 'A line every', 'The line, posted only', 'Warn this long before',
      'The warning, with', 'As it restarts', 'Once it is back'],
    switches: ['Say so in chat when the main channel goes live'],
    columns: ['Who', 'Seconds between uses'],
  },
  settings: {
    cards: ['Title and category', 'Rotation', 'Alerts', 'Clock', 'Restart and downloads'],
    fields: ['Twitch server', 'Encoder', 'With Intel Quick Sync', 'Enhanced Broadcasting', 'Most qualities to send', 'Most bitrate in all', '"Now playing" stays up', 'It comes back every', '"Up next" shows this long', 'Fade to black between videos',
      'Tag color', 'Its accent'],
  },
};
// Help that runs longer than this is for Advanced: Basic keeps the short lines.
const LONG_HELP = 170;
// The words Basic uses for the two tabs it shows as one.
const BASIC_WORDS = [[/^Sources$/, 'Where your videos come from'], [/\bthe (Sources|Library) tab\b/g, 'the Videos tab'], [/^Open Sources$/, 'Open Videos'], [/\bin the Library\b/g, 'on the Videos tab']];

const words = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim();
const starts = (text, list) => list.some((w) => text.startsWith(w));

// The part of the page a card or a field takes up: the column it sits in, when it is the
// only thing there, so nothing is left behind as an empty space.
function slot(el) {
  const up = el.parentElement;
  return up && up.children.length === 1 && /(^|\s)(col(-\w+)*|mb-3)(\s|$)/.test(up.className) && !up.matches('section') ? up : el;
}

function markAdvanced(sec) {
  const rules = ADVANCED[sec.id] || {};
  const mark = (el) => { if (el) el.classList.add('adv'); };
  for (const cardEl of sec.querySelectorAll('.card')) {
    const title = cardEl.querySelector(':scope > .card-header h2');
    if (title && (rules.cards || []).includes(words(title))) mark(slot(cardEl));
  }
  for (const label of sec.querySelectorAll('label.form-label')) {
    if (starts(words(label), rules.fields || [])) mark(label.parentElement);
  }
  for (const label of sec.querySelectorAll('label.form-check-label')) {
    if (starts(words(label), rules.switches || [])) mark(label.closest('[class*="col"]') || label.parentElement);
  }
  for (const tableEl of sec.querySelectorAll('table')) {
    const heads = [...tableEl.querySelectorAll('thead th')];
    heads.forEach((th, i) => {
      if (!(rules.columns || []).includes(words(th))) return;
      mark(th);
      for (const row of tableEl.querySelectorAll('tbody tr')) mark(row.children[i]);
    });
  }
  for (const b of sec.querySelectorAll('button, a.btn, label.btn')) {
    if ((rules.buttons || []).some((w) => words(b) === w || words(b).replace(/\s*\d+$/, '') === w)) mark(b);
  }
  for (const c of sec.querySelectorAll('select')) {
    const first = c.options[0] ? c.options[0].textContent.trim() : '';
    if ((rules.controls || []).includes(first)) mark(c.closest('[class*="col"]') || c);
  }
  for (const help of sec.querySelectorAll('.card .small.text-secondary, .card .form-text')) {
    if (!help.closest('.keep-help') && !help.querySelector('button, a.btn, input') && words(help).length > LONG_HELP) mark(help);
  }
  // A column or a row with nothing left in it goes too, and the one column that is left in
  // a row of the page takes the whole width. Inner parts first, so an emptied column can
  // empty its row.
  const empty = (el) => el.children.length > 0 && [...el.children].every((c) => c.classList.contains('adv'))
    && ![...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim());
  for (const box of [...sec.querySelectorAll('.row, div[class*="col-"], div.mb-3')].reverse()) if (!box.classList.contains('adv') && empty(box)) mark(box);
  for (const row of sec.querySelectorAll('.row')) {
    const left = [...row.children].filter((c) => !c.classList.contains('adv'));
    for (const c of row.children) c.classList.toggle('solo', left.length === 1 && row.children.length > 1 && c === left[0] && /\bcol-lg-\d+/.test(c.className));
  }
}

// Basic calls the Library and Sources tabs one tab, Videos.
function basicWords(sec) {
  const walker = document.createTreeWalker(sec, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    let t = n.nodeValue;
    for (const [from, to] of BASIC_WORDS) t = t.replace(from, to);
    if (t !== n.nodeValue) n.nodeValue = t;
  }
}

// A line at the foot of a page in Basic, when there is more of it in Advanced.
function moreNote(sec) {
  for (const old of sec.querySelectorAll(':scope > .more-note')) old.remove();
  // The Videos tab is two parts of the page in Basic: the line goes under the second.
  if (!isBasic() || sec.id === 'sources' || !sec.querySelector('.adv')) return;
  sec.append(h('div', { class: 'more-note' }, 'This is the basic view. ',
    h('button', { type: 'button', class: 'btn btn-link btn-sm p-0 align-baseline', onclick: () => setView('advanced') }, 'Show everything on this page')));
}

let watcher = null;
function tidy(sec) {
  if (watcher) watcher.disconnect();
  try {
    markAdvanced(sec);
    if (isBasic()) basicWords(sec);
    moreNote(sec);
  } finally { watch(); }
}
function watch() {
  if (!watcher) {
    let due = new Set();
    watcher = new MutationObserver((list) => {
      for (const m of list) { const sec = m.target.closest ? m.target.closest('main > section') : null; if (sec) due.add(sec); }
      const now = due;
      due = new Set();
      for (const sec of now) tidy(sec);
    });
  }
  for (const sec of document.querySelectorAll('main > section')) watcher.observe(sec, { childList: true, subtree: true });
}

function setView(view, remember = true) {
  const next = view === 'advanced' ? 'advanced' : 'basic';
  const changed = document.body.dataset.view !== next;
  document.body.dataset.view = next;
  if (remember) localStorage.setItem(VIEW_KEY, next);
  for (const b of document.querySelectorAll('#view-switch [data-view]')) {
    b.classList.toggle('active', b.dataset.view === next);
    b.setAttribute('aria-pressed', String(b.dataset.view === next));
  }
  $('#tab-library').textContent = next === 'basic' ? 'Videos' : 'Library';
  if (changed && typeof show === 'function' && S) show(tab);
}

// Until someone has chosen: an install that is still being set up starts in Basic, one that
// was already running when this came along keeps showing everything, as it always has.
function startView() {
  const saved = localStorage.getItem(VIEW_KEY);
  if (saved) return setView(saved, false);
  return setView('basic', false);
}
function settleView() {
  if (localStorage.getItem(VIEW_KEY) || !S) return;
  // 'ao:setup' is only ever written while the folder or the stream key is still missing.
  const running = S.settings.hasStreamKey && S.sources.length && localStorage.getItem('ao:setup') !== '1';
  setView(running ? 'advanced' : 'basic');
}

for (const b of document.querySelectorAll('#view-switch [data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
startView();
watch();

// ---------- the walkthrough: a show on the schedule ----------
// Four questions, one at a time: what, which days, what time, and a last look. What it saves
// is an ordinary time on the schedule, the same as the Schedule page's own form makes.
async function scheduleWizard() {
  await loadShows();
  const pickable = shows.filter((x) => x.count > 0);
  const first = !S.schedule.length;
  const STEPS = ['What to show', 'Which days', 'What time', 'Check it'];
  const picked = { show: pickable.length === 1 ? pickable[0] : null, days: new Set(), time: '20:00', episodes: 1 };
  let at = 0;

  const dlg = $('#modal .modal-dialog');
  const modalEl = $('#modal');
  const m = bootstrap.Modal.getOrCreateInstance(modalEl);
  dlg.classList.add('modal-lg', 'wizard');
  modalEl.addEventListener('hidden.bs.modal', () => dlg.classList.remove('modal-lg', 'wizard'), { once: true });
  $('#modal-title').textContent = first ? 'Set up your first schedule' : 'Add a show to the schedule';

  const dayNames = () => [1, 2, 3, 4, 5, 6, 0].filter((d) => picked.days.has(d)).map((d) => DAYS[d].slice(0, 3));
  const daysText = () => (picked.days.size === 7 ? 'Every day' : dayNames().join(', '));
  const summary = () => dots(picked.show ? showLabel(picked.show) : 'nothing picked yet', picked.days.size ? daysText() : 'days not set yet', at >= 2 ? hourMinute(picked.time) : 'time not set yet');

  const body = $('#modal-body');
  const foot = $('#modal-foot');
  const ready = () => (at === 0 ? !!picked.show : at === 1 ? picked.days.size > 0 : at === 2 ? /^\d\d:\d\d$/.test(picked.time) : true);

  function draw() {
    const head = h('div', { class: 'wizard-steps' },
      h('span', { class: 'text-secondary small' }, `Step ${at + 1} of ${STEPS.length}`),
      h('ol', {}, STEPS.map((name, i) => h('li', { class: i === at ? 'now' : i < at ? 'done' : '' }, h('span', { class: 'dot' }), name))));
    let part;
    if (at === 0) {
      part = [h('h3', {}, 'What do you want to show?'),
        h('p', { class: 'text-secondary' }, pickable.length ? 'A show is a folder or a playlist. Its videos play in order, one after the other, and it remembers where it stopped.' : 'There are no videos yet. Add a folder of videos first, then come back here.'),
        pickable.length ? h('div', { class: 'list-group wizard-list' }, pickable.map((x) => h('button', { type: 'button', class: `list-group-item list-group-item-action d-flex justify-content-between align-items-center gap-3${picked.show && picked.show.id === x.id ? ' active' : ''}`,
          onclick: () => { picked.show = x; picked.episodes = 1; draw(); } },
        h('span', { class: 'clip' }, showLabel(x)), h('span', { class: 'small text-nowrap' }, dots(episodesText(x.count), hoursOf(x.seconds))))))
          : h('a', { class: 'btn btn-primary', href: isBasic() ? '#library' : '#sources', onclick: () => m.hide() }, 'Add videos')];
    } else if (at === 1) {
      const chip = (d) => h('button', { type: 'button', class: `btn day-big${picked.days.has(d) ? ' btn-primary' : ' btn-plain'}`, 'aria-pressed': String(picked.days.has(d)),
        onclick: () => { if (picked.days.has(d)) picked.days.delete(d); else picked.days.add(d); draw(); } }, DAYS[d].slice(0, 3));
      const quick = (label, list) => h('button', { type: 'button', class: 'btn btn-link btn-sm p-0', onclick: () => { picked.days = new Set(list); draw(); } }, label);
      part = [h('h3', {}, 'Which days?'),
        h('p', { class: 'text-secondary' }, 'Pick the days this show is on. The rest of the time is filled with videos picked at random.'),
        h('div', { class: 'day-grid' }, [1, 2, 3, 4, 5, 6, 0].map(chip)),
        h('div', { class: 'd-flex gap-4 mt-3' }, quick('Every day', [0, 1, 2, 3, 4, 5, 6]), quick('Weekdays', [1, 2, 3, 4, 5]), quick('Weekends', [6, 0]))];
    } else if (at === 2) {
      const time = input({ type: 'time', value: picked.time, class: 'form-control form-control-lg wizard-time', 'aria-label': 'Start time' });
      time.addEventListener('input', () => { picked.time = time.value; strip.textContent = summary(); next.disabled = !ready(); });
      const many = picked.show && picked.show.count > 1;
      const count = select([[1, 'One video each time'], [2, 'Two videos each time'], [3, 'Three videos each time'], [0, 'The whole show, start to finish']], picked.episodes, { 'aria-label': 'How much each time' });
      count.addEventListener('change', () => { picked.episodes = Number(count.value); });
      part = [h('h3', {}, 'What time does it start?'),
        h('p', { class: 'text-secondary' }, `Times go by the clock of this ${window.desktop ? 'PC' : 'machine'}${S.zone ? ` (${zoneText(S.zone)}, where it is ${timeIn(S.zone)} now)` : ''}.`),
        time,
        many ? [h('h3', { class: 'mt-4' }, 'How much each time?'), count] : null];
    } else {
      const n = picked.episodes;
      const what = n === 0 ? 'the whole show' : n === 1 ? 'one video' : `${n} videos`;
      part = [h('h3', {}, 'Does this look right?'),
        h('ul', { class: 'wizard-check' },
          h('li', {}, h('strong', {}, showLabel(picked.show)), ` plays ${picked.days.size === 7 ? 'every day' : `on ${dayNames().join(', ')}`} at ${hourMinute(picked.time)}, ${what} each time.`),
          picked.show.next ? h('li', {}, 'It starts with: ', picked.show.next.title) : null,
          h('li', {}, 'Each time it carries on from where it stopped, and starts over after the last video.'),
          h('li', {}, picked.show.count >= S.counts.playable ? 'This show is all of your videos, so they also fill the rest of the time, picked at random.' : 'Before and after it, your other videos play, picked at random.'))];
    }
    const strip = h('div', { class: 'summary mt-4 mb-0 small text-secondary' }, summary());
    fill(body, head, part, at < 3 ? strip : null);
    const next = btn(at === 3 ? 'Put it on the schedule' : 'Next', () => (at === 3 ? save() : (at += 1, draw())), 'btn-primary');
    next.disabled = !ready();
    fill(foot,
      at > 0 ? btn('Back', () => { at -= 1; draw(); }) : null,
      h('span', { class: 'ms-auto' }),
      h('button', { type: 'button', class: 'btn btn-link text-secondary', onclick: () => m.hide() }, 'Cancel'),
      next);
  }

  async function save() {
    const every = picked.days.size === 7;
    const list = every ? [nextAt(picked.time)] : [...picked.days].map((d) => nextAt(picked.time, d));
    try {
      for (const t of list) await api('/api/schedule', { source: picked.show.id, at: t, repeat: every ? 'daily' : 'weekly', mode: 'cut', episodes: picked.episodes });
    } catch (e) { toast(e.message, true); return; }
    m.hide();
    toast('It is on the schedule.');
    await refresh();
    if (tab === 'schedule') { await loadShows(); drawSchedule(); } else location.hash = '#schedule';
  }

  draw();
  m.show();
}
