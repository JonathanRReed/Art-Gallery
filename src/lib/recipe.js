// A recipe is the full set of settings the worker needs to plot a piece.
// The controls, the restore paths (gallery, presets, saved configs), the
// recipe link and the export plate all read the option lists and ranges below,
// so a value the controls cannot produce is never accepted from anywhere else.

export const growthModes = [
  { label: 'Crystal', value: 'crystal' },
  { label: 'Nebula', value: 'nebula' },
  { label: 'Rings', value: 'rings' },
  { label: 'Flow', value: 'flow' },
];
export const seedShapes = [
  { label: 'Point', value: 'point' },
  { label: 'Dual (2 points)', value: 'dual' },
  { label: 'Circle', value: 'circle' },
  { label: 'Line', value: 'line' },
];
export const symmetryModes = [
  { label: 'None', value: 'none' },
  { label: 'Bilateral', value: 'bilateral' },
  { label: 'Quadrantal', value: 'quadrantal' },
  { label: 'Radial (8-fold)', value: 'radial' },
];
export const colorProgressions = [
  { label: 'Sequential', value: 'sequential' },
  { label: 'Shuffled', value: 'shuffled' },
  { label: 'Base Distance', value: 'base-distance' },
  { label: 'Saturation', value: 'saturation' },
  { label: 'Brightness', value: 'brightness' },
];
export const curveTypes = [
  { label: 'Hilbert', value: 'hilbert' },
  { label: 'Morton (Z-order)', value: 'morton' },
  { label: 'Peano', value: 'peano' },
  { label: 'Spiral', value: 'spiral' },
  { label: 'Random Walk', value: 'randomwalk' },
];
export const gradientMaps = [
  { label: 'None (true color)', value: 'none' },
  { label: 'Sunset', value: 'sunset' },
  { label: 'Ocean', value: 'ocean' },
  { label: 'Monochrome', value: 'monochrome' },
  { label: 'Neon', value: 'neon' },
  { label: 'Forest', value: 'forest' },
  { label: 'Magma', value: 'magma' },
];
// In trace mode 'none' draws a full-spectrum hue sweep along the line.
export const traceColorMaps = [
  { label: 'Spectrum (hue sweep)', value: 'none' },
  ...gradientMaps.slice(1),
];
export const patternOptions = [
  { label: 'Small (128)', value: 128 },
  { label: 'Medium (256)', value: 256 },
  { label: 'Large (512)', value: 512 },
  { label: 'Very Large (1024)', value: 1024 },
  { label: 'Ultra (2048)', value: 2048 },
  { label: 'Extreme (4096)', value: 4096 },
];

// Min/max and step for every numeric setting. Sliders snap to their step;
// seeds and the other whole-number settings are integers.
export const RANGES = {
  seed: { min: 0, max: 2147483647, step: 1 },
  branchingFactor: { min: 0, max: 1, step: 0.01 },
  growthRate: { min: 0.1, max: 2, step: 0.01 },
  randomness: { min: 0, max: 50, step: 0.1 },
  distanceRandomness: { min: 0, max: 50, step: 0.1 },
  colorSampleSize: { min: 1, max: 500, step: 1 },
  traceStroke: { min: 0.4, max: 2, step: 0.05 },
  traceDensity: { min: 8, max: 64, step: 1 },
  previewSize: { min: 64, max: 512, step: 64 },
};

export const DEFAULT_RECIPE = Object.freeze({
  renderMode: 'fill',
  curveType: 'hilbert',
  seed: 1,
  growthMode: 'crystal',
  seedShape: 'point',
  symmetryMode: 'quadrantal',
  colorProgression: 'shuffled',
  gradientMap: 'none',
  branchingFactor: 0.5,
  growthRate: 1,
  randomness: 10,
  distanceRandomness: 10,
  colorSampleSize: 100,
  dithering: false,
  antiAliasing: false,
  allRGBMode: false,
  traceStroke: 1,
  traceDensity: 32,
  previewSize: 128,
  patternSize: 128,
});

const ENUMS = {
  renderMode: ['fill', 'trace'],
  curveType: curveTypes.map((o) => o.value),
  growthMode: growthModes.map((o) => o.value),
  seedShape: seedShapes.map((o) => o.value),
  symmetryMode: symmetryModes.map((o) => o.value),
  colorProgression: colorProgressions.map((o) => o.value),
  gradientMap: gradientMaps.map((o) => o.value),
};
const BOOLEANS = ['dithering', 'antiAliasing', 'allRGBMode'];

// The two typed fields had no limits in the old UI (it accepted 60 or -3), and
// saved pieces may carry such values. Restores keep them so the piece
// regenerates exactly; links and the controls stay inside the ranges above.
const UNBOUNDED_ON_RESTORE = ['distanceRandomness', 'colorSampleSize'];

const decimals = (step) => (String(step).split('.')[1] || '').length;

/** Snap a number onto a control's step, exactly as the slider would report it. */
export function snapToStep(key, v) {
  const { min, step } = RANGES[key];
  return Number((min + Math.round((v - min) / step) * step).toFixed(decimals(step)));
}

// A valid value for `key`, or undefined. New seeds are always whole numbers:
// the plotter's random generator reads only the integer part, and a fractional
// seed would index the palette with 1.5. A saved piece keeps the seed it was
// plotted with, fraction included: a few growth formulas read the seed
// directly, so truncating it there would regenerate a different piece.
function numberFor(key, v, restore) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  if (key === 'patternSize') return patternOptions.some((o) => o.value === v) ? v : undefined;
  const r = RANGES[key];
  if (key === 'seed' && !restore) v = Math.trunc(v);
  if (restore && UNBOUNDED_ON_RESTORE.includes(key)) return v;
  if (v < r.min || v > r.max) return undefined;
  if (key === 'previewSize') return v % r.step === 0 ? v : undefined;
  // Saved pieces keep the value they were plotted with. The two typed fields
  // take any number in range (the box plots 10.25 as 10.25), so a link carries
  // them exactly; slider values from a link land on the slider's step.
  if (restore || UNBOUNDED_ON_RESTORE.includes(key)) return v;
  return snapToStep(key, v);
}

function normalize(input, restore) {
  const out = { ...DEFAULT_RECIPE };
  if (!input || typeof input !== 'object') return out;
  const src = { ...input };
  // Older saved gallery items store the plot size as exportSize.
  if (src.previewSize === undefined && src.exportSize !== undefined) src.previewSize = src.exportSize;
  for (const key of Object.keys(DEFAULT_RECIPE)) {
    const v = src[key];
    if (ENUMS[key]) {
      if (ENUMS[key].includes(v)) out[key] = v;
    } else if (BOOLEANS.includes(key)) {
      if (typeof v === 'boolean') out[key] = v;
    } else {
      const n = numberFor(key, v, restore);
      if (n !== undefined) out[key] = n;
    }
  }
  return out;
}

/**
 * Turn anything recipe-shaped (decoded link fields, a preset) into a complete
 * recipe inside today's ranges. Missing or invalid fields fall back to the
 * defaults; sliders land on their step. Never throws.
 */
export function normalizeRecipe(input) {
  return normalize(input, false);
}

/**
 * Like normalizeRecipe, for the visitor's own saved gallery pieces and configs:
 * keeps every value the earlier UI could save, so the piece regenerates exactly.
 */
export function restoreRecipe(input) {
  return normalize(input, true);
}

/** Settings a recipe link cannot carry exactly (values only older saves can hold). */
export function unlinkableFields(recipe) {
  const strict = normalizeRecipe(recipe);
  const kept = restoreRecipe(recipe);
  return Object.keys(DEFAULT_RECIPE).filter((k) => strict[k] !== kept[k]);
}

export function sameRecipe(a, b) {
  if (!a || !b) return false;
  return Object.keys(DEFAULT_RECIPE).every((k) => a[k] === b[k]);
}

// ── Recipe links ────────────────────────────────────────────────
// ?v=1&mode=trace&curve=hilbert&seed=1337… Short, readable keys; booleans as 1/0.
export const RECIPE_LINK_VERSION = '1';
const URL_KEYS = [
  ['mode', 'renderMode'],
  ['curve', 'curveType'],
  ['seed', 'seed'],
  ['growth', 'growthMode'],
  ['shape', 'seedShape'],
  ['sym', 'symmetryMode'],
  ['order', 'colorProgression'],
  ['map', 'gradientMap'],
  ['branch', 'branchingFactor'],
  ['rate', 'growthRate'],
  ['rand', 'randomness'],
  ['drand', 'distanceRandomness'],
  ['sample', 'colorSampleSize'],
  ['dither', 'dithering'],
  ['aa', 'antiAliasing'],
  ['allrgb', 'allRGBMode'],
  ['stroke', 'traceStroke'],
  ['detail', 'traceDensity'],
  ['size', 'previewSize'],
  ['pattern', 'patternSize'],
];
const NUMERIC = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i;

export function recipeQuery(recipe) {
  const r = normalizeRecipe(recipe);
  const q = new URLSearchParams({ v: RECIPE_LINK_VERSION });
  for (const [short, key] of URL_KEYS) {
    const v = r[key];
    q.set(short, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
  }
  return q.toString();
}

export function recipeLink(recipe, origin) {
  return `${origin}/?${recipeQuery(recipe)}#generator`;
}

/** Read a recipe from a query string. Returns null when there is none. Never throws. */
export function recipeFromQuery(search) {
  try {
    const q = new URLSearchParams(search);
    if (q.get('v') !== RECIPE_LINK_VERSION) return null;
    const raw = {};
    for (const [short, key] of URL_KEYS) {
      const s = q.get(short);
      if (s === null) continue;
      if (BOOLEANS.includes(key)) {
        if (s === '1' || s === 'true') raw[key] = true;
        else if (s === '0' || s === 'false') raw[key] = false;
      } else if (ENUMS[key]) {
        raw[key] = s;
      } else if (NUMERIC.test(s)) {
        raw[key] = Number(s);
      }
    }
    return normalizeRecipe(raw);
  } catch {
    return null;
  }
}

// ── Describing a recipe (plate caption) ─────────────────────────
const labelOf = (list, v) => list.find((o) => o.value === v)?.label ?? String(v);

/** Integer factor and final pixel size of a color-field export. */
export function fieldExportScale(plotSize, target = 4096) {
  const factor = Math.max(1, Math.floor(target / plotSize));
  return { factor, size: plotSize * factor };
}

/**
 * The rows printed in the plate's title block: everything that reproduces the
 * piece, in the controls' own words. Settings the render mode ignores are left
 * out, because they do not change the drawing.
 */
export function recipeRows(recipe) {
  const r = restoreRecipe(recipe);
  if (r.renderMode === 'trace') {
    return [
      ['Render', 'Line trace'],
      ['Curve', labelOf(curveTypes, r.curveType)],
      ['Seed', String(r.seed)],
      ['Color', labelOf(traceColorMaps, r.gradientMap)],
      ['Detail', String(r.traceDensity)],
      ['Line weight', String(r.traceStroke)],
    ];
  }
  if (r.allRGBMode) {
    return [
      ['Render', 'AllRGB'],
      ['Seed', String(r.seed)],
    ];
  }
  const finish = [r.dithering && 'Dithering', r.antiAliasing && 'Anti-aliasing'].filter(Boolean).join(', ') || 'None';
  return [
    ['Render', 'Color field'],
    ['Curve', labelOf(curveTypes, r.curveType)],
    ['Seed', String(r.seed)],
    ['Plot size', `${r.previewSize} px`],
    ['Pattern size', String(r.patternSize)],
    ['Growth', labelOf(growthModes, r.growthMode)],
    ['Seed shape', labelOf(seedShapes, r.seedShape)],
    ['Symmetry', labelOf(symmetryModes, r.symmetryMode)],
    ['Color order', labelOf(colorProgressions, r.colorProgression)],
    ['Gradient map', labelOf(gradientMaps, r.gradientMap)],
    ['Branching', String(r.branchingFactor)],
    ['Growth rate', String(r.growthRate)],
    ['Randomness', String(r.randomness)],
    ['Dist. randomness', String(r.distanceRandomness)],
    ['Sample size', String(r.colorSampleSize)],
    ['Finish', finish],
  ];
}

/** A short title for a plate: "Hilbert color field", "Spiral line trace", "AllRGB". */
export function recipeTitle(recipe) {
  const r = restoreRecipe(recipe);
  if (r.renderMode !== 'trace' && r.allRGBMode) return 'AllRGB';
  const curve = labelOf(curveTypes, r.curveType).replace(/ \(.*\)$/, '');
  return `${curve} ${r.renderMode === 'trace' ? 'line trace' : 'color field'}`;
}
