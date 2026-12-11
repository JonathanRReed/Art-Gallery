import React from 'react';
import { fieldExportScale } from '../lib/recipe.js';

function sizeNote(plotted) {
  const r = plotted.recipe;
  if (r.renderMode === 'trace') return '4096 × 4096 px PNG or vector PDF.';
  if (r.allRGBMode) return '4096 × 4096 px, every RGB color exactly once.';
  const { size } = fieldExportScale(plotted.width);
  return `${size} × ${size} px.`;
}

const STYLES = [
  { value: 'plate', label: 'Plate', note: 'Includes the recipe.' },
  { value: 'image', label: 'Image only', note: '' },
];

function ExportPanel({
  onDownloadPNG,
  onDownloadPDF,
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

export default React.memo(ExportPanel);
