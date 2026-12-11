import React, { useRef, useEffect, useState, useCallback, useId } from 'react';
import {
  growthModes, seedShapes, symmetryModes, colorProgressions, curveTypes,
  gradientMaps, traceColorMaps, patternOptions, RANGES,
} from '../lib/recipe.js';

// Option lists and ranges live in ../lib/recipe.js so the recipe link and the
// restore paths accept exactly what these controls can produce.
const clampTo = (key, v, { integer = false } = {}) => {
  const { min, max } = RANGES[key];
  if (!Number.isFinite(v)) return min;
  const n = integer ? Math.trunc(v) : v;
  return Math.min(max, Math.max(min, n));
};

// Space and Enter on a focused control do that control's own job, and R types
// an R in a text field, so the shortcuts only apply when focus is elsewhere.
const INTERACTIVE = 'a[href], button, input, select, textarea, summary, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="link"], [role="checkbox"], [role="switch"], [role="tab"], [role="menuitem"], [role="slider"], [tabindex]:not([tabindex="-1"])';
function focusIsOnControl(target) {
  return target instanceof Element && Boolean(target.closest(INTERACTIVE));
}
// Fields where a letter key types or picks an option.
const NON_TEXT_INPUTS = ['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image'];
function focusTakesLetters(target) {
  if (!(target instanceof Element)) return false;
  if (target.closest('textarea, select, [contenteditable]:not([contenteditable="false"])')) return true;
  return target.tagName === 'INPUT' && !NON_TEXT_INPUTS.includes(target.type);
}

const renderModeSegments = [
  {
    value: 'fill',
    label: 'Color field',
    icon: (
      <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
        <rect x="2" y="2" width="4" height="4" />
        <rect x="8" y="2" width="4" height="4" opacity="0.5" />
        <rect x="14" y="2" width="4" height="4" />
        <rect x="2" y="8" width="4" height="4" opacity="0.5" />
        <rect x="8" y="8" width="4" height="4" />
        <rect x="14" y="8" width="4" height="4" opacity="0.5" />
        <rect x="2" y="14" width="4" height="4" />
        <rect x="8" y="14" width="4" height="4" opacity="0.5" />
        <rect x="14" y="14" width="4" height="4" />
      </svg>
    ),
  },
  {
    value: 'trace',
    label: 'Line trace',
    icon: (
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="square" strokeLinejoin="miter" aria-hidden="true">
        <path d="M3 5h4V9H3v6h4v-4h6v4h4V9h-4V5h4" />
      </svg>
    ),
  },
];
const tooltips = {
  seed: "The seed controls randomness in color fields and random walks. Other line traces use the curve, detail, weight and color.",
  patternSize: "Controls the complexity and detail level of the generated pattern. Larger values create more intricate patterns but take longer to generate. The 'Extreme' option may cause slow performance on some devices.",
  growthMode: {
    crystal: "Grows outward from the center by distance, forming crystalline, radial structures.",
    nebula: "Near-random growth priority produces cloud-like, organic shapes with diffused edges.",
    rings: "Priority follows a sine of the radius, generating concentric rings and orbital bands.",
    flow: "Growth follows a deterministic flow field, so structure streams along curving currents.",
  },
  seedShape: {
    point: "Starts growth from a single point at the center.",
    dual: "Begins with two seed points for symmetrical growth.",
    circle: "Begins with a circular boundary that expands outward.",
    line: "Initiates growth from a horizontal line across the center.",
  },
  branchingFactor: "Controls how much the pattern branches out. Higher values create more complex, tree-like structures.",
  growthRate: "Determines how quickly the pattern expands. Higher values create more rapid, expansive growth.",
  randomness: "Adds variability to the pattern. Higher values create more chaotic, unpredictable results.",
  colorProgression: {
    sequential: "Colors follow a strict sequence based on their position in the RGB space.",
    shuffled: "Colors are randomly arranged while maintaining visual coherence.",
    'base-distance': "Colors are distributed based on their distance from a base color.",
    saturation: "Sorts the palette by saturation for an AllRGB-style flow.",
    brightness: "Sorts the palette by brightness intensity.",
  },
  curveType: {
    hilbert: "A space-filling curve that preserves locality well, creating smoother color transitions.",
    morton: "Also known as Z-order, interleaves bits into blocky, quadrant-based color regions.",
    peano: "A 3×3 recursive space-filling curve, a denser, more woven color path than Hilbert.",
    spiral: "Archimedean-spiral ordering from the center outward, so color winds out in rings.",
    randomwalk: "Orders color by a constrained, DLA-style random walk for organic, unpredictable transitions.",
  },
  gradientMap: {
    none: "Keeps the full-spectrum generated color untouched.",
    sunset: "Remaps colors by brightness through a warm sunset palette.",
    ocean: "Remaps colors by brightness through a cool ocean palette.",
    monochrome: "Remaps colors by brightness to a black-to-white ramp.",
    neon: "Remaps colors by brightness through a high-saturation neon palette.",
    forest: "Remaps colors by brightness through a deep-to-light green palette.",
    magma: "Remaps colors by brightness through a magma (black-purple-orange) palette.",
  },
  dithering: "Ordered (Bayer) dithering adds fine tonal texture and softens color banding.",
  antiAliasing: "Edge-preserving smoothing that softens harsh boundaries between color regions.",
  symmetryMode: {
    none: "No symmetry applied. The pattern grows freely in all directions.",
    bilateral: "Mirror symmetry along a central axis, like a butterfly's wings.",
    quadrantal: "Four-way symmetry, mirrored in four quadrants from the center.",
    radial: "Eight-fold rotational symmetry radiating from the center point. Slower on large exports.",
  },
  distanceRandomness: "Controls random variation in the distance calculations. Higher values create more organic, less mathematical patterns.",
  colorSampleSize: "How many colors the plotter compares when it picks each pixel's color on plots larger than 512 px. Color fields here are 512 px or smaller and compare all of them, exports scale the plot up, and AllRGB ignores the setting, so this does not change the picture. It is kept in the recipe so older saved pieces regenerate exactly.",
  previewSize: "Sets the resolution of the preview. Higher values show more detail but take longer to generate.",
  allRGBMode: "When enabled, forces a 4096×4096 AllRGB generation where every RGB color appears exactly once.",
  renderMode: {
    fill: "Color field: fills every pixel along the traversal curve with a different color. Dense, painterly output.",
    trace: "Line trace: strokes the traversal curve itself as one continuous colored line, advancing color along its length. Clean, plotted line art.",
  },
  traceStroke: "Line weight of the traced curve. Higher is bolder.",
  traceDensity: "How many cells the curve fills per side. Higher is finer and more intricate, lower is bolder. Snaps to the nearest value each curve can tile.",
  traceColorMap: "Colors the line as it advances along the curve. 'Spectrum' sweeps the full hue wheel; the others ride a themed gradient.",
};

function LabelWithTooltip({ children, tooltip }) {
  const tipId = useId();
  return (
    <span className="tooltip-wrapper">
      <span>{children}</span>
      <span
        className="info-icon"
        tabIndex={0}
        role="img"
        aria-label="More information"
        aria-describedby={tipId}
      >
        i
      </span>
      <span className="tooltip" role="tooltip" id={tipId}>{tooltip}</span>
    </span>
  );
}

function CollapsibleSection({ title, children, defaultOpen = true }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="panel-section-collapsible">
      <button
        type="button"
        className="section-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span className={`section-chevron${open ? ' open' : ''}`} aria-hidden="true">&#9654;</span>
        <span className="section-heading-sm">{title}</span>
      </button>
      {open && <div className="section-body">{children}</div>}
    </div>
  );
}

// A quick visual choice alongside the native palette menu.
const swatches = {
  none: '#f52c2c, #f5f52c, #2cf52c, #2cf5f5, #2c2cf5, #f52cf5, #f52cb2',
  sunset: '#ff0055, #f30, #f60, #f90, #fc3, #ff6, #c69, #639',
  ocean: '#001f3f, #004d7a, #007acc, #39f, #66b2ff, #9cf, #cce5ff, #e6f7ff',
  monochrome: '#000, #333, #666, #999, #ccc, #e6e6e6, #f5f5f5, #fff',
  neon: '#f0f, #0ff, #0f0, #ff0, #ff0055, #a0f, #05f, #f50',
  forest: '#0b1d0b, #1c4a1c, #2e7d32, #4caf50, #81c784, #c8e6c9',
  magma: '#000004, #3b0f70, #8c298b, #de4966, #f97743, #fccb4a',
};

function SelectControl({ id, label, value, onChange, options, tooltipMap, loading, getLabel }) {
  const tooltip = tooltipMap?.[value] || tooltipMap;
  return (
    <div className="control-row">
      <label htmlFor={id} className="control-label">
        <LabelWithTooltip tooltip={tooltip}>{label}</LabelWithTooltip>
      </label>
      <select
        id={id}
        className="control-select"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={loading}
        title={getLabel ? getLabel(options, value) : undefined}
      >
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>{opt.label}</option>
        ))}
      </select>
      {(options === gradientMaps || options === traceColorMaps) && (
        <div className="palette" role="group" aria-label="Palette">
          {options.map((option) => (
            <button key={option.value} type="button"
              style={{ backgroundImage: `linear-gradient(120deg, ${swatches[option.value]})` }}
              title={option.label} aria-label={option.label}
              aria-pressed={value === option.value}
              disabled={loading} onClick={() => onChange(option.value)} />
          ))}
        </div>
      )}
    </div>
  );
}

function RangeControl({ id, label, value, onChange, min, max, step, tooltip, loading, ariaLabel }) {
  return (
    <div className="control-row">
      <label htmlFor={id} className="control-label">
        <LabelWithTooltip tooltip={tooltip}>{label}</LabelWithTooltip>
      </label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="control-range"
        disabled={loading}
        aria-label={ariaLabel || label}
      />
      <output htmlFor={id}>{value}</output>
    </div>
  );
}

// Prominent segmented switch for the two render modes - the primary creative choice.
function ModeToggle({ value, onChange, loading }) {
  return (
    <div className="mode-toggle" role="group" aria-label="Render mode">
      {renderModeSegments.map((seg) => (
        <button
          key={seg.value}
          type="button"
          className={`mode-seg${value === seg.value ? ' is-active' : ''}`}
          aria-pressed={value === seg.value}
          onClick={() => onChange(seg.value)}
          disabled={loading}
          title={tooltips.renderMode[seg.value]}
        >
          <span className="mode-seg-icon">{seg.icon}</span>
          <span className="mode-seg-text">
            <span className="mode-seg-label">{seg.label}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

function ControlsPanel({
  curveType, setCurveType,
  seed, setSeed,
  previewSize, setPreviewSize,
  symmetryMode, setSymmetryMode,
  distanceRandomness, setDistanceRandomness,
  colorSampleSize, setColorSampleSize,
  onRandomizeSeed, onGenerate, onRevert, settingsChanged, exporting, hasPlot,
  loading,
  growthMode, setGrowthMode,
  seedShape, setSeedShape,
  colorProgression, setColorProgression,
  branchingFactor, setBranchingFactor,
  growthRate, setGrowthRate,
  randomness, setRandomness,
  patternSize, setPatternSize,
  gradientMap, setGradientMap,
  dithering, setDithering,
  antiAliasing, setAntiAliasing,
  allRGBMode, setAllRGBMode,
  renderMode, setRenderMode,
  traceStroke, setTraceStroke,
  traceDensity, setTraceDensity,
}) {
  const isTrace = renderMode === 'trace';
  const seedInputRef = useRef(null);

  const getSelectedLabel = (options, value) =>
    options.find((opt) => opt.value === value)?.label || value;

  const handleKeyDown = useCallback((e) => {
    // Leave browser and system shortcuts (Cmd+R, Ctrl+Space…) alone.
    if (document.querySelector('dialog[open]') || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;

    if (e.code === 'Space' && !loading && !exporting && !focusIsOnControl(e.target)) {
      e.preventDefault();
      onGenerate();
    }
    if (e.code === 'KeyR' && !loading && !focusTakesLetters(e.target)) {
      e.preventDefault();
      onRandomizeSeed();
      seedInputRef.current?.focus();
    }
  }, [loading, exporting, onGenerate, onRandomizeSeed]);

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  // Stage a visible variation. Revert keeps the current plot and its recipe.
  function remix() {
    const different = (options, current) => {
      const choices = options.filter((option) => option.value !== current);
      return choices[Math.floor(Math.random() * choices.length)].value;
    };
    setCurveType(different(curveTypes, curveType));
    setGradientMap(different(gradientMaps, gradientMap));
  }

  const dispatchToggleSettings = () => {
    window.dispatchEvent(new CustomEvent('toggle-settings-panel'));
  };

  const dispatchShowSaveDialog = () => {
    window.dispatchEvent(new CustomEvent('show-save-dialog'));
  };

  return (
    <div className="panel-container">
      <ModeToggle value={renderMode} onChange={setRenderMode} loading={loading} />

      <div className="seed-control-row">
        <div className="seed-input-wrap">
          <label htmlFor="seed-input" className="control-label">
            <LabelWithTooltip tooltip={tooltips.seed}>Seed</LabelWithTooltip>
          </label>
          <input
            ref={seedInputRef}
            id="seed-input"
            type="number"
            className="control-input"
            value={seed}
            min={RANGES.seed.min}
            max={RANGES.seed.max}
            step={RANGES.seed.step}
            onChange={(e) => setSeed(clampTo('seed', Number(e.target.value), { integer: true }))}
            disabled={loading}
            placeholder="Seed"
          />
        </div>
        <button
          className="dice-button"
          type="button"
          onClick={onRandomizeSeed}
          title="Randomize Seed (R)"
          disabled={loading}
          aria-label="Randomize seed"
        >
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M3 6h3c5 0 7 12 12 12h3m-4-4 4 4-4 4M3 18h3c2 0 3-2 4-3m4-6c1-2 2-3 4-3h3m-4-4 4 4-4 4"/>
          </svg>
          Randomize
        </button>
      </div>

      {/* Line / Trace - the only relevant knobs when stroking the curve */}
      {isTrace && (
        <CollapsibleSection title="Line" defaultOpen={true}>
          <SelectControl
            id="curve-type-select"
            label="Curve"
            value={curveType}
            onChange={setCurveType}
            options={curveTypes}
            tooltipMap={tooltips.curveType}
            loading={loading}
            getLabel={getSelectedLabel}
          />
          <SelectControl
            id="trace-color-select"
            label="Color"
            value={gradientMap}
            onChange={setGradientMap}
            options={traceColorMaps}
            tooltipMap={tooltips.traceColorMap}
            loading={loading}
            getLabel={getSelectedLabel}
          />
          <RangeControl
            id="trace-density-range"
            label="Detail"
            value={traceDensity}
            onChange={setTraceDensity}
            min={RANGES.traceDensity.min}
            max={RANGES.traceDensity.max}
            step={RANGES.traceDensity.step}
            tooltip={tooltips.traceDensity}
            loading={loading}
          />
          <RangeControl
            id="trace-stroke-range"
            label="Line weight"
            value={traceStroke}
            onChange={setTraceStroke}
            min={RANGES.traceStroke.min}
            max={RANGES.traceStroke.max}
            step={RANGES.traceStroke.step}
            tooltip={tooltips.traceStroke}
            loading={loading}
          />
        </CollapsibleSection>
      )}

      {/* Color & Symmetry (color-field mode only) */}
      {!isTrace && (
      <CollapsibleSection title="Color and symmetry" defaultOpen={true}>
        <SelectControl
          id="curve-type-select"
          label="Curve"
          value={curveType}
          onChange={setCurveType}
          options={curveTypes}
          tooltipMap={tooltips.curveType}
          loading={loading}
          getLabel={getSelectedLabel}
        />

        <SelectControl
          id="gradient-map-select"
          label="Gradient map"
          value={gradientMap}
          onChange={setGradientMap}
          options={gradientMaps}
          tooltipMap={tooltips.gradientMap}
          loading={loading || allRGBMode}
          getLabel={getSelectedLabel}
        />

        <SelectControl
          id="color-progression-select"
          label="Color progression"
          value={colorProgression}
          onChange={setColorProgression}
          options={colorProgressions}
          tooltipMap={tooltips.colorProgression}
          loading={loading}
          getLabel={getSelectedLabel}
        />

        <SelectControl
          id="symmetry-mode-select"
          label="Symmetry"
          value={symmetryMode}
          onChange={setSymmetryMode}
          options={symmetryModes}
          tooltipMap={tooltips.symmetryMode}
          loading={loading}
          getLabel={getSelectedLabel}
        />
      </CollapsibleSection>
      )}

      {/* Growth Parameters (color-field mode only) */}
      {!isTrace && (
      <CollapsibleSection title="Growth" defaultOpen={false}>
        <SelectControl
          id="growth-mode-select"
          label="Growth mode"
          value={growthMode}
          onChange={setGrowthMode}
          options={growthModes}
          tooltipMap={tooltips.growthMode}
          loading={loading}
          getLabel={getSelectedLabel}
        />

        <SelectControl
          id="seed-shape-select"
          label="Seed shape"
          value={seedShape}
          onChange={setSeedShape}
          options={seedShapes}
          tooltipMap={tooltips.seedShape}
          loading={loading}
          getLabel={getSelectedLabel}
        />

        <RangeControl
          id="branching-factor-range"
          label="Branching factor"
          value={branchingFactor}
          onChange={setBranchingFactor}
          min={RANGES.branchingFactor.min}
          max={RANGES.branchingFactor.max}
          step={RANGES.branchingFactor.step}
          tooltip={tooltips.branchingFactor}
          loading={loading}
        />

        <RangeControl
          id="growth-rate-range"
          label="Growth rate"
          value={growthRate}
          onChange={setGrowthRate}
          min={RANGES.growthRate.min}
          max={RANGES.growthRate.max}
          step={RANGES.growthRate.step}
          tooltip={tooltips.growthRate}
          loading={loading}
        />

        <RangeControl
          id="randomness-range"
          label="Randomness"
          value={randomness}
          onChange={setRandomness}
          min={RANGES.randomness.min}
          max={RANGES.randomness.max}
          step={RANGES.randomness.step}
          tooltip={tooltips.randomness}
          loading={loading}
        />
      </CollapsibleSection>
      )}

      {/* Finish / Effects (color-field mode only) - off in AllRGB to keep output exact */}
      {!isTrace && (
      <CollapsibleSection title="Finish" defaultOpen={false}>
        {allRGBMode && (
          <p className="finish-note">Finish effects are off in AllRGB mode to keep every color exact.</p>
        )}
        <div className="control-row allrgb-toggle">
          <label className="control-label">
            <LabelWithTooltip tooltip={tooltips.dithering}>
              Dithering
            </LabelWithTooltip>
          </label>
          <button
            type="button"
            className={`gallery-action-btn toggle-btn${dithering ? ' active' : ''}`}
            onClick={() => setDithering((v) => !v)}
            disabled={loading || allRGBMode}
            aria-pressed={dithering}
            aria-label={`Dithering ${dithering ? 'on' : 'off'}`}
          >
            {dithering ? 'On' : 'Off'}
          </button>
        </div>

        <div className="control-row allrgb-toggle">
          <label className="control-label">
            <LabelWithTooltip tooltip={tooltips.antiAliasing}>
              Anti-aliasing
            </LabelWithTooltip>
          </label>
          <button
            type="button"
            className={`gallery-action-btn toggle-btn${antiAliasing ? ' active' : ''}`}
            onClick={() => setAntiAliasing((v) => !v)}
            disabled={loading || allRGBMode}
            aria-pressed={antiAliasing}
            aria-label={`Anti-aliasing ${antiAliasing ? 'on' : 'off'}`}
          >
            {antiAliasing ? 'On' : 'Off'}
          </button>
        </div>
      </CollapsibleSection>
      )}

      <CollapsibleSection title="Advanced" defaultOpen={false}>
        {!isTrace && (
        <div className="control-row">
          <label htmlFor="distance-randomness-input" className="control-label">
            <LabelWithTooltip tooltip={tooltips.distanceRandomness}>
              Distance randomness
            </LabelWithTooltip>
          </label>
          <input
            id="distance-randomness-input"
            type="number"
            min={RANGES.distanceRandomness.min}
            max={RANGES.distanceRandomness.max}
            step={RANGES.distanceRandomness.step}
            value={distanceRandomness}
            onChange={(e) => setDistanceRandomness(clampTo('distanceRandomness', Number(e.target.value)))}
            className="control-input"
            disabled={loading}
            placeholder="Distance Randomness"
          />
        </div>
        )}

        {!isTrace && (
        <div className="control-row">
          <label htmlFor="color-sample-size-input" className="control-label">
            <LabelWithTooltip tooltip={tooltips.colorSampleSize}>
              Color sample size
            </LabelWithTooltip>
          </label>
          <input
            id="color-sample-size-input"
            type="number"
            min={RANGES.colorSampleSize.min}
            max={RANGES.colorSampleSize.max}
            step={RANGES.colorSampleSize.step}
            value={colorSampleSize}
            onChange={(e) => setColorSampleSize(clampTo('colorSampleSize', Number(e.target.value), { integer: true }))}
            className="control-input"
            disabled={loading}
            placeholder="Color Sample Size"
          />
        </div>
        )}

        <RangeControl
          id="preview-size-range"
          label="Preview size"
          value={previewSize}
          onChange={setPreviewSize}
          min={RANGES.previewSize.min}
          max={RANGES.previewSize.max}
          step={RANGES.previewSize.step}
          tooltip={tooltips.previewSize}
          loading={loading}
        />
        <SelectControl
          id="pattern-size-select"
          label="Pattern size"
          value={patternSize}
          onChange={(v) => setPatternSize(Number(v))}
          options={patternOptions}
          tooltipMap={tooltips.patternSize}
          loading={loading}
          getLabel={getSelectedLabel}
        />

        {!isTrace && setAllRGBMode && (
          <div className="control-row allrgb-toggle">
            <label className="control-label">
              <LabelWithTooltip tooltip={tooltips.allRGBMode}>
                AllRGB Mode
              </LabelWithTooltip>
            </label>
            <button
              type="button"
              className={`gallery-action-btn toggle-btn${allRGBMode ? ' active' : ''}`}
              onClick={() => setAllRGBMode((v) => !v)}
              disabled={loading}
              aria-pressed={allRGBMode}
              aria-label={`AllRGB mode ${allRGBMode ? 'on' : 'off'}`}
            >
              {allRGBMode ? 'On' : 'Off'}
            </button>
          </div>
        )}
      </CollapsibleSection>
      <div className="plot-actions">
        {settingsChanged ? (
          <button type="button" className="gallery-action-btn" onClick={onRevert}>Revert</button>
        ) : hasPlot && (isTrace || !allRGBMode) && (
          <button type="button" className="gallery-action-btn" onClick={remix}
            title="Pick a different curve and color" disabled={loading || exporting}>Remix</button>
        )}
        <button className="generate-button" type="button" onClick={onGenerate}
          disabled={loading || exporting} title="Generate artwork (Space)">
          {loading ? 'Plotting…' : settingsChanged ? 'Plot the new settings' : 'Generate artwork'}
        </button>
      </div>
      <div className="control-actions-bar">
        <button
          onClick={dispatchToggleSettings}
          className="gallery-action-btn"
          type="button"
          title="Saved to browser's local storage"
          disabled={loading}
        >
          Load Config
        </button>
        <button
          onClick={dispatchShowSaveDialog}
          className="gallery-action-btn"
          type="button"
          title="Save current generation settings for later use"
          disabled={loading}
        >
          Save Config
        </button>
      </div>

    </div>
  );
}

export default React.memo(ControlsPanel);
