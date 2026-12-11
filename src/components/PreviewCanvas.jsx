import React, { useRef, useEffect, useState, useCallback, forwardRef } from 'react';

const MAX_SAFE_SIZE = 2048;

function formatDimension(n) {
  return `${n.toLocaleString()} × ${n.toLocaleString()}`;
}

function drawPlaceholder(ctx, w, h, imgWidth) {
  const root = getComputedStyle(document.documentElement);
  const paperAlt = root.getPropertyValue('--paper-2').trim() || '#efe9dc';
  const ink = root.getPropertyValue('--ink').trim() || '#1f1d17';
  const ink2 = root.getPropertyValue('--ink-2').trim() || '#6b6757';
  const edge = root.getPropertyValue('--line-strong').trim() || 'rgba(31,29,23,0.3)';

  ctx.fillStyle = paperAlt;
  ctx.fillRect(0, 0, w, h);

  // hairline inset frame, matching the drafting-plate motif
  ctx.strokeStyle = edge;
  ctx.lineWidth = 1;
  ctx.strokeRect(8.5, 8.5, w - 17, h - 17);

  ctx.textAlign = 'center';
  ctx.fillStyle = ink;
  ctx.font = '600 14px "IBM Plex Mono", monospace';
  ctx.fillText('ALLRGB COMPLETE', w / 2, h / 2 - 8);

  ctx.fillStyle = ink2;
  ctx.font = '12px "IBM Plex Mono", monospace';
  ctx.fillText(`${formatDimension(imgWidth)} PX`, w / 2, h / 2 + 16);
  ctx.fillText('DOWNLOAD PNG TO SAVE', w / 2, h / 2 + 36);
}

function releaseCanvas(canvas) {
  canvas.width = 0;
  canvas.height = 0;
}

function drawDownsampledThumbnail(ctx, imageData, srcW, srcH, dstW, dstH) {
  const tmpCanvas = document.createElement('canvas');
  try {
    const scale = Math.min(dstW / srcW, dstH / srcH);
    const thumbW = Math.max(1, Math.floor(srcW * scale));
    const thumbH = Math.max(1, Math.floor(srcH * scale));

    tmpCanvas.width = srcW;
    tmpCanvas.height = srcH;
    const tmpCtx = tmpCanvas.getContext('2d');
    tmpCtx.putImageData(new ImageData(imageData, srcW, srcH), 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, dstW, dstH);
    const paperAlt = getComputedStyle(document.documentElement)
      .getPropertyValue('--paper-2')
      .trim() || '#efe9dc';
    ctx.fillStyle = paperAlt;
    ctx.fillRect(0, 0, dstW, dstH);
    const offsetX = (dstW - thumbW) / 2;
    const offsetY = (dstH - thumbH) / 2;
    ctx.drawImage(tmpCanvas, offsetX, offsetY, thumbW, thumbH);
  } catch {
    drawPlaceholder(ctx, dstW, dstH, srcW, srcH);
  } finally {
    releaseCanvas(tmpCanvas);
  }
}

const PreviewCanvas = forwardRef(function PreviewCanvas({
  imageData,
  loading,
  title,
  pixelated,
  width = 512,
  height = 512,
  canvasRef,
  metadata = null,
  metaLabel: metaLabelOverride = null,
  resetSignal = 0,
}, ref) {
  const localRef = useRef(null);
  const actualRef = canvasRef || ref || localRef;
  const wrapperRef = useRef(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const hasImage = imageData instanceof Uint8ClampedArray;
  const hasImageRef = useRef(hasImage);
  hasImageRef.current = hasImage;
  const zoomRef = useRef(zoom);
  const panRef = useRef(pan);
  const pointersRef = useRef(new Map());
  const gestureRef = useRef({
    mode: 'none',
    startX: 0,
    startY: 0,
    panStartX: 0,
    panStartY: 0,
    pinchDist: 0,
    pinchZoom: 1,
    pinchMidX: 0,
    pinchMidY: 0,
    wrapperWidth: 0,
  });
  const rafRef = useRef(0);
  const zoomLabelRef = useRef(null);

  const applyTransform = useCallback((x, y, z) => {
    const canvas = actualRef.current;
    if (canvas) {
      canvas.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
    }
    if (zoomLabelRef.current) {
      zoomLabelRef.current.textContent = `${Math.round(z * 100)}%`;
    }
  }, [actualRef]);

  const scheduleTransform = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0;
      applyTransform(panRef.current.x, panRef.current.y, zoomRef.current);
    });
  }, [applyTransform]);

  useEffect(() => {
    return () => {
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, []);

  // Reset zoom/pan when a new plot starts without remounting the canvas DOM node.
  useEffect(() => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    pointersRef.current.clear();
    gestureRef.current.mode = 'none';
    zoomRef.current = 1;
    panRef.current = { x: 0, y: 0 };
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setIsDragging(false);
    applyTransform(0, 0, 1);
  }, [resetSignal, applyTransform]);

  useEffect(() => {
    const canvas = actualRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
    if (!ctx) {
      console.error('Failed to get 2D context from canvas');
      return;
    }

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    if (hasImage) {
      try {
        const imgWidth = metadata?.width || width;
        const imgHeight = metadata?.height || height;
        const pixelCount = imageData.length / 4;

        if (pixelCount === imgWidth * imgHeight) {
          if (imgWidth > MAX_SAFE_SIZE || imgHeight > MAX_SAFE_SIZE) {
            // Large image: draw a downsampled thumbnail instead of crashing
            drawDownsampledThumbnail(ctx, imageData, imgWidth, imgHeight, width, height);
          } else if (imgWidth === width && imgHeight === height) {
            ctx.putImageData(new ImageData(imageData, imgWidth, imgHeight), 0, 0);
          } else {
            ctx.clearRect(0, 0, width, height);
            const tmpCanvas = document.createElement('canvas');
            try {
              tmpCanvas.width = imgWidth;
              tmpCanvas.height = imgHeight;
              tmpCanvas.getContext('2d').putImageData(new ImageData(imageData, imgWidth, imgHeight), 0, 0);
              ctx.imageSmoothingEnabled = !pixelated;
              ctx.drawImage(tmpCanvas, 0, 0, width, height);
            } finally {
              releaseCanvas(tmpCanvas);
            }
          }
        } else {
          const imgSize = Math.sqrt(pixelCount);
          if (Math.floor(imgSize) === imgSize) {
            ctx.clearRect(0, 0, width, height);
            const tmpCanvas = document.createElement('canvas');
            try {
              tmpCanvas.width = imgSize;
              tmpCanvas.height = imgSize;
              tmpCanvas.getContext('2d').putImageData(new ImageData(imageData, imgSize, imgSize), 0, 0);
              ctx.imageSmoothingEnabled = !pixelated;
              ctx.drawImage(tmpCanvas, 0, 0, width, height);
            } finally {
              releaseCanvas(tmpCanvas);
            }
          } else {
            console.error(`Invalid image data size: ${imageData.length} bytes doesn't match any expected dimensions`);
            ctx.clearRect(0, 0, width, height);
          }
        }
      } catch (err) {
        console.error("Error rendering preview:", err);
        ctx.clearRect(0, 0, width, height);
      }
    } else {
      ctx.clearRect(0, 0, width, height);
    }
  }, [imageData, width, height, actualRef, metadata, hasImage, pixelated]);

  // Register the wheel listener once; read live state from refs to avoid
  // removing and re-adding the listener on every wheel tick.
  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const onWheel = (e) => {
      // Let the page scroll once the artwork fits and preserve browser zoom.
      if (!hasImageRef.current || e.ctrlKey || (zoomRef.current === 1 && e.deltaY > 0)) return;
      e.preventDefault();
      const delta = e.deltaY > 0 ? -0.1 : 0.1;
      setZoom((z) => {
        const next = Math.min(Math.max(Math.round((z + delta) * 100) / 100, 1), 4);
        zoomRef.current = next;
        return next;
      });
    };
    wrapper.addEventListener('wheel', onWheel, { passive: false });
    return () => wrapper.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;
    const limit = (zoom - 1) * wrapper.clientWidth / 2;
    const clampedX = Math.min(limit, Math.max(-limit, panRef.current.x));
    const clampedY = Math.min(limit, Math.max(-limit, panRef.current.y));
    panRef.current = { x: clampedX, y: clampedY };
    setPan((prev) => (prev.x === clampedX && prev.y === clampedY ? prev : { x: clampedX, y: clampedY }));
  }, [zoom]);

  const handlePointerDown = useCallback((e) => {
    if (!hasImageRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const pointers = pointersRef.current;
    // Remember the first finger for a pinch without starting a drag at 1x.
    if (zoomRef.current <= 1 && pointers.size === 0) {
      if (e.pointerType === 'touch') {
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      return;
    }

    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Synthetic or already-released pointers can throw NotFoundError.
    }

    const wrapperWidth = e.currentTarget.clientWidth;
    if (pointers.size === 1) {
      gestureRef.current = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        panStartX: panRef.current.x,
        panStartY: panRef.current.y,
        pinchDist: 0,
        pinchZoom: zoomRef.current,
        pinchMidX: 0,
        pinchMidY: 0,
        wrapperWidth,
      };
      setIsDragging(true);
    } else if (pointers.size === 2) {
      const [p1, p2] = Array.from(pointers.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      gestureRef.current = {
        mode: 'pinch',
        startX: 0,
        startY: 0,
        panStartX: panRef.current.x,
        panStartY: panRef.current.y,
        pinchDist: Math.max(dist, 1),
        pinchZoom: zoomRef.current,
        pinchMidX: (p1.x + p2.x) / 2,
        pinchMidY: (p1.y + p2.y) / 2,
        wrapperWidth,
      };
      setIsDragging(true);
    }
  }, []);

  const handlePointerMove = useCallback((e) => {
    const pointers = pointersRef.current;
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    const g = gestureRef.current;
    if (g.mode === 'pan' && pointers.size === 1) {
      const dx = e.clientX - g.startX;
      const dy = e.clientY - g.startY;
      const limit = (zoomRef.current - 1) * g.wrapperWidth / 2;
      panRef.current = {
        x: Math.min(limit, Math.max(-limit, g.panStartX + dx)),
        y: Math.min(limit, Math.max(-limit, g.panStartY + dy)),
      };
      scheduleTransform();
    } else if (g.mode === 'pinch' && pointers.size >= 2) {
      const iter = pointers.values();
      const p1 = iter.next().value;
      const p2 = iter.next().value;
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const nextZoom = Math.min(4, Math.max(1, Math.round((g.pinchZoom * (dist / g.pinchDist)) * 100) / 100));
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;
      const limit = (nextZoom - 1) * g.wrapperWidth / 2;
      zoomRef.current = nextZoom;
      panRef.current = {
        x: Math.min(limit, Math.max(-limit, g.panStartX + (midX - g.pinchMidX))),
        y: Math.min(limit, Math.max(-limit, g.panStartY + (midY - g.pinchMidY))),
      };
      scheduleTransform();
    }
  }, [scheduleTransform]);

  const handlePointerUp = useCallback((e) => {
    const pointers = pointersRef.current;
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (gestureRef.current.mode === 'none') return;

    if (pointers.size === 1 && zoomRef.current > 1) {
      // Smoothly transition from 2-finger pinch back to 1-finger pan without jumping.
      const remaining = pointers.values().next().value;
      gestureRef.current.mode = 'pan';
      gestureRef.current.startX = remaining.x;
      gestureRef.current.startY = remaining.y;
      gestureRef.current.panStartX = panRef.current.x;
      gestureRef.current.panStartY = panRef.current.y;
      return;
    }

    if (pointers.size === 0) {
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      gestureRef.current.mode = 'none';
      applyTransform(panRef.current.x, panRef.current.y, zoomRef.current);
      setZoom(zoomRef.current);
      setPan({ x: panRef.current.x, y: panRef.current.y });
      setIsDragging(false);
    }
  }, [applyTransform]);

  const resetView = useCallback(() => {
    if (rafRef.current) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    zoomRef.current = 1;
    panRef.current = { x: 0, y: 0 };
    setZoom(1);
    setPan({ x: 0, y: 0 });
    applyTransform(0, 0, 1);
  }, [applyTransform]);

  const zoomIn = useCallback(() => setZoom((z) => {
    const next = Math.min(z + 0.25, 4);
    zoomRef.current = next;
    return next;
  }), []);
  const zoomOut = useCallback(() => setZoom((z) => {
    const next = Math.max(z - 0.25, 1);
    zoomRef.current = next;
    return next;
  }), []);

  const transformStyle = {
    imageRendering: pixelated ? 'pixelated' : 'auto',
    transform: `translate(${panRef.current.x}px, ${panRef.current.y}px) scale(${zoomRef.current})`,
    cursor: isDragging ? 'grabbing' : zoom > 1 ? 'grab' : 'default',
    willChange: isDragging || zoom > 1 ? 'transform' : 'auto',
  };

  const metaLabel = metaLabelOverride || (metadata ? `${metadata.width || width} × ${metadata.height || height}` : null);

  return (
    <div className="preview-canvas-frame">
      <div className="preview-plate">
        <div
          ref={wrapperRef}
          className="preview-canvas-viewport"
          style={{ touchAction: !hasImage ? 'auto' : zoom > 1 ? 'none' : 'pan-y' }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={handlePointerUp}
          role="img"
          aria-label={loading ? 'Generating artwork preview' : `Artwork preview: ${title}`}
        >
          <canvas
            ref={actualRef}
            width={width}
            height={height}
            className="preview-canvas"
            style={transformStyle}
          />
          {loading && !hasImage && (
            <div className="preview-loading-overlay">
              <div className="preview-loading-spinner" aria-hidden="true" />
              <div className="preview-loading-text">
                <p className="preview-loading-title">
                  Plotting<span className="preview-cursor-blink">_</span>
                </p>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="preview-meta-bar">
        <div className="preview-title">
          <h2>{title}</h2>
          {metaLabel && <span className="preview-meta-dimensions">{metaLabel}</span>}
        </div>
        {hasImage && !loading && (
          <div className="preview-zoom-controls">
            <button
              type="button"
              className="gallery-action-btn zoom-btn"
              onClick={zoomOut}
              disabled={zoom <= 1}
              aria-label="Zoom out"
              title="Zoom out"
            >
              −
            </button>
            <span ref={zoomLabelRef} className="preview-zoom-level">{`${Math.round(zoom * 100)}%`}</span>
            <button
              type="button"
              className="gallery-action-btn zoom-btn"
              onClick={zoomIn}
              disabled={zoom >= 4}
              aria-label="Zoom in"
              title="Zoom in"
            >
              +
            </button>
            <button
              type="button"
              className="gallery-action-btn zoom-btn"
              onClick={resetView}
              disabled={zoom === 1 && pan.x === 0 && pan.y === 0}
              aria-label="Reset view"
              title="Reset view"
            >
              Reset
            </button>
          </div>
        )}
      </div>
    </div>
  );
});

export default React.memo(PreviewCanvas);
