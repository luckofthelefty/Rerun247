// Makes every picture of the logo the app uses, from the one drawing in art/logo.png:
//   desktop/icon.png        the Windows app's icon (window, tray, installer), as drawn
//   public/mark/logo.png    the tab icon of the control page, as drawn
//   public/mark/*.png       the logo's four parts as shapes with no color of their own
//                           (disc, ring, shadow, figure), which the page fills with the
//                           colors of the appearance in use (.logo in style.css)
// Nothing is redrawn here. The ring is found by its radius, and the figure (the arrow and
// "24/7") and its shadow by how far each point's color is from the disc's.
//   node scripts/make-mark.mjs [another 8-bit RGBA PNG, square, the logo to its edges]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { inflateSync, deflateSync, crc32 } from 'node:zlib';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(process.argv[2] || resolve(root, 'art/logo.png'));

function readPng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8;
  let head = null;
  const parts = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') head = data;
    if (type === 'IDAT') parts.push(data);
    if (type === 'IEND') break;
    pos += 12 + len;
  }
  const w = head.readUInt32BE(0);
  const h = head.readUInt32BE(4);
  if (head[8] !== 8 || head[9] !== 6 || head[12] !== 0) throw new Error('the logo has to be an 8-bit RGBA PNG that is not interlaced');
  if (w !== h) throw new Error('the logo has to be square');
  const raw = inflateSync(Buffer.concat(parts));
  const stride = w * 4;
  const px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = y * (stride + 1) + 1;
    const o = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= 4 ? px[o + x - 4] : 0;
      const b = y > 0 ? px[o - stride + x] : 0;
      const c = x >= 4 && y > 0 ? px[o - stride + x - 4] : 0;
      let v = raw[line + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[o + x] = v & 255;
    }
  }
  return { n: w, px };
}

function writePng(file, n, px) {
  const stride = n * 4;
  const raw = Buffer.alloc((stride + 1) * n);
  for (let y = 0; y < n; y += 1) Buffer.from(px.buffer, px.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(n, 0);
  head.writeUInt32BE(n, 4);
  head[8] = 8;
  head[9] = 6;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]));
}

// One channel made smaller, each new point the average of the area it covers.
function shrink(src, n, t) {
  const s = n / t;
  const mid = new Float32Array(t * n);
  for (let x = 0; x < t; x += 1) {
    const from = x * s;
    const to = (x + 1) * s;
    for (let i = Math.floor(from); i < Math.ceil(to) && i < n; i += 1) {
      const weight = Math.min(i + 1, to) - Math.max(i, from);
      for (let y = 0; y < n; y += 1) mid[y * t + x] += src[y * n + i] * weight;
    }
  }
  const out = new Float32Array(t * t);
  for (let y = 0; y < t; y += 1) {
    const from = y * s;
    const to = (y + 1) * s;
    for (let i = Math.floor(from); i < Math.ceil(to) && i < n; i += 1) {
      const weight = Math.min(i + 1, to) - Math.max(i, from);
      for (let x = 0; x < t; x += 1) out[y * t + x] += mid[i * t + x] * weight;
    }
  }
  for (let i = 0; i < out.length; i += 1) out[i] /= s * s;
  return out;
}

const byte = (v) => Math.max(0, Math.min(255, Math.round(v)));
const unit = (v) => Math.max(0, Math.min(1, v));

// The logo as drawn, at another size.
function picture(n, px, t) {
  const planes = [0, 1, 2, 3].map(() => new Float32Array(n * n));
  for (let i = 0; i < n * n; i += 1) {
    const a = px[i * 4 + 3] / 255;
    planes[0][i] = px[i * 4] * a;
    planes[1][i] = px[i * 4 + 1] * a;
    planes[2][i] = px[i * 4 + 2] * a;
    planes[3][i] = a;
  }
  const [r, g, b, a] = planes.map((p) => shrink(p, n, t));
  const out = new Uint8Array(t * t * 4);
  for (let i = 0; i < t * t; i += 1) {
    const alpha = a[i];
    out[i * 4] = alpha ? byte(r[i] / alpha) : 0;
    out[i * 4 + 1] = alpha ? byte(g[i] / alpha) : 0;
    out[i * 4 + 2] = alpha ? byte(b[i] / alpha) : 0;
    out[i * 4 + 3] = byte(alpha * 255);
  }
  return out;
}

// One part of the logo as a shape: white, with the part's cover as how solid it is.
function shape(cover, n, t) {
  const small = shrink(cover, n, t);
  const out = new Uint8Array(t * t * 4).fill(255);
  for (let i = 0; i < t * t; i += 1) out[i * 4 + 3] = byte(small[i] * 255);
  return out;
}

const { n, px } = readPng(readFileSync(source));
const at = (x, y) => { const i = (y * n + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };
const mid = (n - 1) / 2;
const centre = Math.floor(n / 2);

// How wide the black ring is, measured in from all four sides: it ends where blue begins.
const ringWidths = [
  (i) => at(centre, i), (i) => at(centre, n - 1 - i), (i) => at(i, centre), (i) => at(n - 1 - i, centre),
].map((read) => { let i = 0; while (i < n / 2 && read(i)[2] < 120) i += 1; return i; });
const ringWidth = ringWidths.reduce((a, b) => a + b, 0) / 4;
const inner = n / 2 - ringWidth;

// The three colors inside the ring are the three it has most of. By how green they are:
// the shadow is the least, the disc is in between, and the figure is the most.
const counts = new Map();
for (let y = 0; y < n; y += 4) {
  for (let x = 0; x < n; x += 4) {
    if (Math.hypot(x - mid, y - mid) > inner - 4) continue;
    const [r, g, b] = at(x, y);
    const key = (r << 16) | (g << 8) | b;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
}
const [shadowColor, discColor, figureColor] = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3)
  .map(([key]) => [key >> 16, (key >> 8) & 255, key & 255]).sort((a, b) => a[1] - b[1]);

const disc = new Float32Array(n * n);
const ring = new Float32Array(n * n);
const figure = new Float32Array(n * n);
const shadow = new Float32Array(n * n);
for (let y = 0; y < n; y += 1) {
  for (let x = 0; x < n; x += 1) {
    const i = y * n + x;
    const d = Math.hypot(x - mid, y - mid);
    const [, g, b, a] = at(x, y);
    ring[i] = (a / 255) * unit(d - inner + 0.5);
    disc[i] = unit(inner + ringWidth / 2 - d); // to the middle of the ring, so no gap shows between them at any size
    const inside = unit(inner - 2 - d); // and nothing of the ring's edge is taken for a shadow
    figure[i] = inside * unit((g - discColor[1]) / (figureColor[1] - discColor[1]));
    shadow[i] = inside * (1 - figure[i]) * unit((discColor[2] - b) / (discColor[2] - shadowColor[2]));
  }
}

const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
console.log(`logo ${n} px, ring ${ringWidth} px wide (measured ${ringWidths.join(', ')})`);
console.log(`disc ${hex(discColor)}, figure ${hex(figureColor)}, shadow ${hex(shadowColor)}`);

writePng(resolve(root, 'desktop/icon.png'), 512, picture(n, px, 512));
writePng(resolve(root, 'public/mark/logo.png'), 192, picture(n, px, 192));
for (const [name, cover] of [['disc', disc], ['ring', ring], ['shadow', shadow], ['figure', figure]]) {
  writePng(resolve(root, `public/mark/${name}.png`), 192, shape(cover, n, 192));
}
console.log('wrote desktop/icon.png, public/mark/logo.png and the four shapes in public/mark');
