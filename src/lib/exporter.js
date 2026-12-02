// Turns a plotted piece into the files a visitor downloads.
//
// Color field: the plotted buffer scaled up by a whole number with
//   nearest-neighbour sampling, so the file matches the preview cell for cell.
// Line trace: the worker re-plots the curve at 4096 px; the PDF draws the same
//   segments as vector paths.
// AllRGB: the 4096 px buffer as it is.
//
// "Plate" wraps the artwork in a paper sheet with registration marks and a
// title block that carries the recipe. A plate is a print, so it always uses
// the light paper palette, whatever theme the page is in.

import { fieldExportScale, recipeRows } from './recipe.js';

export const EXPORT_SIZE = 4096;

// Light-theme tokens from global.css. Hairlines are pre-blended onto the paper
// so the canvas and the PDF draw exactly the same color.
const C = {
  paper: '#faf7ef',
  paper2: '#efe9dc',
  ink: '#1f1d17',
  ink2: '#6b6757',
  ink3: '#67634f',
  rule: '#b8b6ae', // rgba(31,29,23,0.30) over --paper
  accent: '#bc3f1c',
  accentStrong: '#9c3013',
};

const MONO = '"IBM Plex Mono", ui-monospace, "SF Mono", Menlo, monospace';
const DISPLAY = 'Fraunces, "Hoefler Text", Georgia, serif';

// ── Artwork ─────────────────────────────────────────────────────

/** Scale an n×n RGBA buffer by an integer factor, nearest neighbour. */
export function upscaleNearest(src, n, factor) {
  if (factor === 1) return new Uint8ClampedArray(src);
  const size = n * factor;
  const out = new Uint8ClampedArray(size * size * 4);
  const s32 = new Uint32Array(src.buffer, src.byteOffset, n * n);
  const o32 = new Uint32Array(out.buffer);
  for (let y = 0; y < n; y++) {
    const rowStart = y * factor * size;
    for (let x = 0; x < n; x++) {
      const v = s32[y * n + x];
      const base = rowStart + x * factor;
      for (let i = 0; i < factor; i++) o32[base + i] = v;
    }
    for (let r = 1; r < factor; r++) o32.copyWithin(rowStart + r * size, rowStart, rowStart + size);
  }
  return out;
}

/** What an export of this recipe will contain, for the copy next to the buttons. */
export function describeExport(recipe, plotSize) {
  if (recipe.renderMode === 'trace') return { kind: 'trace', size: EXPORT_SIZE };
  if (recipe.allRGBMode) return { kind: 'allrgb', size: EXPORT_SIZE };
  const { factor, size } = fieldExportScale(plotSize, EXPORT_SIZE);
  return { kind: 'field', size, factor, plotSize };
}

function runWorker(message, timeoutMs) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new window.Worker('/worker/color-mapper.js');
    } catch (err) {
      reject(new Error('The plotter could not start in this browser.'));
      return;
    }
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('The plotter took too long to re-plot this piece.'));
    }, timeoutMs);
    const finish = (fn, value) => {
      clearTimeout(timer);
      worker.terminate();
      fn(value);
    };
    worker.onerror = (e) => finish(reject, new Error(e.message || 'The plotter stopped with an error.'));
    worker.onmessage = (e) => {
      const d = e.data || {};
      if (d.error) return finish(reject, new Error(d.error));
      if (d.preview || !d.buffer) return; // progress ticks and live frames
      finish(resolve, d);
    };
    worker.postMessage(message);
  });
}

/**
 * Build the artwork pixels for an export from the piece that was plotted:
 * { pixels: Uint8ClampedArray, size, transparent, geometry? }.
 */
export async function buildArtwork(piece, workerMessage, { geometry = false } = {}) {
  const { recipe, buffer, width } = piece;
  if (recipe.renderMode === 'trace') {
    const d = await runWorker({
      ...workerMessage(recipe),
      width: EXPORT_SIZE,
      height: EXPORT_SIZE,
      exportMode: true,
      exactOutputSize: EXPORT_SIZE,
      previewMode: false,
      traceGeometry: geometry,
    }, 120000);
    const pixels = d.buffer instanceof ArrayBuffer ? new Uint8ClampedArray(d.buffer) : d.buffer;
    if (pixels.length !== EXPORT_SIZE * EXPORT_SIZE * 4) throw new Error('The re-plotted line came back the wrong size.');
    return { pixels, size: EXPORT_SIZE, transparent: true, geometry: d.geometry || null };
  }
  if (recipe.allRGBMode) {
    if (width !== EXPORT_SIZE || buffer.length !== EXPORT_SIZE * EXPORT_SIZE * 4) {
      throw new Error('The AllRGB plot is not complete. Plot it again, then export.');
    }
    return { pixels: buffer, size: EXPORT_SIZE, transparent: false };
  }
  if (buffer.length !== width * width * 4) throw new Error('The plotted piece is incomplete. Plot it again, then export.');
  const { factor, size } = fieldExportScale(width, EXPORT_SIZE);
  return { pixels: upscaleNearest(buffer, width, factor), size, transparent: false };
}

// ── Plate layout (plate pixels; the PDF scales the same numbers) ─

const PLATE_W = 4864;
const PLATE_H = Math.round((PLATE_W * 11) / 8.5); // US Letter proportions, so the PDF prints 1:1
const MARGIN = 384;
const ART = 4096;
const COLS = 4;
const ROW_H = 190;

function plateLayout(art, rows) {
  // A field that does not divide 4096 exports a little smaller; centre it in the 4096 frame.
  const inset = (ART - art.size) / 2;
  const artX = MARGIN + inset;
  const artY = MARGIN + inset;
  const artBottom = MARGIN + ART;
  const captionY = artBottom + 140;
  const titleY = captionY + 210;
  const tableY = titleY + 90;
  const colW = ART / COLS;
  const cells = rows.map(([label, value], i) => {
    const col = i % COLS;
    const row = Math.floor(i / COLS);
    const last = i === rows.length - 1;
    const span = last ? COLS - col : 1; // the last cell runs to the end of its row
    return { label, value, x: MARGIN + col * colW, y: tableY + row * ROW_H, w: colW * span, h: ROW_H };
  });
  const tableH = Math.ceil(rows.length / COLS) * ROW_H;
  return { artX, artY, artSize: art.size, frame: { x: MARGIN, y: MARGIN, size: ART }, captionY, titleY, tableY, tableH, cells };
}

/** Registration marks at the four corners of the art frame, like the site's .crop. */
function cropMarks(frame) {
  const leg = 120;
  const t = 12;
  const o = 40; // just outside the frame, on the paper, so they read against any artwork
  const x0 = frame.x - o;
  const y0 = frame.y - o;
  const x1 = frame.x + frame.size + o;
  const y1 = frame.y + frame.size + o;
  return [
    [x0, y0, leg, t], [x0, y0, t, leg],
    [x1 - leg, y0, leg, t], [x1 - t, y0, t, leg],
    [x0, y1 - t, leg, t], [x0, y1 - leg, t, leg],
    [x1 - leg, y1 - t, leg, t], [x1 - t, y1 - leg, t, leg],
  ];
}

export function plateRows(recipe, outputLabel) {
  return [...recipeRows(recipe), ['Author', 'Jonathan R. Reed'], ['Output', outputLabel]];
}

export function figCaption(recipe, art) {
  if (recipe.renderMode === 'trace') return 'Re-plotted at 4096 px from the recipe';
  if (recipe.allRGBMode) return 'Every RGB color, once';
  const factor = art.size / recipe.previewSize;
  return `${recipe.previewSize} px plot, each pixel drawn ${factor} px square`;
}

// ── Canvas (PNG) ────────────────────────────────────────────────

/** Load the faces the plate uses before drawing; falls back quietly after 4 s. */
export async function loadPlateFonts() {
  if (typeof document === 'undefined' || !document.fonts?.load) return;
  const faces = ['400 40px "IBM Plex Mono"', '500 60px "IBM Plex Mono"', '480 176px Fraunces'];
  const loads = Promise.all(faces.map((f) => document.fonts.load(f).catch(() => null)));
  await Promise.race([loads, new Promise((r) => setTimeout(r, 4000))]);
}

function trackedWidth(ctx, text, tracking) {
  let w = 0;
  for (const ch of text) w += ctx.measureText(ch).width + tracking;
  return w - tracking;
}

function drawTracked(ctx, text, x, y, tracking, align = 'left') {
  let cx = align === 'right' ? x - trackedWidth(ctx, text, tracking) : x;
  for (const ch of text) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + tracking;
  }
}

function makeCanvas(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot make a canvas this large. Try Image only.');
  // Some browsers hand back a context for an oversized canvas that silently draws nothing.
  ctx.fillStyle = '#010203';
  ctx.fillRect(w - 1, h - 1, 1, 1);
  const probe = ctx.getImageData(w - 1, h - 1, 1, 1).data;
  if (probe[0] !== 1 || probe[2] !== 3) throw new Error('This browser cannot make a canvas this large. Try Image only.');
  ctx.clearRect(w - 1, h - 1, 1, 1);
  return { canvas, ctx };
}

function artCanvas(art) {
  const { canvas, ctx } = makeCanvas(art.size, art.size);
  ctx.putImageData(new ImageData(art.pixels, art.size, art.size), 0, 0);
  return canvas;
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The browser could not encode the PNG.'))), 'image/png');
  });
}

export async function artworkPNG(art) {
  return canvasBlob(artCanvas(art));
}

export async function platePNG(art, recipe, title) {
  await loadPlateFonts();
  const rows = plateRows(recipe, `${art.size} × ${art.size} PNG`);
  const L = plateLayout(art, rows);
  const { canvas, ctx } = makeCanvas(PLATE_W, PLATE_H);

  ctx.fillStyle = C.paper;
  ctx.fillRect(0, 0, PLATE_W, PLATE_H);

  // Art bed: traces are transparent and sit on the inset paper, like the preview.
  if (art.transparent) {
    ctx.fillStyle = C.paper2;
    ctx.fillRect(L.frame.x, L.frame.y, L.frame.size, L.frame.size);
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(artCanvas(art), L.artX, L.artY);

  ctx.strokeStyle = C.rule;
  ctx.lineWidth = 4;
  ctx.strokeRect(L.frame.x - 2, L.frame.y - 2, L.frame.size + 4, L.frame.size + 4);
  ctx.fillStyle = C.accent;
  for (const [x, y, w, h] of cropMarks(L.frame)) ctx.fillRect(x, y, w, h);

  ctx.textBaseline = 'alphabetic';
  // FIG.01 caption, as under the hero plot
  ctx.font = `500 52px ${MONO}`;
  ctx.fillStyle = C.accentStrong;
  drawTracked(ctx, 'FIG.01', MARGIN, L.captionY, 7);
  const figW = trackedWidth(ctx, 'FIG.01', 7);
  ctx.font = `400 46px ${MONO}`;
  ctx.fillStyle = C.ink2;
  drawTracked(ctx, figCaption(recipe, art).toUpperCase(), MARGIN + figW + 56, L.captionY, 4);

  // Title and colophon
  ctx.font = `480 176px ${DISPLAY}`;
  ctx.fillStyle = C.ink;
  ctx.fillText(title, MARGIN - 6, L.titleY);
  ctx.font = `400 46px ${MONO}`;
  ctx.fillStyle = C.ink3;
  drawTracked(ctx, 'art.jonathanrreed.com', PLATE_W - MARGIN, L.titleY, 2, 'right');

  // Title block
  ctx.strokeStyle = C.rule;
  ctx.lineWidth = 3;
  for (const cell of L.cells) ctx.strokeRect(cell.x, cell.y, cell.w, cell.h);
  ctx.lineWidth = 4;
  ctx.strokeRect(MARGIN, L.tableY, ART, L.tableH);
  for (const cell of L.cells) {
    ctx.font = `400 40px ${MONO}`;
    ctx.fillStyle = C.ink3;
    drawTracked(ctx, cell.label.toUpperCase(), cell.x + 48, cell.y + 72, 6.4);
    let size = 60;
    ctx.font = `500 ${size}px ${MONO}`;
    while (size > 36 && ctx.measureText(cell.value).width > cell.w - 96) {
      size -= 2;
      ctx.font = `500 ${size}px ${MONO}`;
    }
    ctx.fillStyle = C.ink;
    ctx.fillText(cell.value, cell.x + 48, cell.y + 146);
  }

  return canvasBlob(canvas);
}

// ── PDF ─────────────────────────────────────────────────────────

const PT_PER_PX = 612 / PLATE_W; // plate width = 8.5 in

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Embed the site's faces as real text. If a file will not load, fall back to
// the PDF standard faces (Courier for the mono, Times for the title).
async function embedFonts(pdf) {
  const want = [
    ['mono', '/fonts/IBMPlexMono-Regular.ttf', 'courier', 'normal'],
    ['monoMedium', '/fonts/IBMPlexMono-Medium.ttf', 'courier', 'bold'],
    ['display', '/fonts/Fraunces-Display.ttf', 'times', 'normal'],
  ];
  const fonts = {};
  await Promise.all(want.map(async ([role, url, fallback, fallbackStyle]) => {
    fonts[role] = [fallback, fallbackStyle];
    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const file = url.split('/').pop();
      pdf.addFileToVFS(file, toBase64(await res.arrayBuffer()));
      pdf.addFont(file, `aag-${role}`, 'normal');
      fonts[role] = [`aag-${role}`, 'normal'];
    } catch {
      // keep the fallback
    }
  }));
  return fonts;
}

function pdfText(pdf, font, sizePx, color, text, x, y, trackingPx = 0, align = 'left') {
  pdf.setFont(font[0], font[1]);
  pdf.setFontSize(sizePx * PT_PER_PX);
  pdf.setTextColor(color);
  const cs = trackingPx * PT_PER_PX;
  let px = x * PT_PER_PX;
  if (align === 'right') px -= pdf.getTextWidth(text) + cs * (text.length - 1);
  pdf.text(text, px, y * PT_PER_PX, { charSpace: cs, baseline: 'alphabetic' });
}

function hex(n) {
  return n.toString(16).padStart(2, '0');
}

/**
 * Draw the artwork into a square at (x, y, size) in points. Traces become
 * vector segments. Fields go in as a Flate-compressed image: jsPDF only
 * compresses images that arrive as PNG, so hand it the PNG bytes.
 */
async function pdfArtwork(pdf, art, x, y, size) {
  if (art.geometry) {
    const g = art.geometry;
    const k = size / g.width;
    pdf.setLineCap('round');
    pdf.setLineJoin('round');
    pdf.setLineWidth(g.lineWidth * k);
    const s = g.segments;
    const c = g.colors;
    for (let i = 0, j = 0; i < s.length; i += 4, j += 3) {
      pdf.setDrawColor(`#${hex(c[j])}${hex(c[j + 1])}${hex(c[j + 2])}`);
      pdf.line(x + s[i] * k, y + s[i + 1] * k, x + s[i + 2] * k, y + s[i + 3] * k);
    }
    return;
  }
  const png = new Uint8Array(await (await artworkPNG(art)).arrayBuffer());
  pdf.addImage(png, 'PNG', x, y, size, size, 'artwork', 'FAST');
}

async function newPdf() {
  const { jsPDF } = await import('jspdf');
  return new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait', compress: true });
}

export async function artworkPDF(art) {
  const pdf = await newPdf();
  const size = 612 * 0.9;
  await pdfArtwork(pdf, art, (612 - size) / 2, (792 - size) / 2, size);
  return pdf.output('blob');
}

export async function platePDF(art, recipe, title) {
  const pdf = await newPdf();
  const fonts = await embedFonts(pdf);
  const output = art.geometry ? 'Vector PDF' : `${art.size} × ${art.size} PDF`;
  const L = plateLayout(art, plateRows(recipe, output));
  const P = (v) => v * PT_PER_PX;

  pdf.setFillColor(C.paper);
  pdf.rect(0, 0, 612, 792, 'F');
  if (art.transparent) {
    pdf.setFillColor(C.paper2);
    pdf.rect(P(L.frame.x), P(L.frame.y), P(L.frame.size), P(L.frame.size), 'F');
  }
  await pdfArtwork(pdf, art, P(L.artX), P(L.artY), P(L.artSize));

  pdf.setLineCap('butt');
  pdf.setLineJoin('miter');
  pdf.setDrawColor(C.rule);
  pdf.setLineWidth(P(4));
  pdf.rect(P(L.frame.x - 2), P(L.frame.y - 2), P(L.frame.size + 4), P(L.frame.size + 4), 'S');
  pdf.setFillColor(C.accent);
  for (const [x, y, w, h] of cropMarks(L.frame)) pdf.rect(P(x), P(y), P(w), P(h), 'F');

  pdfText(pdf, fonts.monoMedium, 52, C.accentStrong, 'FIG.01', MARGIN, L.captionY, 7);
  pdf.setFont(fonts.monoMedium[0], fonts.monoMedium[1]);
  pdf.setFontSize(52 * PT_PER_PX);
  const figW = pdf.getTextWidth('FIG.01') / PT_PER_PX + 7 * 5;
  pdfText(pdf, fonts.mono, 46, C.ink2, figCaption(recipe, art).toUpperCase(), MARGIN + figW + 56, L.captionY, 4);

  pdfText(pdf, fonts.display, 176, C.ink, title, MARGIN - 6, L.titleY);
  pdfText(pdf, fonts.mono, 46, C.ink3, 'art.jonathanrreed.com', PLATE_W - MARGIN, L.titleY, 2, 'right');

  pdf.setDrawColor(C.rule);
  pdf.setLineWidth(P(3));
  for (const cell of L.cells) pdf.rect(P(cell.x), P(cell.y), P(cell.w), P(cell.h), 'S');
  pdf.setLineWidth(P(4));
  pdf.rect(P(MARGIN), P(L.tableY), P(ART), P(L.tableH), 'S');
  for (const cell of L.cells) {
    pdfText(pdf, fonts.mono, 40, C.ink3, cell.label.toUpperCase(), cell.x + 48, cell.y + 72, 6.4);
    let size = 60;
    pdf.setFont(fonts.monoMedium[0], fonts.monoMedium[1]);
    pdf.setFontSize(size * PT_PER_PX);
    while (size > 36 && pdf.getTextWidth(cell.value) > P(cell.w - 96)) {
      size -= 2;
      pdf.setFontSize(size * PT_PER_PX);
    }
    pdfText(pdf, fonts.monoMedium, size, C.ink, cell.value, cell.x + 48, cell.y + 146);
  }

  pdf.setProperties({ title, author: 'Jonathan R. Reed', creator: 'art.jonathanrreed.com' });
  return pdf.output('blob');
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
