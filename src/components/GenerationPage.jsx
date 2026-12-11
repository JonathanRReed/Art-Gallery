import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import ControlsPanel from './ControlsPanel.jsx';
import PreviewCanvas from './PreviewCanvas.jsx';
import ExportPanel from './ExportPanel.jsx';
import { normalizeRecipe, restoreRecipe, unlinkableFields, recipeFromQuery, recipeLink, recipeTitle, sameRecipe } from '../lib/recipe.js';
import { studies } from '../data/studies';

const NORMALIZED_STUDIES = studies.map((s) => ({
  name: s.name,
  recipe: normalizeRecipe(s.params),
}));

function studyCacheKey(params, size) {
  return JSON.stringify([
    params.renderMode || 'fill',
    params.curveType,
    params.seed,
    params.growthMode,
    params.seedShape,
    params.symmetryMode,
    params.colorProgression,
    params.gradientMap,
    params.branchingFactor,
    params.growthRate,
    params.randomness,
    params.distanceRandomness,
    params.colorSampleSize,
    Boolean(params.dithering),
    Boolean(params.antiAliasing),
    Boolean(params.allRGBMode),
    params.traceStroke,
    params.traceDensity,
    size,
    params.patternSize,
  ]);
}

// The message the worker needs to plot a recipe on screen.
function workerMessage(recipe) {
  // AllRGB is a color-field option: it plots every color once, at 4096 × 4096.
  // A line trace ignores it, even if the switch was left on in Color Field.
  const allRGB = recipe.allRGBMode && recipe.renderMode !== 'trace';
  const size = allRGB ? 4096 : recipe.previewSize;
  return {
    width: size,
    height: size,
    // Unchanged: new seeds are already whole numbers (the controls and links
    // see to that), and a piece saved with a fractional seed must be plotted
    // with it to regenerate exactly.
    seed: recipe.seed,
    distanceRandomness: recipe.distanceRandomness,
    colorSampleSize: recipe.colorSampleSize,
    curveType: recipe.curveType,
    growthMode: recipe.growthMode,
    seedShape: recipe.seedShape,
    symmetryMode: recipe.symmetryMode,
    colorProgression: recipe.colorProgression,
    branchingFactor: recipe.branchingFactor,
    growthRate: recipe.growthRate,
    randomness: recipe.randomness,
    gradientMap: recipe.gradientMap,
    dithering: recipe.dithering,
    antiAliasing: recipe.antiAliasing,
    patternComplexity: allRGB ? 4096 : recipe.patternSize,
    previewMode: !allRGB,
    allRGBMode: allRGB,
    renderMode: recipe.renderMode,
    traceStroke: recipe.traceStroke,
    traceDensity: recipe.traceDensity,
  };
}

// A trace is geometry, so the on-screen preview is plotted at the size it is
// shown (CSS width × device pixel ratio, capped) instead of stretching the
// small plot. The plot itself, and what is saved to the gallery, stay small.
const TRACE_DISPLAY_CAP = 2048;
function traceDisplaySize(canvas, plotSize) {
  const cssWidth = canvas?.clientWidth || 0;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  return Math.min(TRACE_DISPLAY_CAP, Math.max(plotSize, Math.round(cssWidth * dpr)));
}

// A reference study keeps its name on the plate; anything else is named by its method.
function plateTitle(recipe) {
  const study = NORMALIZED_STUDIES.find((s) => sameRecipe(s.recipe, recipe));
  return study ? study.name : recipeTitle(recipe);
}

function saveToGallery({ imageDataUrl, params }) {
  try {
    if (typeof params !== 'object') {
      console.error('Invalid params object for gallery save');
      return;
    }

    const gallery = JSON.parse(localStorage.getItem('gallery') || '[]');
    const itemToSave = { imageDataUrl, params, savedAt: Date.now() };
    gallery.unshift(itemToSave);

    const serialized = JSON.stringify(gallery);
    if (serialized === undefined) {
      console.warn('gallery item serializes to undefined');
      return;
    }

    localStorage.setItem('gallery', serialized);
    return true;
  } catch (error) {
    console.error('Error saving to gallery:', error);
  }
}

export default function GenerationPage() {
  // Only a fresh visit starts with a study. Link defaults stay unchanged.
  const D = studies.find((study) => study.id === 'hilbert-bloom').params;
  const [curveType, setCurveType] = useState(D.curveType);
  const [seed, setSeed] = useState(D.seed);
  const [loading, setLoading] = useState(false);
  const [imageData, setImageData] = useState(null);
  const [imageMeta, setImageMeta] = useState(null);
  const [previewSize, setPreviewSize] = useState(D.previewSize);
  const [patternSize, setPatternSize] = useState(D.patternSize);
  const [distanceRandomness, setDistanceRandomness] = useState(D.distanceRandomness);
  const [colorSampleSize, setColorSampleSize] = useState(D.colorSampleSize);
  const [growthMode, setGrowthMode] = useState(D.growthMode);
  const [seedShape, setSeedShape] = useState(D.seedShape);
  const [symmetryMode, setSymmetryMode] = useState(D.symmetryMode);
  const [colorProgression, setColorProgression] = useState(D.colorProgression);
  const [branchingFactor, setBranchingFactor] = useState(D.branchingFactor);
  const [growthRate, setGrowthRate] = useState(D.growthRate);
  const [randomness, setRandomness] = useState(D.randomness);
  const [gradientMap, setGradientMap] = useState(D.gradientMap);
  const [dithering, setDithering] = useState(D.dithering);
  const [antiAliasing, setAntiAliasing] = useState(D.antiAliasing);
  const [isPaused, setIsPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [allRGBMode, setAllRGBMode] = useState(D.allRGBMode);
  const [renderMode, setRenderMode] = useState(D.renderMode); // 'fill' (color field) | 'trace' (line)
  const [traceStroke, setTraceStroke] = useState(D.traceStroke); // line weight multiplier
  const [traceDensity, setTraceDensity] = useState(D.traceDensity); // curve cells per side
  // The last finished plot: the exact recipe of the job that drew it, and its pixels.
  // Exports, the recipe link and Save to Gallery all read this, never the live controls.
  const [plotted, setPlotted] = useState(null);
  // Size of the sharp on-screen trace, when the preview shows one (else null).
  const [displaySize, setDisplaySize] = useState(null);
  const [exporting, setExporting] = useState(false);
  const [exportStyle, setExportStyle] = useState('plate'); // 'plate' | 'image'
  const [pendingPreset, setPendingPreset] = useState(null); // set when a home preset asks to load+generate
  const [plotSeq, setPlotSeq] = useState(0); // Incremented only on a new plot to reset zoom/pan without remounting canvas
  const [savedSettings, setSavedSettings] = useState([]);
  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [settingsName, setSettingsName] = useState('');
  const [showSettingsPanel, setShowSettingsPanel] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const dialogRef = useRef(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, [showSaveDialog, showSettingsPanel]);
  const workerRef = useRef(null);
  const workerBusyRef = useRef(false);
  const jobIdRef = useRef(0);
  const canvasRef = useRef(null);
  const isMountedRef = useRef(true);
  // The recipe from the link this page was opened with. The address bar keeps
  // it while that piece is the one on screen, so a reload plots it again.
  const linkRecipeRef = useRef(null);
  // The export in flight, so leaving the generator can cancel it.
  const exportAbortRef = useRef(null);

  // Apply a recipe from any source (link, gallery, preset, saved config).
  // restoreRecipe validates every field and fills gaps with defaults, and keeps
  // values older saves could hold so a saved piece regenerates exactly. Links
  // arrive already checked against today's ranges (recipeFromQuery).
  function applyRecipe(input) {
    const r = restoreRecipe(input);
    setRenderMode(r.renderMode);
    setCurveType(r.curveType);
    setSeed(r.seed);
    setGrowthMode(r.growthMode);
    setSeedShape(r.seedShape);
    setSymmetryMode(r.symmetryMode);
    setColorProgression(r.colorProgression);
    setGradientMap(r.gradientMap);
    setBranchingFactor(r.branchingFactor);
    setGrowthRate(r.growthRate);
    setRandomness(r.randomness);
    setDistanceRandomness(r.distanceRandomness);
    setColorSampleSize(r.colorSampleSize);
    setDithering(r.dithering);
    setAntiAliasing(r.antiAliasing);
    setAllRGBMode(r.allRGBMode);
    setTraceStroke(r.traceStroke);
    setTraceDensity(r.traceDensity);
    setPreviewSize(r.previewSize);
    setPatternSize(r.patternSize);
    return r;
  }

  useEffect(() => {
    try {
      const settings = JSON.parse(localStorage.getItem('savedSettings') || '[]');
      setSavedSettings(settings);
    } catch (error) {
      console.error('Error loading saved settings:', error);
      setSavedSettings([]);
    }
  }, []);

  // Restore a recipe on arrival: a recipe link (?v=1&…) plots straight away;
  // the gallery's "Regenerate" and study links hand over through sessionStorage.
  useEffect(() => {
    try {
      const fromLink = recipeFromQuery(window.location.search);
      if (fromLink) {
        const loaded = applyRecipe(fromLink);
        linkRecipeRef.current = loaded;
        if (loaded.allRGBMode && loaded.renderMode !== 'trace') {
          // AllRGB plots all 16.7 million colors and needs a few hundred MB.
          // A link must not start that on its own; the visitor chooses to.
          updateFeedback('info', 'AllRGB plots 16.7 million colors. Press Generate when ready.');
        } else {
          setPendingPreset({});
        }
        return;
      }
    } catch (error) {
      console.error('Error reading the recipe link:', error);
    }
    try {
      const raw = sessionStorage.getItem('regenerateParams');
      if (!raw) {
        setPendingPreset({});
        return;
      }
      sessionStorage.removeItem('regenerateParams');
      const p = JSON.parse(raw);
      if (p && typeof p === 'object') {
        applyRecipe(p);
        updateFeedback('info', 'Settings restored from the gallery. Press Generate to plot this piece.');
      }
    } catch (error) {
      console.error('Error restoring regenerate params:', error);
      setPendingPreset({});
    }
  }, []);

  // Same-page #links such as "Skip to content" are handled here,
  // natively. The address bar is rewritten with history.replaceState when a
  // linked recipe gives way to a new plot, and Astro's client router does not
  // see that: it would treat "#generator" as another page, swap the document
  // and throw the piece on screen away.
  useEffect(() => {
    const onClick = (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.target instanceof Element ? e.target.closest('a[href]') : null;
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      let url;
      try {
        url = new URL(a.getAttribute('href'), window.location.href);
      } catch {
        return;
      }
      const here = window.location;
      if (url.origin !== here.origin || url.pathname !== here.pathname || url.search !== here.search || !url.hash) return;
      let target = null;
      try {
        target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
      } catch {
        return;
      }
      if (!target) return;
      e.preventDefault();
      target.scrollIntoView();
      if (target.hasAttribute('tabindex')) target.focus({ preventScroll: true });
      try {
        window.history.replaceState(window.history.state, '', here.pathname + here.search + url.hash);
      } catch {
        // the address bar is cosmetic here
      }
    };
    window.addEventListener('click', onClick, true);
    return () => window.removeEventListener('click', onClick, true);
  }, []);

  // Home-page preset cards dispatch this with a full recipe: apply it, then plot.
  useEffect(() => {
    const onPreset = (e) => {
      const p = e.detail;
      if (!p || typeof p !== 'object') return;
      applyRecipe(p);
      // Trigger a generate once React has committed the new state (see effect below).
      setPendingPreset({});
    };
    window.addEventListener('aag-load-preset', onPreset);
    return () => window.removeEventListener('aag-load-preset', onPreset);
  }, []);

  // Mark the study on the canvas, even while the controls have edits.
  useEffect(() => {
    const name = plotted && plateTitle(plotted.recipe);
    document.querySelectorAll('.preset-card').forEach((card) => {
      card.disabled = exporting;
      card.setAttribute('aria-pressed', String(card.dataset.name === name));
    });
  }, [plotted, exporting]);

  useEffect(() => {
    window.dispatchEvent(new Event('aag-generator-ready'));
  }, []);

  // Plot after a preset's params have been committed to state.
  useEffect(() => {
    if (pendingPreset) handleGenerate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingPreset]);

  useEffect(() => {
    const handleToggleSettingsPanel = () => {
      setShowSettingsPanel((current) => !current);
    };

    const handleShowSaveDialog = () => {
      setShowSaveDialog(true);
    };

    window.addEventListener('toggle-settings-panel', handleToggleSettingsPanel);
    window.addEventListener('show-save-dialog', handleShowSaveDialog);

    return () => {
      window.removeEventListener('toggle-settings-panel', handleToggleSettingsPanel);
      window.removeEventListener('show-save-dialog', handleShowSaveDialog);
    };
  }, []);

  // Cleanup on unmount to prevent memory leaks - terminate any worker still
  // running (e.g. a long 4096px job) so it doesn't keep computing detached
  // after the island unmounts (notably across View Transitions navigation).
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
        workerBusyRef.current = false;
      }
      // An export still re-plotting or encoding must not finish on another page.
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
    };
  }, []);

  function getCurrentSettings() {
    return {
      renderMode,
      curveType,
      seed,
      growthMode,
      seedShape,
      symmetryMode,
      colorProgression,
      gradientMap,
      branchingFactor,
      growthRate,
      randomness,
      distanceRandomness,
      colorSampleSize,
      dithering,
      antiAliasing,
      allRGBMode,
      traceStroke,
      traceDensity,
      previewSize,
      patternSize
    };
  }

  function updateFeedback(type, message) {
    setFeedback({ type, message });
  }

  function handleSaveSettings() {
    if (!settingsName.trim()) return;

    const newSettings = {
      id: Date.now(),
      name: settingsName.trim(),
      timestamp: Date.now(),
      settings: getCurrentSettings()
    };

    try {
      const updatedSettings = [...savedSettings, newSettings];
      const serialized = JSON.stringify(updatedSettings);
      if (serialized === undefined) {
        updateFeedback('error', 'Unable to save this configuration right now.');
        return;
      }
      localStorage.setItem('savedSettings', serialized);
      setSavedSettings(updatedSettings);
      setSettingsName('');
      setShowSaveDialog(false);
      updateFeedback('success', 'Configuration saved to this browser.');
    } catch (error) {
      console.error('Error saving settings:', error);
      updateFeedback('error', 'Failed to save your configuration. Please try again.');
    }
  }

  function handleLoadSettings(savedSetting) {
    applyRecipe(savedSetting.settings);
    setShowSettingsPanel(false);
    updateFeedback('success', `Loaded configuration: ${savedSetting.name}.`);
  }

  function handleDeleteSettings(id) {
    try {
      const updatedSettings = savedSettings.filter(setting => setting.id !== id);
      const serialized = JSON.stringify(updatedSettings);
      if (serialized === undefined) {
        console.error('Cannot serialize updated settings');
        return;
      }

      localStorage.setItem('savedSettings', serialized);
      setSavedSettings(updatedSettings);
      updateFeedback('success', 'Saved configuration removed.');
    } catch (error) {
      console.error('Error deleting settings:', error);
      updateFeedback('error', 'Could not delete that saved configuration.');
    }
  }

  const handleRandomizeSeed = useCallback(() => {
    setSeed(Math.floor(Math.random() * 100000));
  }, []);

  function handlePauseResume() {
    if (!workerRef.current) return;

    setIsPaused(!isPaused);
    workerRef.current.postMessage({
      command: isPaused ? 'resume' : 'pause'
    });
  }

  // Once a different piece is plotted, the link in the address bar no longer
  // describes the screen: drop the query.
  function releaseLinkFor(job) {
    const link = linkRecipeRef.current;
    if (!link || sameRecipe(link, job)) return;
    linkRecipeRef.current = null;
    try {
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.hash);
    } catch {
      // the address bar is cosmetic here
    }
  }

  function handleGenerate() {
    // Freeze the recipe for this job: the finished image is stored with it, so
    // exports and links describe what was drawn even if the controls change.
    const job = getCurrentSettings();
    const myJobId = ++jobIdRef.current;
    releaseLinkFor(job);
    setLoading(true);
    setImageData(null);
    setImageMeta(null);
    setDisplaySize(null);
    setPlotted(null);
    setPlotSeq((s) => s + 1);
    setProgress(0);
    setIsPaused(false);
    setFeedback(null);
    const frame = canvasRef.current?.closest('.preview-canvas-frame');
    if (frame && frame.getBoundingClientRect().top < -40) {
      frame.scrollIntoView({ block: 'start' });
    }

    // If a worker is currently mid-job, terminate it to cancel immediately.
    // Otherwise reuse the warm idle worker to skip startup/parse overhead.
    if (workerRef.current && workerBusyRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
      workerBusyRef.current = false;
    }

    const message = workerMessage(job);
    // Check if an identical reference study was already plotted in this session.
    const cache = typeof window !== 'undefined' ? window.__aagStudyCache : null;
    const cachedEntry = cache && !message.allRGBMode
      ? cache.get(studyCacheKey(job, message.width))
      : null;

    const finishWith = (pixels, metadata, shownSize) => {
      setImageData(pixels);
      setImageMeta(metadata);
      setDisplaySize(shownSize);
      setLoading(false);
      setProgress(100);
      updateFeedback('plotted', `${plateTitle(job)} plotted.`);
      workerBusyRef.current = false;
    };

    if (cachedEntry && cachedEntry.buffer && cachedEntry.width === message.width) {
      const cachedCopy = new Uint8ClampedArray(cachedEntry.buffer);
      const cachedMeta = { width: cachedEntry.width, height: cachedEntry.width };
      const cachedPiece = { recipe: job, buffer: cachedCopy, width: cachedEntry.width };
      setPlotted(cachedPiece);
      if (job.renderMode !== 'trace') {
        finishWith(cachedCopy, cachedMeta, null);
        return;
      }
      const size = traceDisplaySize(canvasRef.current, cachedPiece.width);
      if (size <= cachedPiece.width) {
        finishWith(cachedCopy, cachedMeta, null);
        return;
      }
      // Show the cached trace immediately while the sharp screen-size trace plots.
      setImageData(cachedCopy);
      setImageMeta(cachedMeta);
      try {
        const worker = workerRef.current || new window.Worker('/worker/color-mapper.js');
        workerRef.current = worker;
        workerBusyRef.current = true;
        worker.onerror = (error) => {
          console.error('Worker error during trace display:', error);
          if (!isMountedRef.current || jobIdRef.current !== myJobId) return;
          worker.terminate();
          workerRef.current = null;
          workerBusyRef.current = false;
          finishWith(cachedCopy, cachedMeta, null);
        };
        worker.onmessage = (e) => {
          if (!isMountedRef.current || jobIdRef.current !== myJobId) return;
          const data = e.data || {};
          if (data.error) {
            finishWith(cachedCopy, cachedMeta, null);
            return;
          }
          if (!data.buffer) return;
          const pixels = data.buffer instanceof ArrayBuffer ? new Uint8ClampedArray(data.buffer) : data.buffer;
          const metadata = data.metadata || { width: size, height: size };
          finishWith(pixels, metadata, metadata.width);
        };
        worker.postMessage({ ...message, width: size, height: size });
        return;
      } catch {
        finishWith(cachedCopy, cachedMeta, null);
        return;
      }
    }

    try {
      const worker = workerRef.current || new window.Worker('/worker/color-mapper.js');
      workerRef.current = worker;
      workerBusyRef.current = true;
      // 'plot' is the recipe's own job; 'display' re-draws a trace at screen size.
      let phase = 'plot';
      let piece = null;

      worker.onerror = (error) => {
        console.error('Worker error during generation:', error);
        if (!isMountedRef.current || jobIdRef.current !== myJobId) return;
        worker.terminate();
        workerRef.current = null;
        workerBusyRef.current = false;
        // The sharp redraw is a nicety: if it fails, show the plotted trace.
        if (phase === 'display' && piece) return finishWith(piece.buffer, { width: piece.width, height: piece.width }, null);
        setLoading(false);
        setProgress(0);
        updateFeedback('error', `Generation failed. ${error.message || ''} Try a smaller preview size.`);
      };

      worker.onmessage = (e) => {
        if (!isMountedRef.current || jobIdRef.current !== myJobId) return;
        const data = e.data || {};
        if (data.error) {
          console.error('Worker reported error:', data.error);
          workerBusyRef.current = false;
          if (phase === 'display' && piece) return finishWith(piece.buffer, { width: piece.width, height: piece.width }, null);
          setLoading(false);
          setProgress(0);
          updateFeedback('error', data.error);
          return;
        }

        const toPixels = (buf) => (buf instanceof ArrayBuffer ? new Uint8ClampedArray(buf) : buf);
        const metadata = data.metadata || { width: message.width, height: message.height };

        if (data.preview && data.buffer) {
          setImageData(toPixels(data.buffer));
          setImageMeta(metadata);
          setProgress(data.progress || 0);
          return;
        }

        if (!data.buffer) {
          if (phase === 'plot' && typeof data.progress === 'number') setProgress(data.progress);
          return;
        }

        const pixels = toPixels(data.buffer);
        if (phase === 'display') {
          finishWith(pixels, metadata, metadata.width);
          return;
        }

        piece = { recipe: job, buffer: pixels, width: metadata.width || message.width };
        setPlotted(piece);
        if (job.renderMode === 'trace') {
          const size = traceDisplaySize(canvasRef.current, piece.width);
          if (size > piece.width) {
            phase = 'display';
            worker.postMessage({ ...message, width: size, height: size });
            return;
          }
        }
        finishWith(pixels, metadata, null);
      };

      worker.postMessage(message);
    } catch (error) {
      console.error('Error initializing worker:', error);
      workerBusyRef.current = false;
      setLoading(false);
      setProgress(0);
      updateFeedback('error', `Failed to start the generator: ${error.message}`);
    }
  }

  // Export the piece that was plotted, with the recipe of the job that drew it
  // (not whatever the controls say now).
  async function handleExport(format) {
    const piece = plotted;
    if (!piece || exporting) return;
    const plate = exportStyle === 'plate';
    const what = `${plate ? 'plate' : 'image'} ${format.toUpperCase()}`;
    setExporting(true);
    const trace = piece.recipe.renderMode === 'trace';
    updateFeedback('info', trace
      ? (format === 'pdf' ? `Drawing the line as vector paths for the ${what}…` : `Re-plotting the line at 4096 px for the ${what}…`)
      : `Building the ${what}…`);
    const abort = typeof AbortController === 'function' ? new AbortController() : null;
    exportAbortRef.current = abort;
    const left = () => Boolean(abort?.signal.aborted);
    try {
      const ex = await import('../lib/exporter.js');
      if (left()) return;
      // A trace PDF only needs the line's geometry, not a 4096 px raster.
      const art = await ex.buildArtwork(piece, workerMessage, { geometryOnly: format === 'pdf', signal: abort?.signal });
      if (left()) return;
      const title = plateTitle(piece.recipe);
      let blob;
      if (format === 'png') blob = plate ? await ex.platePNG(art, piece.recipe, title) : await ex.artworkPNG(art);
      else blob = plate ? await ex.platePDF(art, piece.recipe, title) : await ex.artworkPDF(art);
      if (left()) return;
      const r = piece.recipe;
      const kind = r.renderMode === 'trace' ? 'trace' : r.allRGBMode ? 'allrgb' : 'field';
      const sizePart = art.geometry ? 'vector' : `${art.size}px`;
      const stem = `art-gallery-${r.curveType}-${kind}-${r.seed}-${sizePart}${plate ? '-plate' : ''}`;
      ex.downloadBlob(blob, `${stem}.${format}`);
      if (isMountedRef.current) {
        const detail = format === 'pdf' && art.geometry ? 'vector line' : `${art.size} × ${art.size} px artwork`;
        updateFeedback('success', `Downloaded the ${what}: ${detail}.`);
      }
    } catch (error) {
      if (error?.name === 'ExportCancelled') return;
      console.error('Export failed:', error);
      if (isMountedRef.current) {
        updateFeedback('error', `Export failed, nothing was downloaded. ${error?.message || ''}`.trim());
      }
    } finally {
      if (exportAbortRef.current === abort) exportAbortRef.current = null;
      if (isMountedRef.current) setExporting(false);
    }
  }

  async function handleCopyRecipeLink() {
    if (!plotted) return;
    // A piece restored from an older save may hold a value outside today's
    // ranges. A link cannot carry it, and a link that plots a different piece
    // would break the promise, so say so instead.
    const off = unlinkableFields(plotted.recipe);
    if (off.length) {
      const names = { distanceRandomness: 'Distance Randomness', colorSampleSize: 'Color Sample Size' };
      const list = off.map((k) => `${names[k] || k} ${plotted.recipe[k]}`).join(' and ');
      const it = off.length > 1 ? 'them' : 'it';
      updateFeedback('info', `This piece uses ${list}, outside today's range. A recipe link cannot carry ${it}, so it would plot a different piece. The piece stays exact in your gallery.`);
      return;
    }
    const link = recipeLink(plotted.recipe, window.location.origin);
    try {
      await navigator.clipboard.writeText(link);
      updateFeedback('success', 'Recipe link copied. Anyone who opens it gets this exact piece.');
    } catch {
      updateFeedback('info', `Copy this recipe link: ${link}`);
    }
  }

  // The gallery keeps a small image in localStorage. A trace's preview canvas
  // is drawn at screen size, so save the plotted pixels instead, as before.
  function galleryImage() {
    if (plotted.recipe.renderMode === 'trace' && plotted.buffer.length === plotted.width * plotted.width * 4) {
      const c = document.createElement('canvas');
      try {
        c.width = plotted.width;
        c.height = plotted.width;
        c.getContext('2d').putImageData(new ImageData(plotted.buffer, plotted.width, plotted.width), 0, 0);
        return c.toDataURL('image/png');
      } finally {
        c.width = 0;
        c.height = 0;
      }
    }
    return canvasRef.current.toDataURL('image/png');
  }

  function handleSaveToGallery() {
    if (!canvasRef.current || !plotted) return;
    const dataUrl = galleryImage();
    // exportSize is the plot size under the name older saved items use.
    const saved = saveToGallery({
      imageDataUrl: dataUrl,
      params: { ...plotted.recipe, exportSize: plotted.recipe.previewSize },
    });
    if (saved) updateFeedback('success', 'Saved to your local gallery.');
    else updateFeedback('error', 'Could not save in this browser. Download a copy to keep it.');
  }

  const handleGenerateRef = useRef(handleGenerate);
  handleGenerateRef.current = handleGenerate;
  const stableOnGenerate = useCallback(() => handleGenerateRef.current(), []);

  const plottedRef = useRef(plotted);
  plottedRef.current = plotted;
  const stableOnRevert = useCallback(() => {
    if (!plottedRef.current) return;
    applyRecipe(plottedRef.current.recipe);
    setFeedback(null);
  }, []);

  const handleExportRef = useRef(handleExport);
  handleExportRef.current = handleExport;
  const stableDownloadPNG = useCallback(() => handleExportRef.current('png'), []);
  const stableDownloadPDF = useCallback(() => handleExportRef.current('pdf'), []);

  const settingsChanged = Boolean(plotted) && !sameRecipe(plotted.recipe, getCurrentSettings());
  const previewTitle = useMemo(
    () => (plotted ? plateTitle(plotted.recipe) : loading ? 'Plotting…' : 'Preview'),
    [plotted, loading]
  );

  return (
    <div className="main-container">
      <div className="controls-wrapper">
        <ControlsPanel
          curveType={curveType}
          setCurveType={setCurveType}
          seed={seed}
          setSeed={setSeed}
          previewSize={previewSize}
          setPreviewSize={setPreviewSize}
          distanceRandomness={distanceRandomness}
          setDistanceRandomness={setDistanceRandomness}
          colorSampleSize={colorSampleSize}
          setColorSampleSize={setColorSampleSize}
          onRandomizeSeed={handleRandomizeSeed}
          onGenerate={stableOnGenerate}
          loading={loading}
          exporting={exporting}
          hasPlot={Boolean(plotted)}
          settingsChanged={settingsChanged}
          onRevert={stableOnRevert}
          growthMode={growthMode}
          setGrowthMode={setGrowthMode}
          seedShape={seedShape}
          setSeedShape={setSeedShape}
          symmetryMode={symmetryMode}
          setSymmetryMode={setSymmetryMode}
          colorProgression={colorProgression}
          setColorProgression={setColorProgression}
          branchingFactor={branchingFactor}
          setBranchingFactor={setBranchingFactor}
          growthRate={growthRate}
          setGrowthRate={setGrowthRate}
          randomness={randomness}
          setRandomness={setRandomness}
          patternSize={patternSize}
          setPatternSize={setPatternSize}
          gradientMap={gradientMap}
          setGradientMap={setGradientMap}
          dithering={dithering}
          setDithering={setDithering}
          antiAliasing={antiAliasing}
          setAntiAliasing={setAntiAliasing}
          allRGBMode={allRGBMode}
          setAllRGBMode={setAllRGBMode}
          renderMode={renderMode}
          setRenderMode={setRenderMode}
          traceStroke={traceStroke}
          setTraceStroke={setTraceStroke}
          traceDensity={traceDensity}
          setTraceDensity={setTraceDensity}
        />
      </div>

      <div className="preview-wrapper">
        <div className="preview-container">
          <PreviewCanvas
            imageData={imageData}
            loading={loading}
            pixelated={plotted?.recipe.renderMode === 'fill'}
            title={previewTitle}
            width={displaySize || plotted?.recipe.previewSize || previewSize}
            height={displaySize || plotted?.recipe.previewSize || previewSize}
            canvasRef={canvasRef}
            metadata={imageMeta}
            metaLabel={displaySize && plotted ? `${plotted.width} × ${plotted.width} plot, traced at ${displaySize} px` : null}
            resetSignal={plotSeq}
          />

          {loading && (
            <div className="gen-progress">
              <div className="gen-progress-track">
                <div className="gen-progress-fill" style={{ width: `${progress}%` }}></div>
              </div>
              <div className="gen-progress-meta">
                <span>{progress}% plotted</span>
                {patternSize > 512 && (
                  <button type="button" className="gen-pause-btn" onClick={handlePauseResume}>
                    {isPaused ? 'Resume' : 'Pause'}
                  </button>
                )}
              </div>
            </div>
          )}

          {feedback && (
            <div
              className={feedback.type === 'plotted' ? 'sr-only' : `gen-feedback is-${feedback.type}`}
              role="status"
            >
              {feedback.message}
            </div>
          )}

          <div className="action-buttons">
            <button
              className="save-button gallery-action-btn"
              type="button"
              disabled={!plotted || loading}
              onClick={handleSaveToGallery}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M5 3h14v18l-7-5-7 5z"/></svg>
              Save to Gallery
            </button>

            <button
              className="save-button gallery-action-btn"
              type="button"
              disabled={!plotted || loading}
              onClick={handleCopyRecipeLink}
              title="A link that plots this exact piece"
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M9 15l6-6m-4-2 3-3a4.3 4.3 0 0 1 6 6l-3 3m-4 4-3 3a4.3 4.3 0 0 1-6-6l3-3"/></svg>
              Copy recipe link
            </button>

            <a
              href="/gallery/"
              className="save-button gallery-action-btn gallery-link"
            >
              View Gallery
            </a>
          </div>

          <ExportPanel
            onDownloadPNG={stableDownloadPNG}
            onDownloadPDF={stableDownloadPDF}
            loading={loading}
            exporting={exporting}
            plotted={plotted}
            settingsChanged={settingsChanged}
            exportStyle={exportStyle}
            onExportStyle={setExportStyle}
          />

        </div>
      </div>

      {showSettingsPanel && (
        <dialog ref={dialogRef} className="settings-panel" aria-label="Saved configurations"
          onCancel={() => setShowSettingsPanel(false)}>
          <div className="settings-panel-header">
            <h3 className="settings-panel-heading">Saved Configurations</h3>
            <button
              onClick={() => setShowSettingsPanel(false)}
              className="settings-panel-close"
              aria-label="Close settings panel"
            >
              &times;
            </button>
          </div>

          {savedSettings.length === 0 ? (
            <div className="settings-panel-empty">
              No saved settings yet.
            </div>
          ) : (
            <div className="settings-items-container">
              {savedSettings.map(setting => (
                <div
                  key={setting.id}
                  className="settings-item-card"
                >
                  <div className="settings-item-header">
                    <div className="settings-item-name">{setting.name}</div>
                    <div className="settings-item-date">
                      {new Date(setting.timestamp).toLocaleDateString()}
                    </div>
                  </div>

                  <div className="settings-item-actions">
                    <button
                      className="gallery-action-btn settings-button-load"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleLoadSettings(setting);
                      }}
                    >
                      Load
                    </button>

                    <button
                      className="gallery-action-btn settings-button-delete"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteSettings(setting.id);
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </dialog>
      )}

      {showSaveDialog && (
        <dialog ref={dialogRef} className="dialog-container" aria-label="Save configuration"
          onCancel={() => setShowSaveDialog(false)}>
          <form onSubmit={(event) => { event.preventDefault(); handleSaveSettings(); }}>
            <h2 className="dialog-heading">Save configuration</h2>

            <label className="dialog-label" htmlFor="config-name-input">
              Configuration name
            </label>
            <input
              id="config-name-input"
              type="text"
              value={settingsName}
              onChange={(e) => setSettingsName(e.target.value)}
              placeholder="e.g. quadrant-study-01"
              className="dialog-input"
            />

            {feedback?.type === 'error' && <p role="alert">{feedback.message}</p>}
            <div className="dialog-note">
              <p>
                Configurations stay in this browser.
              </p>
            </div>

            <div className="dialog-actions">
              <button
                type="button"
                onClick={() => setShowSaveDialog(false)}
                className="dialog-button"
              >
                Cancel
              </button>

              <button
                type="submit"
                className="dialog-button-primary"
                disabled={!settingsName.trim()}
              >
                Save
              </button>
            </div>
          </form>
        </dialog>
      )}
    </div>
  );
}
