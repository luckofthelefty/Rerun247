// How the page looks on this device: light or dark, high contrast, and the font. Kept in
// this browser, not with the stream's settings, since it is about the person's eyes and
// their screen. Until someone chooses, light or dark and the contrast go by the system's
// own settings. Loaded in the head, so the page is never drawn the wrong way first.
(() => {
  const KEYS = { theme: 'rerun:theme', contrast: 'rerun:contrast', font: 'rerun:font' };
  const CHOICES = { theme: ['light', 'dark'], contrast: ['high', 'normal'], font: ['opendyslexic', 'atkinson', 'lexend'] };
  const REST = { theme: 'system', contrast: 'system', font: 'standard' };
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  const more = window.matchMedia('(prefers-contrast: more)');
  const saved = (key) => { let v = null; try { v = localStorage.getItem(KEYS[key]); } catch { /* no storage: the system's settings */ } return CHOICES[key].includes(v) ? v : REST[key]; };
  // What was chosen, and what that comes to right now.
  const get = () => ({ theme: saved('theme'), contrast: saved('contrast'), font: saved('font') });
  const now = () => {
    const c = get();
    return { theme: c.theme === 'system' ? (dark.matches ? 'dark' : 'light') : c.theme, contrast: c.contrast === 'system' ? (more.matches ? 'high' : 'normal') : c.contrast, font: c.font };
  };
  function apply() {
    const n = now();
    const root = document.documentElement;
    root.dataset.bsTheme = n.theme;
    if (n.contrast === 'high') root.dataset.contrast = 'high'; else delete root.dataset.contrast;
    if (n.font === 'standard') delete root.dataset.font; else root.dataset.font = n.font;
    const button = document.getElementById('theme');
    if (!button) return;
    const to = n.theme === 'dark' ? 'light' : 'dark';
    button.title = `Switch to ${to} mode`;
    button.setAttribute('aria-label', button.title);
    button.firstElementChild.className = `bi bi-${n.theme === 'dark' ? 'sun' : 'moon'}`;
  }
  function set(key, value) {
    if (!KEYS[key]) return;
    try { if (CHOICES[key].includes(value)) localStorage.setItem(KEYS[key], value); else localStorage.removeItem(KEYS[key]); } catch { /* it holds for this visit */ }
    apply();
    document.dispatchEvent(new CustomEvent('lookchange'));
  }
  window.look = { get, now, set };
  apply();
  dark.addEventListener('change', apply);
  more.addEventListener('change', apply);
  // Another window of the same page (the app and a browser tab) follows along.
  window.addEventListener('storage', (e) => { if (Object.values(KEYS).includes(e.key)) { apply(); document.dispatchEvent(new CustomEvent('lookchange')); } });
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.getElementById('theme').addEventListener('click', () => set('theme', now().theme === 'dark' ? 'light' : 'dark'));
  });
})();
