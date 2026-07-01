// Reads a Wordle screenshot: locates filled tiles, classifies their color
// state, and OCRs the letter on each tile. Returns rows of {letters, states}.
//
// Strategy:
//  1. Draw image to a canvas (downscaled if huge) and read pixels.
//  2. Build a mask of "filled tile" pixels (near a known Wordle palette color).
//  3. Connected-components -> square-ish blobs are tiles.
//  4. Cluster tile blobs into rows (by y) and sort columns (by x).
//  5. For each tile, classify color (green/yellow/absent) and OCR the glyph.

// Known palette colors across Wordle themes. [r,g,b, state]
const PALETTE = [
  // Light theme
  [106, 170, 100, 'green'],
  [201, 180, 88, 'yellow'],
  [120, 124, 126, 'absent'],
  // Dark theme
  [83, 141, 78, 'green'],
  [181, 159, 59, 'yellow'],
  [58, 58, 60, 'absent'],
  // High-contrast theme (green->orange, yellow->blue)
  [245, 121, 58, 'green'],
  [133, 192, 249, 'yellow'],
];

function colorDist(r, g, b, p) {
  const dr = r - p[0], dg = g - p[1], db = b - p[2];
  return dr * dr + dg * dg + db * db;
}

// Returns 'green'|'yellow'|'absent'|null for a given average color.
function classifyColor(r, g, b, tol) {
  let best = null, bestD = Infinity;
  for (const p of PALETTE) {
    const d = colorDist(r, g, b, p);
    if (d < bestD) { bestD = d; best = p; }
  }
  if (bestD > tol) return null;
  return best[3];
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// Connected components over a Uint8 mask using a scanline flood fill.
function components(mask, w, h, minArea) {
  const labels = new Int32Array(w * h).fill(0);
  const blobs = [];
  const stack = [];
  let next = 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      if (!mask[idx] || labels[idx]) continue;
      next++;
      let minX = x, maxX = x, minY = y, maxY = y, area = 0;
      stack.length = 0;
      stack.push(idx);
      labels[idx] = next;
      while (stack.length) {
        const cur = stack.pop();
        const cx = cur % w, cy = (cur / w) | 0;
        area++;
        if (cx < minX) minX = cx; if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy; if (cy > maxY) maxY = cy;
        // 4-neighbors
        const nb = [cur - 1, cur + 1, cur - w, cur + w];
        if (cx === 0) nb[0] = -1;
        if (cx === w - 1) nb[1] = -1;
        if (cy === 0) nb[2] = -1;
        if (cy === h - 1) nb[3] = -1;
        for (const n of nb) {
          if (n < 0 || n >= w * h) continue;
          if (mask[n] && !labels[n]) { labels[n] = next; stack.push(n); }
        }
      }
      if (area >= minArea) {
        const bw = maxX - minX + 1, bh = maxY - minY + 1;
        const fill = area / (bw * bh);
        const aspect = bw / bh;
        // Tiles are roughly square and well-filled.
        if (aspect > 0.6 && aspect < 1.6 && fill > 0.6) {
          blobs.push({ minX, maxX, minY, maxY, bw, bh, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 });
        }
      }
    }
  }
  return blobs;
}

// Group blobs into rows by vertical proximity, sort each row left-to-right.
function groupRows(blobs) {
  if (!blobs.length) return [];
  const medianH = blobs.map((b) => b.bh).sort((a, b) => a - b)[blobs.length >> 1];
  const byY = blobs.slice().sort((a, b) => a.cy - b.cy);
  const rows = [];
  let cur = [byY[0]];
  for (let i = 1; i < byY.length; i++) {
    if (Math.abs(byY[i].cy - cur[cur.length - 1].cy) > medianH * 0.6) {
      rows.push(cur); cur = [];
    }
    cur.push(byY[i]);
  }
  rows.push(cur);
  for (const r of rows) r.sort((a, b) => a.cx - b.cx);
  // Keep only plausible 5-tile rows (allow slight over/under, trim to 5).
  return rows.filter((r) => r.length >= 3).map((r) => r.slice(0, 5));
}

// Drop blobs nested inside a larger blob. Enclosed-counter letters (O, R, A, D)
// on a tile seal off a pocket of tile-colored pixels from the tile's border;
// that pocket otherwise registers as a spurious extra tile, inserting a phantom
// column that shifts every letter after it and drops the last one off the row.
function dropNested(blobs) {
  const keep = [];
  const bySize = blobs.slice().sort((a, b) => (b.bw * b.bh) - (a.bw * a.bh));
  for (const b of bySize) {
    const inside = keep.some((k) =>
      b.cx >= k.minX && b.cx <= k.maxX && b.cy >= k.minY && b.cy <= k.maxY);
    if (!inside) keep.push(b);
  }
  return keep;
}

// Extract a tile's white glyph as a small binary bitmap (1 = ink), trimmed to
// its bounding box and scaled to a fixed height.
//
// Wordle letters are white on every theme, so we key on "all channels bright"
// (min channel) rather than luminance; a light-theme yellow tile is bright
// enough to fool a luminance threshold, but its blue channel is low. Trimming
// + fixed scaling lets us line the glyphs up into a row strip below.
const GLYPH_H = 90;    // glyph long-side, in output pixels
const GLYPH_GAP = 40;  // gap between glyphs in a row strip
const GLYPH_PAD = 40;  // white border around the strip

function normalizedGlyph(ctx, blob) {
  const pad = Math.round(blob.bw * 0.12);
  const x = blob.minX + pad, y = blob.minY + pad;
  const w = blob.bw - pad * 2, h = blob.bh - pad * 2;
  if (w <= 0 || h <= 0) return null;
  const src = ctx.getImageData(x, y, w, h).data;

  const bin = new Uint8Array(w * h);
  let minX = w, minY = h, maxX = -1, maxY = -1, count = 0;
  for (let yy = 0; yy < h; yy++) {
    for (let xx = 0; xx < w; xx++) {
      const si = (yy * w + xx) * 4;
      if (Math.min(src[si], src[si + 1], src[si + 2]) > 150) {
        bin[yy * w + xx] = 1; count++;
        if (xx < minX) minX = xx; if (xx > maxX) maxX = xx;
        if (yy < minY) minY = yy; if (yy > maxY) maxY = yy;
      }
    }
  }
  if (count < 6 || maxX < minX) return null; // blank / illegible tile

  const gw = maxX - minX + 1, gh = maxY - minY + 1;
  const s = GLYPH_H / Math.max(gw, gh);
  const dw = Math.max(1, Math.round(gw * s)), dh = Math.max(1, Math.round(gh * s));
  const g = new Uint8Array(dw * dh);
  for (let yy = 0; yy < dh; yy++) {
    for (let xx = 0; xx < dw; xx++) {
      const sx = minX + Math.min(gw - 1, (xx * gw / dw) | 0);
      const sy = minY + Math.min(gh - 1, (yy * gh / dh) | 0);
      if (bin[sy * w + sx]) g[yy * dw + xx] = 1;
    }
  }
  return { g, dw, dh };
}

// Compose a row's glyphs into one white strip (black text) so OCR can read the
// row as a WORD. Per-character OCR (psm 10) is unreliable even on perfectly
// clean glyphs, which drops and confuses letters; reading a whole line (psm 7)
// is dramatically more accurate. Each glyph sits in a fixed-width slot so the
// recognized letters line up with the tiles left-to-right.
function rowStripCanvas(glyphs) {
  const n = glyphs.length;
  const W = GLYPH_PAD * 2 + n * GLYPH_H + (n - 1) * GLYPH_GAP;
  const H = GLYPH_H + GLYPH_PAD * 2;
  const out = document.createElement('canvas');
  out.width = W; out.height = H;
  const octx = out.getContext('2d');
  const od = octx.createImageData(W, H);
  const d = od.data;
  d.fill(255); // white background, opaque
  let slotX = GLYPH_PAD;
  for (const gl of glyphs) {
    if (gl) {
      const offX = slotX + ((GLYPH_H - gl.dw) >> 1);
      const offY = GLYPH_PAD + ((GLYPH_H - gl.dh) >> 1);
      for (let yy = 0; yy < gl.dh; yy++) {
        for (let xx = 0; xx < gl.dw; xx++) {
          if (gl.g[yy * gl.dw + xx]) {
            const di = ((offY + yy) * W + (offX + xx)) * 4;
            d[di] = d[di + 1] = d[di + 2] = 0; // black glyph
          }
        }
      }
    }
    slotX += GLYPH_H + GLYPH_GAP;
  }
  octx.putImageData(od, 0, 0);
  return out;
}

// Average color of a tile's central region, but SKIP the white letter pixels.
// The glyph would otherwise drag a yellow tile's average toward gray and make
// it misclassify as "absent" (gray and green survive the contamination; yellow
// does not). Fall back to the full average if almost everything was skipped.
function tileAvgColor(ctx, blob) {
  const pad = Math.round(blob.bw * 0.28);
  const x = blob.minX + pad, y = blob.minY + pad;
  const w = Math.max(1, blob.bw - pad * 2), h = Math.max(1, blob.bh - pad * 2);
  const img = ctx.getImageData(x, y, w, h).data;
  let r = 0, g = 0, b = 0, n = 0, r2 = 0, g2 = 0, b2 = 0, n2 = 0;
  for (let i = 0; i < img.length; i += 4) {
    const rr = img[i], gg = img[i + 1], bb = img[i + 2];
    r2 += rr; g2 += gg; b2 += bb; n2++;
    if (Math.min(rr, gg, bb) > 150) continue; // white glyph pixel
    r += rr; g += gg; b += bb; n++;
  }
  if (n < 10) return [r2 / n2, g2 / n2, b2 / n2];
  return [r / n, g / n, b / n];
}

// Lazy-load Tesseract from CDN only when an image is actually parsed.
let _tessLoading = null;
function ensureTesseract() {
  if (window.Tesseract) return Promise.resolve();
  if (_tessLoading) return _tessLoading;
  _tessLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load the OCR engine (offline?). You can still enter the board manually.'));
    document.head.appendChild(s);
  });
  return _tessLoading;
}

// One worker, created once and reused across every tile and screenshot.
let _worker = null;
async function getOcrWorker() {
  if (_worker) return _worker;
  await ensureTesseract();
  _worker = await Tesseract.createWorker('eng');
  await _worker.setParameters({
    tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    tessedit_pageseg_mode: '7', // treat each row strip as a single text line
  });
  return _worker;
}

async function parseScreenshot(src, onProgress) {
  onProgress && onProgress('Loading image…');
  const img = await loadImage(src);
  const maxDim = 1400;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const W = Math.round(img.width * scale), H = Math.round(img.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, W, H);
  const data = ctx.getImageData(0, 0, W, H).data;

  onProgress && onProgress('Finding tiles…');
  const mask = new Uint8Array(W * H);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    if (classifyColor(data[i], data[i + 1], data[i + 2], 2200) !== null) mask[p] = 1;
  }
  const minArea = (W * H) * 0.0006; // ignore tiny specks
  const blobs = dropNested(components(mask, W, H, minArea));
  const rows = groupRows(blobs);
  if (!rows.length) return { rows: [], canvas };

  onProgress && onProgress('Starting letter reader…');
  let worker = null;
  try { worker = await getOcrWorker(); }
  catch (e) { onProgress && onProgress(e.message); } // OCR unavailable -> colors only

  const result = [];
  let ri = 0;
  for (const row of rows) {
    ri++;
    const states = [];
    const glyphs = [];
    for (const blob of row) {
      const [r, g, b] = tileAvgColor(ctx, blob);
      states.push(classifyColor(r, g, b, 6000) || 'absent');
      glyphs.push(normalizedGlyph(ctx, blob));
    }
    const letters = new Array(row.length).fill('');
    if (worker) {
      onProgress && onProgress(`Reading row ${ri}/${rows.length}…`);
      try {
        const res = await worker.recognize(rowStripCanvas(glyphs));
        const text = (res.data.text || '').replace(/[^A-Za-z]/g, '').toLowerCase();
        // Only non-blank glyphs contribute ink, so the k-th recognized letter
        // maps to the k-th tile that had a legible glyph.
        const slots = [];
        glyphs.forEach((gl, i) => { if (gl) slots.push(i); });
        for (let k = 0; k < slots.length && k < text.length; k++) {
          letters[slots[k]] = text[k];
        }
      } catch (e) { /* leave letters blank; user can type them in */ }
    }
    // Pad short rows to 5.
    while (letters.length < 5) letters.push('');
    while (states.length < 5) states.push('absent');
    result.push({ letters: letters.slice(0, 5), states: states.slice(0, 5) });
  }
  return { rows: result, canvas };
}

window.WordleVision = { parseScreenshot };
