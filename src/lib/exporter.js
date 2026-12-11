// Turns a plotted piece into the files a visitor downloads.
//
// Color field: the plotted buffer scaled up by a whole number with
//   nearest-neighbour sampling, so the file matches the preview cell for cell.
// Line trace: the worker re-plots the curve at 4096 px for the PNG; the PDF
//   asks only for the curve's segments and draws them as vector paths.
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

/** The error an export ends with when the visitor has left the generator. */
export class ExportCancelled extends Error {
  constructor() {
    super('The export was cancelled.');
    this.name = 'ExportCancelled';
  }
}

function runWorker(message, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ExportCancelled());
      return;
    }
    let worker;
    try {
      worker = new window.Worker('/worker/color-mapper.js');
    } catch (err) {
      reject(new Error('The plotter could not start in this browser.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      reject(new Error('The plotter took too long to re-plot this piece.'));
    }, timeoutMs);
    const finish = (fn, value) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      fn(value);
    };
    // Leaving the generator stops the re-plot instead of letting it run on.
    const onAbort = () => finish(reject, new ExportCancelled());
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onerror = (e) => finish(reject, new Error(e.message || 'The plotter stopped with an error.'));
    worker.onmessage = (e) => {
      const d = e.data || {};
      if (d.error) return finish(reject, new Error(d.error));
      if (d.preview || !(d.buffer || d.geometry)) return; // progress ticks and live frames
      finish(resolve, d);
    };
    worker.postMessage(message);
  });
}

/**
 * Build the artwork pixels for an export from the piece that was plotted:
 * { pixels: Uint8ClampedArray, size, transparent, geometry? }.
 */
export async function buildArtwork(piece, workerMessage, { geometryOnly = false, signal } = {}) {
  const { recipe, buffer, width } = piece;
  if (recipe.renderMode === 'trace') {
    const d = await runWorker({
      ...workerMessage(recipe),
      width: EXPORT_SIZE,
      height: EXPORT_SIZE,
      exportMode: true,
      exactOutputSize: EXPORT_SIZE,
      previewMode: false,
      traceGeometryOnly: geometryOnly,
    }, 120000, signal);
    if (geometryOnly) {
      if (!d.geometry || !d.geometry.segments?.length) throw new Error('The plotter returned no line to draw.');
      return { pixels: null, size: EXPORT_SIZE, transparent: true, geometry: d.geometry };
    }
    const pixels = d.buffer instanceof ArrayBuffer ? new Uint8ClampedArray(d.buffer) : d.buffer;
    if (pixels.length !== EXPORT_SIZE * EXPORT_SIZE * 4) throw new Error('The re-plotted line came back the wrong size.');
    return { pixels, size: EXPORT_SIZE, transparent: true, geometry: null };
  }
  if (recipe.allRGBMode) {
    if (width !== EXPORT_SIZE || buffer.length !== EXPORT_SIZE * EXPORT_SIZE * 4) {
      throw new Error('The AllRGB plot is not complete. Plot it again, then export.');
    }
    return { pixels: buffer, size: EXPORT_SIZE, transparent: false };
  }
  if (buffer.length !== width * width * 4) throw new Error('The plotted piece is incomplete. Plot it again, then export.');
  const { factor, size } = fieldExportScale(width, EXPORT_SIZE);
  // Keep the small plotted buffer and scale via nearest-neighbor drawImage on
  // the export canvas to avoid a 67 MB main-thread upscale allocation.
  return { pixels: null, srcPixels: buffer, srcSize: width, factor, size, transparent: false };
}

// ── Plate layout (plate pixels; the PDF scales the same numbers) ─

const PLATE_W = 4864;
const PLATE_H = Math.round((PLATE_W * 11) / 8.5); // US Letter proportions, so the PDF prints 1:1
const MARGIN = 384;
const ART = 4096;
const COLS = 4;
const ROW_H = 200;
// Type sizes in plate pixels (the PDF prints the sheet 8.5 in wide, so 50 px is
// about 6.3 pt): labels and the colophon stay legible on a printed page.
const T = { fig: 56, caption: 52, title: 176, label: 50, value: 66, valueMin: 40, colophon: 48 };
// The colophon sits on the bottom margin whatever the length of the title
// block, so a short block leaves an even margin, not a stray band.
const COLOPHON_Y = PLATE_H - 240;
const LABEL_Y = 76; // baselines inside a title-block cell
const VALUE_Y = 160;

function plateLayout(art, rows) {
  // A field that does not divide 4096 exports a little smaller; centre it in the 4096 frame.
  const inset = (ART - art.size) / 2;
  const artX = MARGIN + inset;
  const artY = MARGIN + inset;
  const artBottom = MARGIN + ART;
  const captionY = artBottom + 150;
  const titleY = captionY + 200;
  const tableY = titleY + 80;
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

// The last cell names the artwork itself (not the sheet around it).
export function plateRows(recipe, artworkLabel) {
  return [...recipeRows(recipe), ['Author', 'Jonathan R. Reed'], ['Artwork', artworkLabel]];
}

const COLOPHON = 'art.jonathanrreed.com';
const COLOPHON_NOTE = 'Regenerates exactly from this recipe';

export function figCaption(recipe, art) {
  if (recipe.renderMode === 'trace') {
    return art.geometry ? 'Drawn as vector paths from the recipe' : 'Re-plotted at 4096 px from the recipe';
  }
  if (recipe.allRGBMode) return 'Every RGB color, once';
  const factor = art.size / recipe.previewSize;
  return `${recipe.previewSize} px plot, each pixel drawn ${factor} px square`;
}

/** Load the faces the plate uses before drawing; falls back quietly after 4 s. */
export async function loadPlateFonts() {
  if (typeof document === 'undefined' || !document.fonts?.load) return;
  const faces = ['400 50px "IBM Plex Mono"', '500 66px "IBM Plex Mono"', '480 176px Fraunces'];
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

function makeCanvas(w, h, tooLarge) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(tooLarge);
  // Some browsers hand back a context for an oversized canvas that silently draws nothing.
  ctx.fillStyle = '#010203';
  ctx.fillRect(w - 1, h - 1, 1, 1);
  const probe = ctx.getImageData(w - 1, h - 1, 1, 1).data;
  if (probe[0] !== 1 || probe[2] !== 3) {
    releaseCanvas(canvas);
    throw new Error(tooLarge);
  }
  ctx.clearRect(w - 1, h - 1, 1, 1);
  return { canvas, ctx };
}

// Give a large canvas's memory back now instead of whenever it is collected.
function releaseCanvas(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

const SHEET_TOO_LARGE = 'This browser cannot make a canvas as large as the plate sheet. The PDF plate and the Image only PNG still work here.';

function drawNearestScaled(ctx, srcPixels, srcSize, dstX, dstY, dstSize) {
  const srcCanvas = document.createElement('canvas');
  try {
    srcCanvas.width = srcSize;
    srcCanvas.height = srcSize;
    srcCanvas.getContext('2d').putImageData(new ImageData(srcPixels, srcSize, srcSize), 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(srcCanvas, dstX, dstY, dstSize, dstSize);
  } finally {
    releaseCanvas(srcCanvas);
  }
}

function artCanvas(art) {
  const { canvas, ctx } = makeCanvas(art.size, art.size, `This browser cannot make a ${art.size} px canvas, so it cannot encode the artwork as an image.`);
  if (art.srcPixels && art.srcSize) {
    drawNearestScaled(ctx, art.srcPixels, art.srcSize, 0, 0, art.size);
  } else {
    ctx.putImageData(new ImageData(art.pixels, art.size, art.size), 0, 0);
  }
  return canvas;
}

function canvasBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The browser could not encode the PNG.'))), 'image/png');
  });
}

export async function artworkPNG(art) {
  const canvas = artCanvas(art);
  try {
    return await canvasBlob(canvas);
  } finally {
    releaseCanvas(canvas);
  }
}

export async function platePNG(art, recipe, title) {
  await loadPlateFonts();
  const rows = plateRows(recipe, `${art.size} × ${art.size} px`);
  const L = plateLayout(art, rows);
  const { canvas, ctx } = makeCanvas(PLATE_W, PLATE_H, SHEET_TOO_LARGE);

  ctx.fillStyle = C.paper;
  ctx.fillRect(0, 0, PLATE_W, PLATE_H);

  if (art.transparent) {
    // Art bed: traces are transparent and sit on the inset paper, like the
    // preview, so they are composited through a canvas released right after.
    ctx.fillStyle = C.paper2;
    ctx.fillRect(L.frame.x, L.frame.y, L.frame.size, L.frame.size);
    const layer = artCanvas(art);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(layer, L.artX, L.artY);
    releaseCanvas(layer);
  } else if (art.srcPixels && art.srcSize) {
    // Opaque color-field artwork scales straight from its small plot into the sheet.
    drawNearestScaled(ctx, art.srcPixels, art.srcSize, L.artX, L.artY, L.artSize);
  } else {
    // Opaque 4096 px artwork (AllRGB) goes straight into the sheet: no second 4096 px canvas.
    ctx.putImageData(new ImageData(art.pixels, art.size, art.size), L.artX, L.artY);
  }
  // The sheet holds the pixels now; let any large raster buffer go before encoding.
  art.pixels = null;

  ctx.strokeStyle = C.rule;
  ctx.lineWidth = 4;
  ctx.strokeRect(L.frame.x - 2, L.frame.y - 2, L.frame.size + 4, L.frame.size + 4);
  ctx.fillStyle = C.accent;
  for (const [x, y, w, h] of cropMarks(L.frame)) ctx.fillRect(x, y, w, h);

  ctx.textBaseline = 'alphabetic';
  ctx.font = `500 ${T.fig}px ${MONO}`;
  ctx.fillStyle = C.accentStrong;
  drawTracked(ctx, 'FIG.01', MARGIN, L.captionY, 7);
  const figW = trackedWidth(ctx, 'FIG.01', 7);
  ctx.font = `400 ${T.caption}px ${MONO}`;
  ctx.fillStyle = C.ink2;
  drawTracked(ctx, figCaption(recipe, art).toUpperCase(), MARGIN + figW + 56, L.captionY, 4);

  ctx.font = `480 ${T.title}px ${DISPLAY}`;
  ctx.fillStyle = C.ink;
  ctx.fillText(title, MARGIN - 6, L.titleY);

  ctx.font = `400 ${T.colophon}px ${MONO}`;
  ctx.fillStyle = C.ink3;
  drawTracked(ctx, COLOPHON, MARGIN, COLOPHON_Y, 2);
  drawTracked(ctx, COLOPHON_NOTE.toUpperCase(), PLATE_W - MARGIN, COLOPHON_Y, 5, 'right');

  ctx.strokeStyle = C.rule;
  ctx.lineWidth = 3;
  for (const cell of L.cells) ctx.strokeRect(cell.x, cell.y, cell.w, cell.h);
  ctx.lineWidth = 4;
  ctx.strokeRect(MARGIN, L.tableY, ART, L.tableH);
  for (const cell of L.cells) {
    ctx.font = `400 ${T.label}px ${MONO}`;
    ctx.fillStyle = C.ink3;
    drawTracked(ctx, cell.label.toUpperCase(), cell.x + 48, cell.y + LABEL_Y, 6.4);
    let size = T.value;
    ctx.font = `500 ${size}px ${MONO}`;
    while (size > T.valueMin && ctx.measureText(cell.value).width > cell.w - 96) {
      size -= 2;
      ctx.font = `500 ${size}px ${MONO}`;
    }
    ctx.fillStyle = C.ink;
    ctx.fillText(cell.value, cell.x + 48, cell.y + VALUE_Y);
  }

  try {
    return await canvasBlob(canvas);
  } finally {
    releaseCanvas(canvas);
  }
}

const PT_PER_PX = 612 / PLATE_W; // plate width = 8.5 in

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const FONT_DEADLINE_MS = 4000;
const fontBase64Cache = new Map();

// Fetch and base64-encode a font file once per session, with a deadline.
async function fetchFontBase64(url) {
  if (fontBase64Cache.has(url)) return fontBase64Cache.get(url);
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ctrl?.abort();
      reject(new Error('font timed out'));
    }, FONT_DEADLINE_MS);
  });
  const load = (async () => {
    const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
    if (!res.ok) throw new Error(`font ${res.status}`);
    const b64 = toBase64(await res.arrayBuffer());
    fontBase64Cache.set(url, b64);
    return b64;
  })();
  load.catch(() => {}); // the deadline may win; do not leave a stray rejection
  try {
    return await Promise.race([load, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// Embed the site's faces as real text. If a file will not load in time, fall
// back to the PDF standard faces (Courier for the mono, Times for the title).
// The title face is Fraunces instanced at a 24 pt optical size (weight 480):
// the title prints at about 22 pt, where the display cut's hairlines vanish.
async function embedFonts(pdf) {
  const want = [
    ['mono', '/fonts/IBMPlexMono-Regular.ttf', 'courier', 'normal'],
    ['monoMedium', '/fonts/IBMPlexMono-Medium.ttf', 'courier', 'bold'],
    ['display', '/fonts/Fraunces-Print.ttf', 'times', 'normal'],
  ];
  const fonts = {};
  await Promise.all(want.map(async ([role, url, fallback, fallbackStyle]) => {
    fonts[role] = [fallback, fallbackStyle];
    try {
      const b64 = await fetchFontBase64(url);
      const file = url.split('/').pop();
      pdf.addFileToVFS(file, b64);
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

async function encodeArtworkPngBytes(art) {
  const png = new Uint8Array(await (await artworkPNG(art)).arrayBuffer());
  art.pixels = null; // encoded; the PDF keeps the compressed copy
  return png;
}

/**
 * Draw the artwork into a square at (x, y, size) in points. Traces become
 * vector segments. Fields go in as a Flate-compressed image: jsPDF only
 * compresses images that arrive as PNG, so hand it the PNG bytes.
 */
async function pdfArtwork(pdf, art, x, y, size, preEncodedPng = null) {
  if (art.geometry) {
    const g = art.geometry;
    const k = size / g.width;
    pdf.setLineCap('round');
    pdf.setLineJoin('round');
    pdf.setLineWidth(g.lineWidth * k);
    const s = g.segments;
    const c = g.colors;
    let lastR = -1, lastG = -1, lastB = -1;
    for (let i = 0, j = 0; i < s.length; i += 4, j += 3) {
      const r = c[j], gr = c[j + 1], b = c[j + 2];
      if (r !== lastR || gr !== lastG || b !== lastB) {
        pdf.setDrawColor(r, gr, b);
        lastR = r; lastG = gr; lastB = b;
      }
      pdf.line(x + s[i] * k, y + s[i + 1] * k, x + s[i + 2] * k, y + s[i + 3] * k);
    }
    return;
  }
  const png = preEncodedPng || await encodeArtworkPngBytes(art);
  pdf.addImage(png, 'PNG', x, y, size, size, 'artwork', 'FAST');
}

async function newPdf() {
  const { jsPDF } = await import('jspdf');
  return new jsPDF({ unit: 'pt', format: 'letter', orientation: 'portrait', compress: true });
}

export async function artworkPDF(art) {
  const [pdf, png] = await Promise.all([
    newPdf(),
    art.geometry ? Promise.resolve(null) : encodeArtworkPngBytes(art),
  ]);
  const size = 612 * 0.9;
  await pdfArtwork(pdf, art, (612 - size) / 2, (792 - size) / 2, size, png);
  return pdf.output('blob');
}

export async function platePDF(art, recipe, title) {
  // Overlap jsPDF module load, font fetch/base64, and raster PNG encoding.
  const [pdf, png] = await Promise.all([
    newPdf(),
    art.geometry ? Promise.resolve(null) : encodeArtworkPngBytes(art),
  ]);
  const fonts = await embedFonts(pdf);
  const artwork = art.geometry ? 'Vector paths' : `${art.size} × ${art.size} px`;
  const L = plateLayout(art, plateRows(recipe, artwork));
  const P = (v) => v * PT_PER_PX;

  pdf.setFillColor(C.paper);
  pdf.rect(0, 0, 612, 792, 'F');
  if (art.transparent) {
    pdf.setFillColor(C.paper2);
    pdf.rect(P(L.frame.x), P(L.frame.y), P(L.frame.size), P(L.frame.size), 'F');
  }
  await pdfArtwork(pdf, art, P(L.artX), P(L.artY), P(L.artSize), png);

  pdf.setLineCap('butt');
  pdf.setLineJoin('miter');
  pdf.setDrawColor(C.rule);
  pdf.setLineWidth(P(4));
  pdf.rect(P(L.frame.x - 2), P(L.frame.y - 2), P(L.frame.size + 4), P(L.frame.size + 4), 'S');
  pdf.setFillColor(C.accent);
  for (const [x, y, w, h] of cropMarks(L.frame)) pdf.rect(P(x), P(y), P(w), P(h), 'F');

  pdfText(pdf, fonts.monoMedium, T.fig, C.accentStrong, 'FIG.01', MARGIN, L.captionY, 7);
  pdf.setFont(fonts.monoMedium[0], fonts.monoMedium[1]);
  pdf.setFontSize(T.fig * PT_PER_PX);
  const figW = pdf.getTextWidth('FIG.01') / PT_PER_PX + 7 * 5;
  pdfText(pdf, fonts.mono, T.caption, C.ink2, figCaption(recipe, art).toUpperCase(), MARGIN + figW + 56, L.captionY, 4);

  pdfText(pdf, fonts.display, T.title, C.ink, title, MARGIN - 6, L.titleY);

  pdfText(pdf, fonts.mono, T.colophon, C.ink3, COLOPHON, MARGIN, COLOPHON_Y, 2);
  pdfText(pdf, fonts.mono, T.colophon, C.ink3, COLOPHON_NOTE.toUpperCase(), PLATE_W - MARGIN, COLOPHON_Y, 5, 'right');

  pdf.setDrawColor(C.rule);
  pdf.setLineWidth(P(3));
  for (const cell of L.cells) pdf.rect(P(cell.x), P(cell.y), P(cell.w), P(cell.h), 'S');
  pdf.setLineWidth(P(4));
  pdf.rect(P(MARGIN), P(L.tableY), P(ART), P(L.tableH), 'S');
  for (const cell of L.cells) {
    pdfText(pdf, fonts.mono, T.label, C.ink3, cell.label.toUpperCase(), cell.x + 48, cell.y + LABEL_Y, 6.4);
    let size = T.value;
    pdf.setFont(fonts.monoMedium[0], fonts.monoMedium[1]);
    pdf.setFontSize(size * PT_PER_PX);
    while (size > T.valueMin && pdf.getTextWidth(cell.value) > P(cell.w - 96)) {
      size -= 2;
      pdf.setFontSize(size * PT_PER_PX);
    }
    pdfText(pdf, fonts.monoMedium, size, C.ink, cell.value, cell.x + 48, cell.y + VALUE_Y);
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
