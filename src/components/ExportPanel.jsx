import React from 'react';
import { fieldExportScale } from '../lib/recipe.js';

// What the download will actually contain, in plain words.
function sizeNote(plotted) {
  const r = plotted.recipe;
  if (r.renderMode === 'trace') return '4096 × 4096 px, re-plotted from the recipe. The PDF line is vector.';
  if (r.allRGBMode) return '4096 × 4096 px, every RGB color exactly once.';
  const { factor, size } = fieldExportScale(plotted.width);
  return `${size} × ${size} px. Each pixel of the ${plotted.width} px plot becomes a ${factor} px square.`;
}

const STYLES = [
  { value: 'plate', label: 'Plate', note: 'Plate: the artwork on a paper sheet with its recipe.' },
  { value: 'image', label: 'Image only', note: 'Image only: just the artwork.' },
];

export default function ExportPanel({
  onDownloadPNG,
  onDownloadPDF,
  onGenerate,
  loading,
  exporting,
  plotted,
  settingsChanged,
  exportStyle,
  onExportStyle,
}) {
  const hasArtwork = Boolean(plotted);
  const busy = loading || exporting;
  const style = STYLES.find((s) => s.value === exportStyle) || STYLES[0];

  return (
    <div className="export-panel">
      <button
        className="generate-button"
        type="button"
        onClick={onGenerate}
        disabled={busy}
      >
        {loading ? 'Plotting…' : settingsChanged ? 'Plot the new settings' : 'Generate artwork'}
      </button>

      <div className="export-style" role="group" aria-label="Export style">
        {STYLES.map((s) => (
          <button
            key={s.value}
            type="button"
            className={`export-style-seg${exportStyle === s.value ? ' is-active' : ''}`}
            aria-pressed={exportStyle === s.value}
            onClick={() => onExportStyle(s.value)}
            disabled={exporting}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="export-actions">
        <button
          className="export-button"
          type="button"
          onClick={onDownloadPNG}
          disabled={!hasArtwork || busy}
        >
          {exporting ? 'Exporting…' : 'Download PNG'}
        </button>
        <button
          className="export-button"
          type="button"
          onClick={onDownloadPDF}
          disabled={!hasArtwork || busy}
        >
          {exporting ? 'Exporting…' : 'Download PDF'}
        </button>
      </div>

      <p className="export-note">
        {hasArtwork ? (
          <>
            {sizeNote(plotted)} {style.note}
            {settingsChanged && <><br />Settings changed since this plot. Exports use the plotted recipe.</>}
          </>
        ) : (
          'Nothing to export yet. Plot a piece first.'
        )}
      </p>
    </div>
  );
}
