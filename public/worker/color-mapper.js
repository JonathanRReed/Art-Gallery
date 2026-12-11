// color-mapper.js (Web Worker)
// Enhanced algorithmic art generation engine
// Supports Hilbert, Morton, Peano, Spiral, and RandomWalk traversal curves.
// Exposed growth modes: Crystal, Nebula, Rings, Flow.
// (Organic and Fractal branches remain below but are not selectable from the UI.)

// ─── Seeded PRNG (mulberry32) ───
function mulberry32(a) {
  return function () {
    var t = a += 0x6D2B79F5;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
}

function seededShuffle(array, seed) {
  const rand = mulberry32(seed);
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return rand;
}

// ─── Binary Min-Heap PriorityQueue (Typed-Array Backed) ───
// O(log n) push/pop with zero per-node object/array allocations.
// Preserves exact (priority, seq) ordering.
class PriorityQueue {
  constructor(initialCap = 4096) {
    this._cap = initialCap;
    this._xs = new Int32Array(initialCap);
    this._ys = new Int32Array(initialCap);
    this._pris = new Float64Array(initialCap);
    this._seqs = new Int32Array(initialCap);
    this._len = 0;
    this._index = 0;
    this.popX = 0;
    this.popY = 0;
  }
  _grow() {
    const nextCap = this._cap << 1;
    const xs = new Int32Array(nextCap);
    const ys = new Int32Array(nextCap);
    const pris = new Float64Array(nextCap);
    const seqs = new Int32Array(nextCap);
    xs.set(this._xs);
    ys.set(this._ys);
    pris.set(this._pris);
    seqs.set(this._seqs);
    this._xs = xs;
    this._ys = ys;
    this._pris = pris;
    this._seqs = seqs;
    this._cap = nextCap;
  }
  pushXY(x, y, priority) {
    const len = this._len;
    if (len >= this._cap) this._grow();
    const seq = this._index++;
    const xs = this._xs, ys = this._ys, pris = this._pris, seqs = this._seqs;
    let i = len;
    this._len = len + 1;
    while (i > 0) {
      const parent = (i - 1) >>> 1;
      const pp = pris[parent];
      if (priority > pp || (priority === pp && seq >= seqs[parent])) break;
      xs[i] = xs[parent];
      ys[i] = ys[parent];
      pris[i] = pp;
      seqs[i] = seqs[parent];
      i = parent;
    }
    xs[i] = x;
    ys[i] = y;
    pris[i] = priority;
    seqs[i] = seq;
  }
  popXY() {
    const len = this._len;
    if (len === 0) return false;
    const xs = this._xs, ys = this._ys, pris = this._pris, seqs = this._seqs;
    this.popX = xs[0];
    this.popY = ys[0];
    const lastIdx = len - 1;
    this._len = lastIdx;
    if (lastIdx > 0) {
      const lx = xs[lastIdx], ly = ys[lastIdx], lp = pris[lastIdx], ls = seqs[lastIdx];
      // Preserve the original _siftDown behavior (writes node at root, compares
      // against heap[smallest] without re-writing node at each level) so every
      // existing recipe regenerates bit-identical pixels.
      xs[0] = lx; ys[0] = ly; pris[0] = lp; seqs[0] = ls;
      let i = 0;
      while (true) {
        const left = (i << 1) + 1;
        const right = left + 1;
        let smallest = i;
        if (left < lastIdx) {
          const dp = pris[left] - pris[smallest];
          if (dp < 0 || (dp === 0 && seqs[left] < seqs[smallest])) smallest = left;
        }
        if (right < lastIdx) {
          const dp = pris[right] - pris[smallest];
          if (dp < 0 || (dp === 0 && seqs[right] < seqs[smallest])) smallest = right;
        }
        if (smallest === i) break;
        xs[i] = xs[smallest];
        ys[i] = ys[smallest];
        pris[i] = pris[smallest];
        seqs[i] = seqs[smallest];
        i = smallest;
      }
      xs[i] = lx;
      ys[i] = ly;
      pris[i] = lp;
      seqs[i] = ls;
    }
    return true;
  }
  get length() {
    return this._len;
  }
}

// ─── Color Distance with Memoization ───
// The cache key is (encodedA << 32) | encodedB. In JavaScript a shift by 32 is a
// shift by 0, so the key is really encodedA | encodedB, and unrelated pairs can
// share a key. Whichever pair reaches a key first decides the cached distance
// for every later pair that lands on it. That quirk is part of every piece this
// generator has ever plotted, so it stays: changing it would change the pixels
// a given recipe produces.
//
// Keys always fit in 24 bits. Identical colors return 0 before touching the
// cache, so every cached distance is strictly > 0. Using 0 as the empty
// sentinel lets a demand-paged zero-initialized Float64Array(1 << 24) avoid
// eager NaN fills and two-level page indirection while preserving exact IEEE-754
// float64 values. Falls back to paged allocation if a constrained browser
// refuses the flat buffer.
const DIST_PAGE_BITS = 12;
const DIST_PAGE_SIZE = 1 << DIST_PAGE_BITS;
const DIST_PAGE_MASK = DIST_PAGE_SIZE - 1;
let distFlat = null;
let distPages = null;

function initColorDistCache() {
  distFlat = null;
  distPages = null;
  try {
    distFlat = new Float64Array(1 << 24);
  } catch (e) {
    distPages = new Array(1 << (24 - DIST_PAGE_BITS)).fill(null);
  }
}

function distPage(key) {
  const idx = key >>> DIST_PAGE_BITS;
  let page = distPages[idx];
  if (page === null) {
    page = new Float64Array(DIST_PAGE_SIZE);
    distPages[idx] = page;
  }
  return page;
}

// Helper function to encode a color [r, g, b] into a single integer
function encodeColor(color) {
  return (color[0] << 16) | (color[1] << 8) | color[2];
}

// Squared color distance through the shared cache (see note above).
function colorDistSq(a, b) {
  // Identical colors are distance 0 and never touch the cache
  if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) {
    return 0;
  }
  const key = encodeColor(a) | encodeColor(b);
  if (distFlat !== null) {
    const cached = distFlat[key];
    if (cached !== 0) return cached;
    const dr = a[0] - b[0];
    const dg = a[1] - b[1];
    const db = a[2] - b[2];
    const dist = dr * dr + dg * dg + db * db;
    distFlat[key] = dist;
    return dist;
  }
  const page = distPage(key);
  const slot = key & DIST_PAGE_MASK;
  const cached = page[slot];
  if (cached !== 0) return cached;
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  const dist = dr * dr + dg * dg + db * db;
  page[slot] = dist;
  return dist;
}

// Packed version of colorDistSq for Int32Array palette entries.
function colorDistSqPacked(enc, a0, a1, a2, encAvg, avgIsInt) {
  if (avgIsInt && enc === encAvg) return 0;
  const key = enc | encAvg;
  if (distFlat !== null) {
    const cached = distFlat[key];
    if (cached !== 0) return cached;
    const dr = (enc >>> 16) - a0;
    const dg = ((enc >>> 8) & 255) - a1;
    const db = (enc & 255) - a2;
    const dist = dr * dr + dg * dg + db * db;
    distFlat[key] = dist;
    return dist;
  }
  const page = distPage(key);
  const slot = key & DIST_PAGE_MASK;
  const cached = page[slot];
  if (cached !== 0) return cached;
  const dr = (enc >>> 16) - a0;
  const dg = ((enc >>> 8) & 255) - a1;
  const db = (enc & 255) - a2;
  const dist = dr * dr + dg * dg + db * db;
  page[slot] = dist;
  return dist;
}

// Index of the closest color in the packed Int32Array list, scanning in order
// and keeping the first strict minimum. Exact same cache side effects and
// float64 comparisons as the original closestColorExhaustive.
function closestColorExhaustivePacked(colorPacked, n, a0, a1, a2) {
  const encAvg = (a0 << 16) | (a1 << 8) | a2;
  const avgIsInt = (a0 === (a0 | 0) && a1 === (a1 | 0) && a2 === (a2 | 0));
  let bestIdx = 0, bestDist = Infinity;
  const flat = distFlat;
  if (flat !== null) {
    if (avgIsInt) {
      for (let j = 0; j < n; j++) {
        const enc = colorPacked[j];
        let dist;
        if (enc === encAvg) {
          dist = 0;
        } else {
          const key = enc | encAvg;
          dist = flat[key];
          if (dist === 0) {
            const dr = (enc >>> 16) - a0, dg = ((enc >>> 8) & 255) - a1, db = (enc & 255) - a2;
            dist = dr * dr + dg * dg + db * db;
            flat[key] = dist;
          }
        }
        if (dist < bestDist) { bestDist = dist; bestIdx = j; }
      }
    } else {
      for (let j = 0; j < n; j++) {
        const enc = colorPacked[j];
        const key = enc | encAvg;
        let dist = flat[key];
        if (dist === 0) {
          const dr = (enc >>> 16) - a0, dg = ((enc >>> 8) & 255) - a1, db = (enc & 255) - a2;
          dist = dr * dr + dg * dg + db * db;
          flat[key] = dist;
        }
        if (dist < bestDist) { bestDist = dist; bestIdx = j; }
      }
    }
    return bestIdx;
  }
  const pages = distPages;
  for (let j = 0; j < n; j++) {
    const enc = colorPacked[j];
    let dist;
    if (avgIsInt && enc === encAvg) {
      dist = 0;
    } else {
      const key = enc | encAvg;
      let page = pages[key >>> DIST_PAGE_BITS];
      if (page === null) page = distPage(key);
      const slot = key & DIST_PAGE_MASK;
      dist = page[slot];
      if (dist === 0) {
        const dr = (enc >>> 16) - a0, dg = ((enc >>> 8) & 255) - a1, db = (enc & 255) - a2;
        dist = dr * dr + dg * dg + db * db;
        page[slot] = dist;
      }
    }
    if (dist < bestDist) { bestDist = dist; bestIdx = j; }
  }
  return bestIdx;
}

// Release the distance cache between images so idle workers hold 0 MB
function clearColorDistCache() {
  distFlat = null;
  distPages = null;
}

// ─── Improved color sampling ───
// Uses a seeded sampler to avoid bias from Math.random().
function pickClosestColorFromSamplePacked(colorPacked, n, a0, a1, a2, rand, sampleSize = 100) {
  let bestIdx = 0, bestDist = Infinity;
  if (n === 0) return -1;
  const encAvg = (a0 << 16) | (a1 << 8) | a2;
  const avgIsInt = (a0 === (a0 | 0) && a1 === (a1 | 0) && a2 === (a2 | 0));
  const size = Math.min(sampleSize, n);
  // Deterministic seeded sampling without replacement for small palettes
  if (n <= sampleSize * 2) {
    for (let j = 0; j < n; j++) {
      const dist = colorDistSqPacked(colorPacked[j], a0, a1, a2, encAvg, avgIsInt);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = j;
      }
    }
    return bestIdx;
  }
  for (let s = 0; s < size; s++) {
    const j = Math.floor(rand() * n);
    const dist = colorDistSqPacked(colorPacked[j], a0, a1, a2, encAvg, avgIsInt);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = j;
    }
  }
  return bestIdx;
}

function hsv2rgb(h, s, v) {
  let f = (n, k = (n + h / 60) % 6) => v - v * s * Math.max(Math.min(k, 4 - k, 1), 0);
  return [f(5) * 255, f(3) * 255, f(1) * 255];
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta !== 0) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * (((b - r) / delta) + 2);
    else h = 60 * (((r - g) / delta) + 4);
  }
  if (h < 0) h += 360;
  const s = max === 0 ? 0 : delta / max;
  const v = max;
  return [h, s, v];
}

function sortByPrecomputedKeys(colorList, keys) {
  const n = colorList.length;
  const indices = new Array(n);
  for (let i = 0; i < n; i++) indices[i] = i;
  indices.sort((a, b) => keys[a] - keys[b]);
  const sorted = new Array(n);
  for (let i = 0; i < n; i++) sorted[i] = colorList[indices[i]];
  for (let i = 0; i < n; i++) colorList[i] = sorted[i];
}

function applyColorProgression(colorList, colorProgression, seed) {
  if (!Array.isArray(colorList) || colorList.length === 0) return;
  switch (colorProgression) {
    case 'sequential':
      return;
    case 'shuffled':
      seededShuffle(colorList, seed);
      return;
    case 'base-distance': {
      const baseColor = colorList[Math.abs(seed) % colorList.length];
      colorList.sort((a, b) => colorDistSq(a, baseColor) - colorDistSq(b, baseColor));
      return;
    }
    case 'saturation': {
      const n = colorList.length;
      const keys = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const c = colorList[i];
        const r = c[0] / 255, g = c[1] / 255, b = c[2] / 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        keys[i] = max === 0 ? 0 : (max - min) / max;
      }
      sortByPrecomputedKeys(colorList, keys);
      return;
    }
    case 'brightness': {
      const n = colorList.length;
      const keys = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const c = colorList[i];
        keys[i] = Math.max(c[0] / 255, c[1] / 255, c[2] / 255);
      }
      sortByPrecomputedKeys(colorList, keys);
      return;
    }
    default:
      seededShuffle(colorList, seed);
  }
}

function simpleHash(x, y, seed) {
  let h = x * 374761393 + y * 668265263 + seed * 982451653;
  h = (h ^ (h >> 13)) * 1274126177;
  return ((h ^ (h >> 16)) >>> 0) / 4294967295;
}

// ─── Improved Radial Symmetry (Zero-Allocation Scratch Buffers) ───
// Avoids center artifacts by using integer center and clamping,
// plus deduplication of coordinates.
const symX = new Int32Array(8);
const symY = new Int32Array(8);
const symKeys = new Int32Array(8);
const TWO_PI_OVER_8 = (2 * Math.PI) / 8;

function fillSymmetryCoords(x, y, width, height, symmetryMode) {
  if (symmetryMode === 'none') {
    symX[0] = x; symY[0] = y;
    return 1;
  }
  if (symmetryMode === 'bilateral') {
    symX[0] = x; symY[0] = y;
    symX[1] = width - 1 - x; symY[1] = y;
    return 2;
  }
  if (symmetryMode === 'quadrantal') {
    const mx = width - 1 - x, my = height - 1 - y;
    symX[0] = x; symY[0] = y;
    symX[1] = mx; symY[1] = y;
    symX[2] = x; symY[2] = my;
    symX[3] = mx; symY[3] = my;
    return 4;
  }
  if (symmetryMode === 'radial') {
    const cx = (width / 2) | 0, cy = (height / 2) | 0;
    const dx = x - cx, dy = y - cy;
    const r = Math.hypot(dx, dy);
    if (r < 0.5) {
      symX[0] = x; symY[0] = y;
      return 1;
    }
    const theta = Math.atan2(dy, dx);
    let count = 0;
    for (let i = 0; i < 8; i++) {
      const angle = theta + TWO_PI_OVER_8 * i;
      const rx = Math.round(cx + r * Math.cos(angle));
      const ry = Math.round(cy + r * Math.sin(angle));
      if (rx >= 0 && rx < width && ry >= 0 && ry < height) {
        const key = (ry << 16) | rx;
        let dup = false;
        for (let k = 0; k < count; k++) {
          if (symKeys[k] === key) { dup = true; break; }
        }
        if (!dup) {
          symKeys[count] = key;
          symX[count] = rx;
          symY[count] = ry;
          count++;
        }
      }
    }
    return count;
  }
  symX[0] = x; symY[0] = y;
  return 1;
}

// ─── Memory check ───
function checkMemory() {
  try {
    const testSize = 1024 * 1024 * 10;
    const testArray = new Uint8Array(testSize);
    testArray[0] = 1;
    testArray[testSize - 1] = 1;
    return true;
  } catch (e) {
    console.error("Memory test failed:", e);
    return false;
  }
}

// ─── Space-Filling Curves ───

// Hilbert curve: maps 2D coordinates to 1D distance
function xyToHilbert(x, y, order) {
  let rx, ry, d = 0;
  const n = 1 << order;
  x = Math.max(0, Math.min(n - 1, x));
  y = Math.max(0, Math.min(n - 1, y));
  for (let s = n / 2; s > 0; s = Math.floor(s / 2)) {
    rx = (x & s) > 0 ? 1 : 0;
    ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) {
        x = n - 1 - x;
        y = n - 1 - y;
      }
      [x, y] = [y, x];
    }
  }
  return d;
}

// Morton / Z-order curve
function mortonEncode(x, y) {
  x = Math.max(0, Math.floor(x));
  y = Math.max(0, Math.floor(y));
  let result = 0;
  for (let i = 0; i < 16; i++) {
    result |= ((x >> i) & 1) << (2 * i);
    result |= ((y >> i) & 1) << (2 * i + 1);
  }
  return result;
}

// ─── NEW: Peano Curve ───
// A 3-order space-filling curve. Recursively subdivides a 3x3 grid.
function xyToPeano(x, y, order) {
  const n = Math.pow(3, order);
  x = Math.max(0, Math.min(n - 1, x));
  y = Math.max(0, Math.min(n - 1, y));
  let d = 0;
  const peanoTable = [
    [0, 1, 2],
    [5, 4, 3],
    [6, 7, 8]
  ];
  // Iterative construction: process each ternary digit
  for (let s = n / 3; s >= 1; s /= 3) {
    const rx = Math.floor(x / s) % 3;
    const ry = Math.floor(y / s) % 3;
    // Mirror every other level for continuous curve
    d = d * 9 + peanoTable[ry][rx];
  }
  return d;
}

// ─── NEW: Spiral (Archimedean) Traversal ───
// Returns a 1D distance value for grid coordinate (x,y) based on
// Archimedean spiral ordering from the center.
function xyToSpiral(x, y, width, height) {
  const cx = (width - 1) / 2;
  const cy = (height - 1) / 2;
  const dx = x - cx;
  const dy = y - cy;
  const r = Math.hypot(dx, dy);
  let theta = Math.atan2(dy, dx);
  if (theta < 0) theta += 2 * Math.PI;
  // Combine radius and angle into a single scalar.
  // The spiral pitch is chosen so adjacent rings don't overlap in ordering.
  const pitch = Math.max(width, height) / (2 * Math.PI);
  return (r + pitch * theta);
}

// ─── NEW: Random Walk with Constraints ───
// Uses a deterministic pseudo-random walk seeded by (x,y) to generate
// a traversal order. Each cell gets a walk-step index for sorting.
function generateRandomWalkOrder(width, height, seed) {
  const total = width * height;
  const order = new Uint32Array(total);
  const visited = new Uint8Array(total);
  const rand = mulberry32(seed ^ 0x9e3779b9);

  // Start near center
  let cx = (width / 2) | 0;
  let cy = (height / 2) | 0;
  let idx = cy * width + cx;
  order[0] = idx;
  visited[idx] = 1;

  const dirX = [1, 0, -1, 0];
  const dirY = [0, 1, 0, -1];
  const candX = new Int32Array(4);
  const candY = new Int32Array(4);
  const candI = new Int32Array(4);
  const weights = new Int32Array(4);
  let scanCursor = 0;

  for (let step = 1; step < total; step++) {
    let candCount = 0;
    for (let d = 0; d < 4; d++) {
      const nx = cx + dirX[d], ny = cy + dirY[d];
      if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
        const ni = ny * width + nx;
        if (!visited[ni]) {
          candX[candCount] = nx;
          candY[candCount] = ny;
          candI[candCount] = ni;
          candCount++;
        }
      }
    }
    if (candCount === 0) {
      let attempts = 0;
      while (attempts < 100) {
        const rx = Math.floor(rand() * width);
        const ry = Math.floor(rand() * height);
        const ri = ry * width + rx;
        if (!visited[ri]) {
          cx = rx; cy = ry; idx = ri;
          break;
        }
        attempts++;
      }
      if (attempts >= 100) {
        while (scanCursor < total && visited[scanCursor]) scanCursor++;
        if (scanCursor >= total) break;
        cx = scanCursor % width;
        cy = (scanCursor / width) | 0;
        idx = scanCursor;
      }
    } else {
      let totalWeight = 0;
      for (let c = 0; c < candCount; c++) {
        const nx = candX[c], ny = candY[c];
        let free = 0;
        if (nx + 1 < width && !visited[ny * width + nx + 1]) free++;
        if (ny + 1 < height && !visited[(ny + 1) * width + nx]) free++;
        if (nx - 1 >= 0 && !visited[ny * width + nx - 1]) free++;
        if (ny - 1 >= 0 && !visited[(ny - 1) * width + nx]) free++;
        const w = 1 + free;
        weights[c] = w;
        totalWeight += w;
      }
      let pick = rand() * totalWeight;
      let chosen = 0;
      for (let i = 0; i < candCount; i++) {
        pick -= weights[i];
        if (pick <= 0) { chosen = i; break; }
      }
      cx = candX[chosen];
      cy = candY[chosen];
      idx = candI[chosen];
    }
    order[step] = idx;
    visited[idx] = 1;
  }
  const stepMap = new Uint32Array(total);
  for (let i = 0; i < total; i++) {
    stepMap[order[i]] = i;
  }
  return stepMap;
}

// ─── Gradient Map Palettes ───
// Predefined palettes for remapping generated colors.
const GRADIENT_PALETTES = {
  none: null,
  sunset: [
    [0xFF, 0x00, 0x55], [0xFF, 0x33, 0x00], [0xFF, 0x66, 0x00],
    [0xFF, 0x99, 0x00], [0xFF, 0xCC, 0x33], [0xFF, 0xFF, 0x66],
    [0xCC, 0x66, 0x99], [0x66, 0x33, 0x99]
  ],
  ocean: [
    [0x00, 0x1F, 0x3F], [0x00, 0x4D, 0x7A], [0x00, 0x7A, 0xCC],
    [0x33, 0x99, 0xFF], [0x66, 0xB2, 0xFF], [0x99, 0xCC, 0xFF],
    [0xCC, 0xE5, 0xFF], [0xE6, 0xF7, 0xFF]
  ],
  monochrome: [
    [0x00, 0x00, 0x00], [0x33, 0x33, 0x33], [0x66, 0x66, 0x66],
    [0x99, 0x99, 0x99], [0xCC, 0xCC, 0xCC], [0xE6, 0xE6, 0xE6],
    [0xF5, 0xF5, 0xF5], [0xFF, 0xFF, 0xFF]
  ],
  neon: [
    [0xFF, 0x00, 0xFF], [0x00, 0xFF, 0xFF], [0x00, 0xFF, 0x00],
    [0xFF, 0xFF, 0x00], [0xFF, 0x00, 0x55], [0xAA, 0x00, 0xFF],
    [0x00, 0x55, 0xFF], [0xFF, 0x55, 0x00]
  ],
  forest: [
    [0x0B, 0x1D, 0x0B], [0x1C, 0x4A, 0x1C], [0x2E, 0x7D, 0x32],
    [0x4C, 0xAF, 0x50], [0x81, 0xC7, 0x84], [0xC8, 0xE6, 0xC9]
  ],
  magma: [
    [0x00, 0x00, 0x04], [0x3B, 0x0F, 0x70], [0x8C, 0x29, 0x8B],
    [0xDE, 0x49, 0x66], [0xF9, 0x77, 0x43], [0xFC, 0xCB, 0x4A]
  ]
};

// Map a color to the nearest palette color by luminance index, then blend.
function applyGradientMap(r, g, b, palette) {
  if (!palette || palette.length === 0) return [r, g, b];
  // Compute relative luminance (0-1)
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const idxF = lum * (palette.length - 1);
  const idx0 = Math.max(0, Math.min(palette.length - 1, Math.floor(idxF)));
  const idx1 = Math.min(palette.length - 1, idx0 + 1);
  const t = idxF - idx0;
  const c0 = palette[idx0];
  const c1 = palette[idx1];
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * t),
    Math.round(c0[1] + (c1[1] - c0[1]) * t),
    Math.round(c0[2] + (c1[2] - c0[2]) * t)
  ];
}

// ─── Dithering ───
// 4x4 Bayer matrix for ordered dithering
const BAYER_4X4 = [
  [ 0,  8,  2, 10],
  [12,  4, 14,  6],
  [ 3, 11,  1,  9],
  [15,  7, 13,  5]
];
function applyDithering(r, g, b, x, y, strength = 1.0) {
  const threshold = (BAYER_4X4[y % 4][x % 4] / 16 - 0.5) * strength * 32;
  return [
    Math.max(0, Math.min(255, Math.round(r + threshold))),
    Math.max(0, Math.min(255, Math.round(g + threshold))),
    Math.max(0, Math.min(255, Math.round(b + threshold)))
  ];
}

// ─── Flow Field Helper ───
// Simple deterministic flow field using overlapping sines (no external noise library).
function flowAngle(x, y, width, height, seed) {
  const scale = 0.008;
  const sx = x * scale + seed * 0.1;
  const sy = y * scale + seed * 0.2;
  return Math.sin(sx) * Math.cos(sy) * Math.PI * 2 +
         Math.sin(sx * 2.3 + sy * 1.7) * 0.5;
}

// ─── Anti-Aliasing Post-Process ───
// Single-pass edge-preserving smoothing. Blends pixels that differ significantly from neighbors.
function applyAntiAliasing(buffer, width, height, strength = 0.3) {
  const len = width * height;
  const out = new Uint8ClampedArray(buffer.length);
  out.set(buffer);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = (y * width + x) * 4;
      const r = buffer[i], g = buffer[i + 1], b = buffer[i + 2];
      // Compute local average of filled neighbors
      let sumR = 0, sumG = 0, sumB = 0, count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const ni = ((y + dy) * width + (x + dx)) * 4;
          if (buffer[ni + 3] > 0) { // filled
            sumR += buffer[ni];
            sumG += buffer[ni + 1];
            sumB += buffer[ni + 2];
            count++;
          }
        }
      }
      if (count === 0) continue;
      const avgR = sumR / count, avgG = sumG / count, avgB = sumB / count;
      const dr = r - avgR, dg = g - avgG, db = b - avgB;
      const distSq = dr * dr + dg * dg + db * db;
      // Only blend strong edges
      if (distSq > 1600) {
        const dist = Math.sqrt(distSq);
        const blend = strength * Math.min(1, dist / 200);
        out[i] = Math.round(r + (avgR - r) * blend);
        out[i + 1] = Math.round(g + (avgG - g) * blend);
        out[i + 2] = Math.round(b + (avgB - b) * blend);
      }
    }
  }
  buffer.set(out);
}

// ─── Trace (line) renderer ───
// Strokes the chosen traversal curve as one continuous colored polyline -
// the clean "plotted line" aesthetic, as real, deterministic generator output.
// Color advances along the path (0→1) through the gradient map (or a hue sweep
// when no map is set). Renders onto a transparent background so it composites
// over whatever surface holds it (preview canvas, card, export).

// Sample a color at t∈[0,1] along a gradient palette, or a vivid hue sweep if none.
function sampleTraceColor(palette, t) {
  if (!palette || palette.length === 0) {
    return hsv2rgb((t * 320) % 360, 0.82, 0.96);
  }
  const f = t * (palette.length - 1);
  const i0 = Math.max(0, Math.min(palette.length - 1, Math.floor(f)));
  const i1 = Math.min(palette.length - 1, i0 + 1);
  const ft = f - i0;
  const c0 = palette[i0], c1 = palette[i1];
  return [
    Math.round(c0[0] + (c1[0] - c0[0]) * ft),
    Math.round(c0[1] + (c1[1] - c0[1]) * ft),
    Math.round(c0[2] + (c1[2] - c0[2]) * ft)
  ];
}

// Snap a desired cells-per-side to a value the curve can actually tile.
function snapTraceGrid(curveType, target) {
  target = Math.max(4, Math.min(96, target));
  if (curveType === 'peano') {
    const k = Math.max(2, Math.round(Math.log(target) / Math.log(3)));
    return Math.pow(3, k); // 9, 27, 81
  }
  if (curveType === 'hilbert' || curveType === 'morton') {
    const k = Math.max(2, Math.round(Math.log2(target)));
    return 1 << k; // 4, 8, 16, 32, 64
  }
  return Math.round(target); // spiral / randomwalk: any size
}

// A true square spiral PATH (adjacent steps), center-out. The spiral sort key
// used by fill mode only orders cells by radius/angle - it is NOT a drawable
// continuous path - so trace mode walks an actual rectangular spiral instead.
function squareSpiralSequence(G) {
  const path = [];
  let l = 0, r = G - 1, t = 0, b = G - 1;
  while (l <= r && t <= b) {
    for (let x = l; x <= r; x++) path.push([x, t]);
    t++;
    for (let y = t; y <= b; y++) path.push([r, y]);
    r--;
    if (t <= b) { for (let x = r; x >= l; x--) path.push([x, b]); b--; }
    if (l <= r) { for (let y = b; y >= t; y--) path.push([l, y]); l++; }
  }
  path.reverse(); // color blooms from the center outward
  return path;
}

// Ordered visit sequence of grid cells for a curve type (G×G grid).
function buildTraceSequence(curveType, G, seed) {
  if (curveType === 'spiral') return squareSpiralSequence(G);
  const cells = new Array(G * G);
  let k = 0;
  for (let y = 0; y < G; y++) for (let x = 0; x < G; x++) cells[k++] = [x, y];
  let keyOf;
  if (curveType === 'peano') {
    const order = Math.max(1, Math.round(Math.log(G) / Math.log(3)));
    keyOf = (c) => xyToPeano(c[0], c[1], order);
  } else if (curveType === 'morton') {
    keyOf = (c) => mortonEncode(c[0], c[1]);
  } else if (curveType === 'spiral') {
    keyOf = (c) => xyToSpiral(c[0], c[1], G, G);
  } else if (curveType === 'randomwalk') {
    const sm = generateRandomWalkOrder(G, G, seed);
    keyOf = (c) => sm[c[1] * G + c[0]];
  } else { // hilbert
    const order = Math.max(1, Math.round(Math.log2(G)));
    keyOf = (c) => xyToHilbert(c[0], c[1], order);
  }
  cells.sort((a, b) => keyOf(a) - keyOf(b));
  return cells;
}

// Alpha-blend a color over one pixel (premultiplied-ish, tracks max alpha).
function blendTracePixel(buffer, idx, col, a) {
  const pi = idx * 4;
  const ia = 1 - a;
  buffer[pi]     = col[0] * a + buffer[pi]     * ia;
  buffer[pi + 1] = col[1] * a + buffer[pi + 1] * ia;
  buffer[pi + 2] = col[2] * a + buffer[pi + 2] * ia;
  const na = (255 * a) | 0;
  if (na > buffer[pi + 3]) buffer[pi + 3] = na;
}

// Rasterize one anti-aliased thick segment (round caps via distance-to-segment).
// Fast paths for horizontal/vertical segments (Hilbert, Peano, Spiral, RandomWalk)
// and opaque interior fills (cov >= 1) while preserving exact pixel values.
function drawTraceSegment(buffer, W, H, x0, y0, x1, y1, half, col) {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - half - 1));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + half + 1));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - half - 1));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + half + 1));
  const dx = x1 - x0, dy = y1 - y0;
  const c0 = col[0], c1 = col[1], c2 = col[2];
  const halfSq = half * half;

  if (dy === 0) {
    const lx = x0 < x1 ? x0 : x1;
    const rx = x0 < x1 ? x1 : x0;
    const innerStart = Math.max(minX, Math.ceil(lx));
    const innerEnd = Math.min(maxX, Math.floor(rx));
    for (let y = minY; y <= maxY; y++) {
      const ay = y - y0;
      const ay2 = ay * ay;
      if (ay2 >= halfSq) continue;
      const rowBase = y * W;
      // Left cap (x < innerStart)
      const leftCapEnd = Math.min(maxX, innerStart - 1);
      for (let x = minX; x <= leftCapEnd; x++) {
        const ex = x - lx;
        const d2 = ex * ex + ay2;
        if (d2 >= halfSq) continue;
        const cov = half - Math.sqrt(d2);
        if (cov <= 0) continue;
        const pi = (rowBase + x) << 2;
        if (cov >= 1) {
          buffer[pi] = c0; buffer[pi + 1] = c1; buffer[pi + 2] = c2; buffer[pi + 3] = 255;
        } else {
          const ia = 1 - cov;
          buffer[pi]     = c0 * cov + buffer[pi]     * ia;
          buffer[pi + 1] = c1 * cov + buffer[pi + 1] * ia;
          buffer[pi + 2] = c2 * cov + buffer[pi + 2] * ia;
          const na = (255 * cov) | 0;
          if (na > buffer[pi + 3]) buffer[pi + 3] = na;
        }
      }
      // Interior span (constant coverage across entire span)
      if (innerStart <= innerEnd) {
        const cov = half - (ay < 0 ? -ay : ay);
        if (cov > 0) {
          if (cov >= 1) {
            for (let x = innerStart; x <= innerEnd; x++) {
              const pi = (rowBase + x) << 2;
              buffer[pi] = c0; buffer[pi + 1] = c1; buffer[pi + 2] = c2; buffer[pi + 3] = 255;
            }
          } else {
            const ia = 1 - cov;
            const c0a = c0 * cov, c1a = c1 * cov, c2a = c2 * cov;
            const na = (255 * cov) | 0;
            for (let x = innerStart; x <= innerEnd; x++) {
              const pi = (rowBase + x) << 2;
              buffer[pi]     = c0a + buffer[pi]     * ia;
              buffer[pi + 1] = c1a + buffer[pi + 1] * ia;
              buffer[pi + 2] = c2a + buffer[pi + 2] * ia;
              if (na > buffer[pi + 3]) buffer[pi + 3] = na;
            }
          }
        }
      }
      // Right cap (x > innerEnd)
      const rightCapStart = Math.max(minX, innerEnd + 1);
      for (let x = rightCapStart; x <= maxX; x++) {
        const ex = x - rx;
        const d2 = ex * ex + ay2;
        if (d2 >= halfSq) continue;
        const cov = half - Math.sqrt(d2);
        if (cov <= 0) continue;
        const pi = (rowBase + x) << 2;
        if (cov >= 1) {
          buffer[pi] = c0; buffer[pi + 1] = c1; buffer[pi + 2] = c2; buffer[pi + 3] = 255;
        } else {
          const ia = 1 - cov;
          buffer[pi]     = c0 * cov + buffer[pi]     * ia;
          buffer[pi + 1] = c1 * cov + buffer[pi + 1] * ia;
          buffer[pi + 2] = c2 * cov + buffer[pi + 2] * ia;
          const na = (255 * cov) | 0;
          if (na > buffer[pi + 3]) buffer[pi + 3] = na;
        }
      }
    }
    return;
  }

  if (dx === 0) {
    const ty = y0 < y1 ? y0 : y1;
    const by = y0 < y1 ? y1 : y0;
    const innerTop = Math.max(minY, Math.ceil(ty));
    const innerBot = Math.min(maxY, Math.floor(by));
    // Pre-clamp horizontal bounds to half
    for (let y = minY; y <= maxY; y++) {
      const rowBase = y * W;
      const inInterior = y >= innerTop && y <= innerBot;
      if (inInterior) {
        for (let x = minX; x <= maxX; x++) {
          const ax = x - x0;
          const cov = half - (ax < 0 ? -ax : ax);
          if (cov <= 0) continue;
          const pi = (rowBase + x) << 2;
          if (cov >= 1) {
            buffer[pi] = c0; buffer[pi + 1] = c1; buffer[pi + 2] = c2; buffer[pi + 3] = 255;
          } else {
            const ia = 1 - cov;
            buffer[pi]     = c0 * cov + buffer[pi]     * ia;
            buffer[pi + 1] = c1 * cov + buffer[pi + 1] * ia;
            buffer[pi + 2] = c2 * cov + buffer[pi + 2] * ia;
            const na = (255 * cov) | 0;
            if (na > buffer[pi + 3]) buffer[pi + 3] = na;
          }
        }
      } else {
        const ey = y < ty ? y - ty : y - by;
        const ey2 = ey * ey;
        if (ey2 >= halfSq) continue;
        for (let x = minX; x <= maxX; x++) {
          const ax = x - x0;
          const d2 = ax * ax + ey2;
          if (d2 >= halfSq) continue;
          const cov = half - Math.sqrt(d2);
          if (cov <= 0) continue;
          const pi = (rowBase + x) << 2;
          if (cov >= 1) {
            buffer[pi] = c0; buffer[pi + 1] = c1; buffer[pi + 2] = c2; buffer[pi + 3] = 255;
          } else {
            const ia = 1 - cov;
            buffer[pi]     = c0 * cov + buffer[pi]     * ia;
            buffer[pi + 1] = c1 * cov + buffer[pi + 1] * ia;
            buffer[pi + 2] = c2 * cov + buffer[pi + 2] * ia;
            const na = (255 * cov) | 0;
            if (na > buffer[pi + 3]) buffer[pi + 3] = na;
          }
        }
      }
    }
    return;
  }

  const len2 = dx * dx + dy * dy || 1;
  const invLen2 = 1 / len2;
  for (let y = minY; y <= maxY; y++) {
    const rowBase = y * W;
    const dy0 = y - y0;
    const dy0Dot = dy0 * dy;
    for (let x = minX; x <= maxX; x++) {
      let t = ((x - x0) * dx + dy0Dot) * invLen2;
      if (t < 0) t = 0; else if (t > 1) t = 1;
      const ex = x - (x0 + t * dx);
      const ey = y - (y0 + t * dy);
      const d2 = ex * ex + ey * ey;
      if (d2 >= halfSq) continue;
      const cov = half - Math.sqrt(d2);
      if (cov <= 0) continue;
      const pi = (rowBase + x) << 2;
      if (cov >= 1) {
        buffer[pi] = c0; buffer[pi + 1] = c1; buffer[pi + 2] = c2; buffer[pi + 3] = 255;
      } else {
        const ia = 1 - cov;
        buffer[pi]     = c0 * cov + buffer[pi]     * ia;
        buffer[pi + 1] = c1 * cov + buffer[pi + 1] * ia;
        buffer[pi + 2] = c2 * cov + buffer[pi + 2] * ia;
        const na = (255 * cov) | 0;
        if (na > buffer[pi + 3]) buffer[pi + 3] = na;
      }
    }
  }
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

// Render the full trace into a transparent RGBA buffer. With opts.geometry set,
// also return every drawn segment (pixel coordinates) and its color, so the PDF
// export can draw the same line as vector paths. With no buffer, only the
// geometry is computed (the PDF needs no pixels).
function renderTrace(buffer, W, H, opts) {
  const { curveType, seed, gradientMap, traceStroke, traceDensity } = opts;
  const segments = opts.geometry ? [] : null;
  const colors = opts.geometry ? [] : null;
  if (buffer && !opts.freshZeroBuffer) buffer.fill(0); // transparent background
  const G = snapTraceGrid(curveType, traceDensity && traceDensity > 0 ? traceDensity : 32);
  const seq = buildTraceSequence(curveType, G, seed || 1);
  const pad = Math.round(Math.min(W, H) * 0.06);
  const spanX = (W - 2 * pad) / (G - 1);
  const spanY = (H - 2 * pad) / (G - 1);
  const half = Math.max(0.7, Math.min(spanX, spanY) * 0.18 * (traceStroke || 1));
  const palette = GRADIENT_PALETTES[gradientMap] || null;
  const M = seq.length;
  // Pen-up threshold per curve: Hilbert/Peano/Spiral are connected paths (draw
  // every segment); Morton's Z-order has block jumps (keep local steps, drop the
  // canvas-crossing ones); the random walk teleports when stuck (draw true steps
  // only). This keeps every curve a clean line instead of a slash or a dash field.
  let maxJump;
  if (curveType === 'randomwalk') maxJump = 1;
  else if (curveType === 'morton') maxJump = Math.max(2, Math.round(G / 4));
  else if (curveType === 'peano') maxJump = 2; // drop construction slashes, keep local runs
  else maxJump = Infinity; // hilbert, spiral are true continuous paths
  for (let i = 1; i < M; i++) {
    const a = seq[i - 1], b = seq[i];
    const gridDist = Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
    if (gridDist <= maxJump) {
      const col = sampleTraceColor(palette, i / (M - 1));
      if (buffer) {
        drawTraceSegment(buffer, W, H,
          pad + a[0] * spanX, pad + a[1] * spanY,
          pad + b[0] * spanX, pad + b[1] * spanY,
          half, col);
      }
      if (segments) {
        segments.push(pad + a[0] * spanX, pad + a[1] * spanY, pad + b[0] * spanX, pad + b[1] * spanY);
        colors.push(Math.round(col[0]), Math.round(col[1]), Math.round(col[2]));
      }
    }
    if ((i & 2047) === 0) self.postMessage({ progress: Math.round((i / M) * 90) });
  }
  return segments
    ? { width: W, height: H, lineWidth: half * 2, segments: new Float64Array(segments), colors: new Uint8Array(colors) }
    : null;
}

// ─── State ───
let isPaused = false;
let totalPixels = 0;
let filledPixels = 0;
let lastProgressUpdate = 0;
let resumeProcessing = null;

// ─── Main Worker Handler ───
self.onmessage = function (e) {
  // Control commands
  if (e.data.command) {
    if (e.data.command === 'pause') {
      isPaused = true;
      return;
    } else if (e.data.command === 'resume') {
      isPaused = false;
      if (typeof resumeProcessing === 'function') resumeProcessing();
      return;
    }
  }

  try {
    const {
      width = 128, height = 128, seed,
      distanceRandomness = 10, colorSampleSize = 100,
      growthMode = 'crystal', seedShape = 'point', symmetryMode = 'quadrantal', colorProgression = 'shuffled',
      branchingFactor = 0.5, growthRate = 1, randomness = 10,
      curveType = 'hilbert',
      patternComplexity = 128,
      optimizeForLargeExport = false,
      previewMode = false,
      exportMode = false,
      colorSpace = 'sRGB',
      dpi = 300,
      transparent = false,
      exactOutputSize = null,
      allRGBMode = false,
      // NEW parameters (backward compatible defaults)
      gradientMap = 'none',
      dithering = false,
      antiAliasing = false,
      // Trace (line) mode
      renderMode = 'fill',
      traceStroke = 1,
      traceDensity = 0,
      traceGeometry = false,
      traceGeometryOnly = false
    } = e.data;

    const outputWidth = exactOutputSize || width;
    const outputHeight = exactOutputSize || height;
    const isExport = exportMode || width > 256;

    if (!checkMemory()) {
      self.postMessage({ error: "Browser memory is constrained. Try closing other tabs or restarting your browser." });
      return;
    }

    isPaused = false;
    resumeProcessing = null;
    totalPixels = width * height;
    filledPixels = 0;
    lastProgressUpdate = Date.now();

    // Clear color distance cache for fresh image generation
    clearColorDistCache();

    if (width * height > 16777216) {
      self.postMessage({ error: "Image size too large. Try a smaller export size." });
      return;
    }

    // A trace PDF needs only the line's geometry: skip the 4096 px raster.
    if (renderMode === 'trace' && traceGeometryOnly) {
      const geometry = renderTrace(null, outputWidth, outputHeight, {
        curveType, seed, gradientMap, traceStroke, traceDensity, geometry: true
      });
      self.postMessage({ progress: 100 });
      self.postMessage({
        geometry,
        metadata: { width: outputWidth, height: outputHeight, colorSpace, patternComplexity, transparent: true, dpi }
      });
      return;
    }

    const processingSize = patternComplexity >= 4096 ? patternComplexity : Math.min(4096, patternComplexity * 2);
    const buffer = new Uint8ClampedArray(outputWidth * outputHeight * 4);

    // ─── Trace (line) mode: stroke the curve and return; bypass the fill engine ───
    // Freshly allocated Uint8ClampedArray is already zero-filled (transparent).
    if (renderMode === 'trace') {
      const geometry = renderTrace(buffer, outputWidth, outputHeight, {
        curveType, seed, gradientMap, traceStroke, traceDensity, geometry: traceGeometry, freshZeroBuffer: true
      });
      self.postMessage({ progress: 100 });
      const traceMeta = {
        width: outputWidth, height: outputHeight, colorSpace,
        patternComplexity, transparent: true, dpi
      };
      try {
        self.postMessage({ buffer, metadata: traceMeta, geometry }, [buffer.buffer]);
      } catch (err) {
        const copy = new Uint8ClampedArray(buffer.length);
        copy.set(buffer);
        self.postMessage({ buffer: copy.buffer, metadata: traceMeta, geometry }, [copy.buffer]);
      }
      return;
    }

    // Initialize buffer alpha (fresh buffer is already 0 when transparent)
    if (!transparent) {
      if (IS_LITTLE_ENDIAN) {
        new Uint32Array(buffer.buffer).fill(0xFF000000);
      } else {
        for (let i = 3; i < buffer.length; i += 4) buffer[i] = 255;
      }
    }

    let actualPatternComplexity = patternComplexity;
    if (isExport) {
      const exportScale = patternComplexity >= 4096 ? 1 : Math.min(1, 512 / width);
      actualPatternComplexity = patternComplexity >= 4096 ? patternComplexity : Math.min(patternComplexity, Math.ceil(patternComplexity * exportScale));
    }

    const patternScale = patternComplexity >= 4096 ? patternComplexity / 128 : Math.max(1, Math.min(actualPatternComplexity / 128, 4));
    const steps = optimizeForLargeExport ? 16 : Math.min(32, Math.max(16, Math.floor(16 * Math.sqrt(patternScale))));

    // ─── Color Generation ───
    let colorList = [];

    if (allRGBMode) {
      self.postMessage({ progress: 1 });
      const totalColors = 256 * 256 * 256;
      const allColors = new Uint32Array(totalColors);
      let idx = 0;
      for (let r = 0; r < 256; r++) {
        for (let g = 0; g < 256; g++) {
          for (let b = 0; b < 256; b++) {
            allColors[idx++] = (r << 16) | (g << 8) | b;
          }
        }
      }
      self.postMessage({ progress: 5 });
      const rand = mulberry32(seed);
      for (let i = allColors.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [allColors[i], allColors[j]] = [allColors[j], allColors[i]];
      }
      self.postMessage({ progress: 15 });
      colorList = allColors;
      self.postMessage({ progress: 20 });
    } else {
      const maxColors = Math.min(totalPixels + 1000, 16777216);
      const neededColors = Math.min(maxColors, totalPixels + 1000);
      const localColorSteps = Math.ceil(Math.cbrt(neededColors));
      for (let r = 0; r < localColorSteps; r++) {
        for (let g = 0; g < localColorSteps; g++) {
          for (let b = 0; b < localColorSteps; b++) {
            if (colorList.length >= maxColors) break;
            colorList.push([
              Math.round((r / (localColorSteps - 1)) * 255),
              Math.round((g / (localColorSteps - 1)) * 255),
              Math.round((b / (localColorSteps - 1)) * 255)
            ]);
          }
          if (colorList.length >= maxColors) break;
        }
        if (colorList.length >= maxColors) break;
      }
    }

    const colorSteps = allRGBMode ? 256 : (isExport ? Math.min(steps, 24) : steps);

    // ─── Curve-based Color Ordering ───
    let colorPacked = null;
    let colorLen = 0;
    if (!allRGBMode) {
      initColorDistCache();
      const cn = colorList.length;
      if (curveType === 'hilbert') {
        const order = Math.ceil(Math.log2(colorSteps));
        const scale = 1 << order;
        const keys = new Uint32Array(cn);
        for (let i = 0; i < cn; i++) {
          const c = colorList[i];
          keys[i] = xyToHilbert(Math.floor(c[0] / 256 * scale), Math.floor(c[1] / 256 * scale), order);
        }
        sortByPrecomputedKeys(colorList, keys);
      } else if (curveType === 'morton') {
        const keys = new Uint32Array(cn);
        for (let i = 0; i < cn; i++) {
          const c = colorList[i];
          keys[i] = mortonEncode(c[0], c[1]);
        }
        sortByPrecomputedKeys(colorList, keys);
      } else if (curveType === 'peano') {
        const order = Math.max(1, Math.ceil(Math.log(colorSteps) / Math.log(3)));
        const scale = Math.pow(3, order);
        const keys = new Float64Array(cn);
        for (let i = 0; i < cn; i++) {
          const c = colorList[i];
          keys[i] = xyToPeano(Math.floor(c[0] / 256 * scale), Math.floor(c[1] / 256 * scale), order);
        }
        sortByPrecomputedKeys(colorList, keys);
      } else if (curveType === 'spiral') {
        const keys = new Float64Array(cn);
        for (let i = 0; i < cn; i++) {
          const c = colorList[i];
          keys[i] = xyToSpiral(c[0], c[1], 256, 256);
        }
        sortByPrecomputedKeys(colorList, keys);
      } else if (curveType === 'randomwalk') {
        // Precompute walk order for a 256x256 grid, then map colors to it
        const walkOrder = generateRandomWalkOrder(256, 256, seed);
        const keys = new Uint32Array(cn);
        for (let i = 0; i < cn; i++) {
          const c = colorList[i];
          keys[i] = walkOrder[(Math.floor(c[1]) % 256) * 256 + (Math.floor(c[0]) % 256)];
        }
        sortByPrecomputedKeys(colorList, keys);
      }

      applyColorProgression(colorList, colorProgression, seed);

      // Pack [r, g, b] arrays into a contiguous Int32Array for cache-friendly
      // matching and memmove-speed deletion (copyWithin).
      colorLen = colorList.length;
      colorPacked = new Int32Array(colorLen);
      for (let i = 0; i < colorLen; i++) {
        const c = colorList[i];
        colorPacked[i] = (c[0] << 16) | (c[1] << 8) | c[2];
      }
      colorList = null;
    }

    const filled = new Uint8Array(width * height);
    let allRGBColorIndex = allRGBMode ? colorList.length : 0;

    // ─── Seeded random for deterministic sampling ───
    const mainRand = mulberry32(seed ^ 0x6c078965);

    // ─── ALLRGB Ultra-Fast Path ───
    if (allRGBMode) {
      const totalPixels = width * height;
      let filledCount = 0;
      const queue = new Uint32Array(totalPixels);
      let queueHead = 0, queueTail = 0;
      const startX = (width / 2) | 0;
      const startY = (height / 2) | 0;
      const startIdx = startY * width + startX;
      queue[queueTail++] = startIdx;
      filled[startIdx] = 1;
      const dx = [1, 0, -1, 0];
      const dy = [0, 1, 0, -1];
      let lastProgress = 0;

      const progressBatch = 500000;

      while (queueHead < queueTail && allRGBColorIndex > 0) {
        const idx = queue[queueHead++];
        const x = idx % width;
        const y = (idx / width) | 0;
        allRGBColorIndex--;
        const packed = colorList[allRGBColorIndex];
        const r = (packed >> 16) & 0xFF;
        const g = (packed >> 8) & 0xFF;
        const b = packed & 0xFF;

        // AllRGB must contain every color exactly once - finish effects
        // (gradient map / dithering / anti-aliasing) are intentionally NOT
        // applied here so the result stays a true AllRGB image.

        const bufIdx = idx * 4;
        buffer[bufIdx] = r;
        buffer[bufIdx + 1] = g;
        buffer[bufIdx + 2] = b;
        buffer[bufIdx + 3] = 255;
        filledCount++;

        for (let d = 0; d < 4; d++) {
          const nx = x + dx[d];
          const ny = y + dy[d];
          if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
            const ni = ny * width + nx;
            if (!filled[ni]) {
              filled[ni] = 1;
              queue[queueTail++] = ni;
            }
          }
        }

        if (filledCount % progressBatch === 0) {
          const progress = Math.floor((filledCount / totalPixels) * 100);
          if (progress > lastProgress) {
            lastProgress = progress;
            self.postMessage({ progress: 20 + Math.floor(progress * 0.8) });
          }
        }
      }

      // (no anti-aliasing in AllRGB mode - see note above)

      self.postMessage({ progress: 100 });
      self.postMessage({
        buffer,
        metadata: {
          width: outputWidth,
          height: outputHeight,
          colorSpace,
          patternComplexity: actualPatternComplexity,
          transparent,
          dpi
        }
      }, [buffer.buffer]);
      return;
    }

    // ─── NORMAL MODE ───
    const pq = new PriorityQueue();

    // Seed initialization
    if (seedShape === 'point') {
      pq.pushXY((width / 2) | 0, (height / 2) | 0, 0);
    } else if (seedShape === 'dual') {
      const cx = (width / 2) | 0, cy = (height / 2) | 0;
      const offset = Math.max(2, Math.floor(Math.min(width, height) / 100));
      pq.pushXY(cx - offset, cy, 0);
      pq.pushXY(cx + offset, cy, 0);
      pq.pushXY(cx, cy, 0);
    } else if (seedShape === 'circle') {
      const cx = (width / 2) | 0, cy = (height / 2) | 0;
      const r = Math.min(width, height) / 4;
      pq.pushXY(cx, cy, 0);
      const numRings = 10;
      for (let ring = 1; ring <= numRings; ring++) {
        const ringRadius = (r * ring) / numRings;
        const circumference = 2 * Math.PI * ringRadius;
        const pointsInRing = Math.max(16, Math.floor(circumference / 2));
        for (let i = 0; i < pointsInRing; i++) {
          const angle = (2 * Math.PI * i) / pointsInRing;
          const x = Math.round(cx + ringRadius * Math.cos(angle));
          const y = Math.round(cy + ringRadius * Math.sin(angle));
          if (x >= 0 && x < width && y >= 0 && y < height) pq.pushXY(x, y, 0);
        }
      }
    } else if (seedShape === 'line') {
      const cy = (height / 2) | 0;
      const step = Math.max(1, Math.floor(width / 100));
      for (let x = 0; x < width; x += step) pq.pushXY(x, cy, 0);
    }

    const neighbors = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const neighborDx = [1, -1, 0, 0];
    const neighborDy = [0, 0, 1, -1];
    const activePalette = gradientMap !== 'none' ? GRADIENT_PALETTES[gradientMap] || null : null;
    const useExhaustive = totalPixels <= 262144;
    const halfW = width / 2;
    const halfH = height / 2;
    const branchProbability = 0.5 + branchingFactor * 0.5;
    const ringSpacing = width / 10;
    const maxIterationsPerBatch = isExport ? 2000 : 10000;
    // On-screen plots send a live frame about eight times a second so the field
    // visibly grows; exports only report progress. Neither changes the pixels.
    const progressUpdateInterval = isExport ? 500 : 120;
    let iterations = 0;

    // ─── Growth-Mode Specific Setup ───

    // For Organic (DLA-style), we maintain a separate particle array.
    let organicParticles = null;
    if (growthMode === 'organic') {
      organicParticles = [];
      const particleCount = Math.min(width * height, Math.max(500, Math.floor(width * height * 0.05)));
      for (let i = 0; i < particleCount; i++) {
        // Spawn particles from edges
        const edge = Math.floor(mainRand() * 4);
        let px, py;
        if (edge === 0) { px = Math.floor(mainRand() * width); py = 0; }
        else if (edge === 1) { px = width - 1; py = Math.floor(mainRand() * height); }
        else if (edge === 2) { px = Math.floor(mainRand() * width); py = height - 1; }
        else { px = 0; py = Math.floor(mainRand() * height); }
        organicParticles.push({ x: px, y: py, active: true });
      }
    }

    // For Fractal, we use a recursive subdivision queue.
    let fractalQueue = null;
    if (growthMode === 'fractal') {
      fractalQueue = [];
      // Start with the whole canvas as a region
      fractalQueue.push({ x: 0, y: 0, w: width, h: height, depth: 0 });
    }

    // For Flow, we precompute nothing; the flowAngle function guides priorities.

    function processBatch() {
      if (isPaused) return;
      const startTime = Date.now();
      const timeLimit = isExport ? 500 : 1000;
      const checkInterval = 500;
      iterations = 0;

      while (
        (growthMode === 'fractal' ? fractalQueue.length > 0 : pq.length > 0) &&
        colorLen > 0 &&
        iterations < maxIterationsPerBatch &&
        !isPaused
      ) {
        if (iterations % checkInterval === 0 && Date.now() - startTime > timeLimit) break;
        iterations++;

        // ─── Fractal Growth Mode ───
        // Recursively subdivide regions and fill them in quadrant order.
        if (growthMode === 'fractal') {
          const region = fractalQueue.shift();
          if (!region) continue;
          const { x, y, w, h, depth } = region;
          if (w <= 0 || h <= 0) continue;

          // Fill the border of this region first, then subdivide interior
          const perimeter = [];
          for (let ix = x; ix < x + w; ix++) {
            perimeter.push([ix, y]);
            if (h > 1) perimeter.push([ix, y + h - 1]);
          }
          for (let iy = y + 1; iy < y + h - 1; iy++) {
            perimeter.push([x, iy]);
            if (w > 1) perimeter.push([x + w - 1, iy]);
          }

          // Shuffle perimeter based on depth for variety
          const regionRand = mulberry32(seed ^ depth ^ 0x9e3779b9);
          for (let i = perimeter.length - 1; i > 0; i--) {
            const j = Math.floor(regionRand() * (i + 1));
            [perimeter[i], perimeter[j]] = [perimeter[j], perimeter[i]];
          }

          for (const [px, py] of perimeter) {
            if (px < 0 || px >= width || py < 0 || py >= height) continue;
            const pi = py * width + px;
            if (filled[pi] || colorLen === 0) continue;
            const packed = colorPacked[--colorLen];
            let r = (packed >>> 16) & 255, g = (packed >>> 8) & 255, b = packed & 255;
            if (activePalette) {
              [r, g, b] = applyGradientMap(r, g, b, activePalette);
            }
            if (dithering) {
              [r, g, b] = applyDithering(r, g, b, px, py, 1.0);
            }
            filled[pi] = 1;
            const pBufIdx = pi * 4;
            buffer[pBufIdx] = r; buffer[pBufIdx + 1] = g; buffer[pBufIdx + 2] = b; buffer[pBufIdx + 3] = 255;
            filledPixels++;
          }

          // Subdivide interior into quadrants
          if (w > 2 && h > 2) {
            const hw = Math.floor(w / 2);
            const hh = Math.floor(h / 2);
            // Push quadrants in random order for organic feel
            const quadrants = [
              { x: x, y: y, w: hw, h: hh, depth: depth + 1 },
              { x: x + hw, y: y, w: w - hw, h: hh, depth: depth + 1 },
              { x: x, y: y + hh, w: hw, h: h - hh, depth: depth + 1 },
              { x: x + hw, y: y + hh, w: w - hw, h: h - hh, depth: depth + 1 }
            ];
            const regionRand = mulberry32(seed ^ depth ^ 0x7f4a7c15);
            for (let i = quadrants.length - 1; i > 0; i--) {
              const j = Math.floor(regionRand() * (i + 1));
              [quadrants[i], quadrants[j]] = [quadrants[j], quadrants[i]];
            }
            for (const q of quadrants) fractalQueue.push(q);
          }
          continue;
        }

        // ─── Organic Growth Mode (DLA-inspired) ───
        if (growthMode === 'organic') {
          let anyStuck = false;
          for (let p = 0; p < organicParticles.length && colorLen > 0; p++) {
            const part = organicParticles[p];
            if (!part.active) continue;

            // Random walk step
            const dir = Math.floor(mainRand() * 4);
            const ddx = neighbors[dir][0];
            const ddy = neighbors[dir][1];
            part.x += ddx;
            part.y += ddy;

            // Bounce off walls
            if (part.x < 0) part.x = 0;
            if (part.x >= width) part.x = width - 1;
            if (part.y < 0) part.y = 0;
            if (part.y >= height) part.y = height - 1;

            const pi = part.y * width + part.x;
            if (filled[pi]) {
              // Check if any neighbor is unfilled -> "stick" adjacent to structure
              const stickDirs = [];
              for (const [sdx, sdy] of neighbors) {
                const sx = part.x + sdx, sy = part.y + sdy;
                if (sx >= 0 && sx < width && sy >= 0 && sy < height) {
                  const si = sy * width + sx;
                  if (!filled[si]) stickDirs.push([sx, sy]);
                }
              }
              if (stickDirs.length > 0 && colorLen > 0) {
                const [sx, sy] = stickDirs[Math.floor(mainRand() * stickDirs.length)];
                const si = sy * width + sx;
                const packed = colorPacked[--colorLen];
                let r = (packed >>> 16) & 255, g = (packed >>> 8) & 255, b = packed & 255;
                if (activePalette) {
                  [r, g, b] = applyGradientMap(r, g, b, activePalette);
                }
                if (dithering) {
                  [r, g, b] = applyDithering(r, g, b, sx, sy, 1.0);
                }
                filled[si] = 1;
                const sBufIdx = si * 4;
                buffer[sBufIdx] = r; buffer[sBufIdx + 1] = g; buffer[sBufIdx + 2] = b; buffer[sBufIdx + 3] = 255;
                filledPixels++;
                anyStuck = true;

                // Respawn particle
                const edge = Math.floor(mainRand() * 4);
                if (edge === 0) { part.x = Math.floor(mainRand() * width); part.y = 0; }
                else if (edge === 1) { part.x = width - 1; part.y = Math.floor(mainRand() * height); }
                else if (edge === 2) { part.x = Math.floor(mainRand() * width); part.y = height - 1; }
                else { part.x = 0; part.y = Math.floor(mainRand() * height); }
              } else {
                // Fully surrounded, respawn
                part.active = false;
              }
            }
          }
          // If too few active particles, respawn some
          const activeCount = organicParticles.filter(p => p.active).length;
          if (activeCount < organicParticles.length * 0.3) {
            for (let i = 0; i < organicParticles.length; i++) {
              if (!organicParticles[i].active) {
                const edge = Math.floor(mainRand() * 4);
                if (edge === 0) { organicParticles[i].x = Math.floor(mainRand() * width); organicParticles[i].y = 0; }
                else if (edge === 1) { organicParticles[i].x = width - 1; organicParticles[i].y = Math.floor(mainRand() * height); }
                else if (edge === 2) { organicParticles[i].x = Math.floor(mainRand() * width); organicParticles[i].y = height - 1; }
                else { organicParticles[i].x = 0; organicParticles[i].y = Math.floor(mainRand() * height); }
                organicParticles[i].active = true;
              }
            }
          }
          // Continue next frame if still colors and pixels left
          if (colorLen > 0 && filledPixels < totalPixels) {
            // Progress
            const now = Date.now();
            if (now - lastProgressUpdate > progressUpdateInterval) {
              const progressPercent = Math.min(100, Math.floor((filledPixels / totalPixels) * 100));
              self.postMessage({ progress: progressPercent });
              lastProgressUpdate = now;
            }
            setTimeout(processBatch, 0);
            return;
          }
          // Fall through to final completion below
          break;
        }

        // ─── Standard Priority-Queue Growth (crystal, nebula, rings, flow) ───
        pq.popXY();
        const x = pq.popX, y = pq.popY;
        // Honor every symmetry mode (incl. radial) at all sizes - exports
        // previously dropped radial silently, which broke "what you preview
        // is what you export".
        const coordCount = fillSymmetryCoords(x, y, width, height, symmetryMode);

        let pixelsFilled = 0;
        for (let ci = 0; ci < coordCount; ci++) {
          const mx = symX[ci], my = symY[ci];
          if (mx < 0 || mx >= width || my < 0 || my >= height) continue;
          const i = my * width + mx;
          if (filled[i] || colorLen === 0) continue;

          // Neighbor averaging for color matching
          // Optimized: loop unrolled for the 4 cardinal directions to avoid loop overhead
          let count = 0, nr = 0, ng = 0, nb = 0;

          // Right neighbor
          if (mx + 1 < width) {
            const ni = i + 1;
            if (filled[ni]) {
              const b4 = ni << 2;
              nr += buffer[b4];
              ng += buffer[b4 + 1];
              nb += buffer[b4 + 2];
              count++;
            }
          }

          // Left neighbor
          if (mx > 0) {
            const ni = i - 1;
            if (filled[ni]) {
              const b4 = ni << 2;
              nr += buffer[b4];
              ng += buffer[b4 + 1];
              nb += buffer[b4 + 2];
              count++;
            }
          }

          // Down neighbor
          if (my + 1 < height) {
            const ni = i + width;
            if (filled[ni]) {
              const b4 = ni << 2;
              nr += buffer[b4];
              ng += buffer[b4 + 1];
              nb += buffer[b4 + 2];
              count++;
            }
          }

          // Up neighbor
          if (my > 0) {
            const ni = i - width;
            if (filled[ni]) {
              const b4 = ni << 2;
              nr += buffer[b4];
              ng += buffer[b4 + 1];
              nb += buffer[b4 + 2];
              count++;
            }
          }

          let packed;
          if (count === 0) {
            packed = colorPacked[--colorLen];
          } else {
            const a0 = nr / count, a1 = ng / count, a2 = nb / count;
            let bestIdx;
            if (useExhaustive) {
              bestIdx = closestColorExhaustivePacked(colorPacked, colorLen, a0, a1, a2);
            } else {
              const searchSize = colorLen < colorSampleSize ? colorLen : colorSampleSize;
              bestIdx = pickClosestColorFromSamplePacked(colorPacked, colorLen, a0, a1, a2, mainRand, searchSize);
            }
            packed = colorPacked[bestIdx];
            if (bestIdx < colorLen - 1) {
              colorPacked.copyWithin(bestIdx, bestIdx + 1, colorLen);
            }
            colorLen--;
          }
          let r = (packed >>> 16) & 255, g = (packed >>> 8) & 255, b = packed & 255;

          // Apply gradient map
          if (activePalette) {
            const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
            const lastPal = activePalette.length - 1;
            const idxF = lum * lastPal;
            const idx0 = idxF <= 0 ? 0 : (idxF >= lastPal ? lastPal : Math.floor(idxF));
            const idx1 = idx0 < lastPal ? idx0 + 1 : lastPal;
            const t = idxF - idx0;
            const c0 = activePalette[idx0];
            const c1 = activePalette[idx1];
            r = Math.round(c0[0] + (c1[0] - c0[0]) * t);
            g = Math.round(c0[1] + (c1[1] - c0[1]) * t);
            b = Math.round(c0[2] + (c1[2] - c0[2]) * t);
          }
          // Apply dithering
          if (dithering) {
            const threshold = (BAYER_4X4[my & 3][mx & 3] / 16 - 0.5) * 32;
            r = Math.max(0, Math.min(255, Math.round(r + threshold)));
            g = Math.max(0, Math.min(255, Math.round(g + threshold)));
            b = Math.max(0, Math.min(255, Math.round(b + threshold)));
          }

          filled[i] = 1;
          pixelsFilled++;
          const bufIdx = i << 2;
          buffer[bufIdx] = r;
          buffer[bufIdx + 1] = g;
          buffer[bufIdx + 2] = b;
          buffer[bufIdx + 3] = 255;

          // Add neighbors with growth-mode-specific priority
          for (let d = 0; d < 4; d++) {
            const nx = mx + neighborDx[d], ny = my + neighborDy[d];
            if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
              const ni = ny * width + nx;
              if (!filled[ni]) {
                const isEdgePixel = nx === 0 || nx === width - 1 || ny === 0 || ny === height - 1;
                if (branchingFactor < 1 && !isEdgePixel) {
                  if (mainRand() > branchProbability) continue;
                }

                let priority;
                const dist = Math.hypot(nx - halfW, ny - halfH);
                const distRand = (mainRand() - 0.5) * distanceRandomness * (dist / halfW);

                if (growthMode === 'crystal') {
                  priority = dist + (mainRand() - 0.5) * randomness + distRand;
                } else if (growthMode === 'nebula') {
                  priority = (mainRand() - 0.5) * randomness + dist * 0.2 + distRand;
                } else if (growthMode === 'rings') {
                  priority = Math.abs(Math.sin(dist / ringSpacing * Math.PI)) * 5 + (mainRand() - 0.5) * randomness + distRand;
                } else if (growthMode === 'flow') {
                  const angle = flowAngle(nx, ny, width, height, seed);
                  const flowX = Math.cos(angle);
                  const flowY = Math.sin(angle);
                  const outward = (nx - halfW) / halfW;
                  const upward = (ny - halfH) / halfH;
                  const alignment = flowX * outward + flowY * upward;
                  priority = dist - alignment * randomness * 2 + (mainRand() - 0.5) * randomness + distRand;
                } else {
                  priority = dist + (mainRand() - 0.5) * randomness + distRand;
                }
                priority -= (growthRate - 1) * dist;
                pq.pushXY(nx, ny, priority);
              }
            }
          }
        }

        filledPixels += pixelsFilled;

        // Batched progress updates
        const now = Date.now();
        if (now - lastProgressUpdate > progressUpdateInterval) {
          const progressPercent = Math.min(100, Math.floor((filledPixels / totalPixels) * 100));
          const shouldSendPreview = !allRGBMode && !exportMode;
          if (shouldSendPreview && progressPercent > 0) {
            const previewBuffer = buffer.slice();
            self.postMessage({
              preview: true,
              buffer: previewBuffer,
              progress: progressPercent,
              metadata: { width: outputWidth, height: outputHeight, colorSpace, filledPixels, totalPixels }
            }, [previewBuffer.buffer]);
          } else {
            self.postMessage({ progress: progressPercent });
          }
          lastProgressUpdate = now;
        }
      }

      // ─── Continue or finish ───
      const stillGrowing = growthMode === 'fractal'
        ? fractalQueue.length > 0
        : growthMode === 'organic'
          ? filledPixels < totalPixels && colorLen > 0
          : pq.length > 0 && colorLen > 0;

      if (stillGrowing && !isPaused) {
        const progressPercent = Math.min(100, Math.floor((filledPixels / totalPixels) * 100));
        self.postMessage({ progress: progressPercent });
        setTimeout(processBatch, isExport ? 10 : 0);
      } else if (isPaused) {
        // Wait for resume
      } else {
        // Finalize
        if (antiAliasing) {
          applyAntiAliasing(buffer, width, height, 0.3);
        }
        clearColorDistCache();
        self.postMessage({ progress: 100 });
        if (!buffer || buffer.length === 0) {
          self.postMessage({ error: "Failed to generate image - buffer is empty" });
          return;
        }
        try {
          self.postMessage({
            buffer,
            metadata: {
              width: outputWidth,
              height: outputHeight,
              colorSpace,
              patternComplexity: actualPatternComplexity,
              transparent,
              dpi
            }
          }, [buffer.buffer]);
          resumeProcessing = null;
        } catch (err) {
          console.error("Error transferring buffer:", err);
          const bufferCopy = new Uint8ClampedArray(buffer.length);
          bufferCopy.set(buffer);
          self.postMessage({
            buffer: bufferCopy.buffer,
            metadata: {
              width: outputWidth,
              height: outputHeight,
              colorSpace,
              patternComplexity: actualPatternComplexity,
              transparent,
              dpi
            }
          }, [bufferCopy.buffer]);
          resumeProcessing = null;
        }
      }
    }

    resumeProcessing = processBatch;
    processBatch();

  } catch (error) {
    resumeProcessing = null;
    clearColorDistCache();
    console.error("Worker error:", error);
    self.postMessage({ error: error.message || "Unknown error in worker" });
  }
};
