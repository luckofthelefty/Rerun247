// The two small pages the app shows by itself, before the service's own page is up: a
// notice with an optional progress bar. Nothing in them is loaded from anywhere.
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function noticePage(title, text, { bar = false } = {}) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Rerun 24/7</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
  html, body { height: 100%; margin: 0; }
  :root { --page: #f6f4ef; --ink: #191917; --muted: #64625c; --line: #d8d5cb; --track: #ffffff; }
  @media (prefers-color-scheme: dark) { :root { --page: #1a1917; --ink: #ece9e1; --muted: #a3a097; --line: #37352f; --track: #121110; } }
  body { display: flex; align-items: center; justify-content: center; background: var(--page); color: var(--ink); font: 14px/1.5 "Segoe UI Variable Text", "Segoe UI", system-ui, Arial, sans-serif; }
  main { width: min(30rem, 86vw); }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
  p { margin: 0 0 16px; color: var(--muted); }
  .track { height: 8px; border-radius: 2px; background: var(--track); border: 1px solid var(--line); overflow: hidden; }
  .fill { height: 100%; width: 0; background: var(--ink); }
  .pct { margin-top: 8px; color: var(--muted); font-variant-numeric: tabular-nums; }
</style></head><body><main>
  <h1 id="title">${esc(title)}</h1>
  <p id="text">${esc(text)}</p>
  ${bar ? '<div class="track"><div class="fill" id="fill"></div></div><div class="pct" id="pct"></div>' : ''}
</main><script>
  window.setProgress = (part, words) => {
    const fill = document.getElementById('fill');
    if (fill) fill.style.width = Math.round(part * 100) + '%';
    const pct = document.getElementById('pct');
    if (pct) pct.textContent = words || '';
  };
  window.setText = (title, text) => { document.getElementById('title').textContent = title; document.getElementById('text').textContent = text; };
</script></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

module.exports = { noticePage };
