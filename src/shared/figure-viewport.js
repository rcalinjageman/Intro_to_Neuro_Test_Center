/**
 * Reusable zoom-and-pan figure viewport controller.
 * Supports mouse wheel zoom, two-finger touch pinch-to-zoom + drag-pan,
 * desktop drag-pan, toolbar buttons, smooth auto-focus onto any label box,
 * and accurate coordinate conversion at any zoom level.
 */

export class FigureViewport {
  constructor(viewportEl, stageEl, { minScale = 1, maxScale = 4.5, onTransformChange = null } = {}) {
    this.viewportEl = viewportEl;
    this.stageEl = stageEl;
    this.minScale = minScale;
    this.maxScale = maxScale;
    this.onTransformChange = onTransformChange;

    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this.enabled = true;

    this.pointers = new Map();
    this.isPanning = false;
    this.panStart = null;
    this.pinchStart = null;

    this._bindEvents();
    this._applyTransform(false);
  }

  _bindEvents() {
    this._onWheel = (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      const rect = this.viewportEl.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.zoomAt(this.scale * factor, cx, cy, false);
    };

    this._onPointerDown = (e) => {
      if (!this.enabled) return;
      // Don't hijack drags that begin on interactive chips/boxes/handles unless multi-touch pinch
      const interactiveTarget = e.target.closest('[data-no-pan="true"]');
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.pointers.size === 2) {
        // Begin pinch-zoom
        this.isPanning = false;
        const pts = Array.from(this.pointers.values());
        this.pinchStart = {
          dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
          scale: this.scale,
          tx: this.tx,
          ty: this.ty,
        };
        return;
      }

      if (this.pointers.size === 1 && !interactiveTarget && this.scale > 1.01) {
        this.isPanning = true;
        this.panStart = { x: e.clientX, y: e.clientY, tx: this.tx, ty: this.ty };
        this.viewportEl.classList.add('is-panning');
        try {
          this.viewportEl.setPointerCapture(e.pointerId);
        } catch {}
      }
    };

    this._onPointerMove = (e) => {
      if (!this.enabled || !this.pointers.has(e.pointerId)) return;
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.pointers.size === 2 && this.pinchStart) {
        e.preventDefault();
        const pts = Array.from(this.pointers.values());
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const rect = this.viewportEl.getBoundingClientRect();

        const nextScale = clamp(this.pinchStart.scale * (dist / this.pinchStart.dist), this.minScale, this.maxScale);
        const ratio = nextScale / this.pinchStart.scale;
        const anchorX = this.pinchStart.midX - rect.left;
        const anchorY = this.pinchStart.midY - rect.top;

        this.scale = nextScale;
        this.tx = anchorX - (anchorX - this.pinchStart.tx) * ratio + (midX - this.pinchStart.midX);
        this.ty = anchorY - (anchorY - this.pinchStart.ty) * ratio + (midY - this.pinchStart.midY);
        this._clampTranslation();
        this._applyTransform(false);
        return;
      }

      if (this.isPanning && this.panStart) {
        this.tx = this.panStart.tx + (e.clientX - this.panStart.x);
        this.ty = this.panStart.ty + (e.clientY - this.panStart.y);
        this._clampTranslation();
        this._applyTransform(false);
      }
    };

    this._onPointerUp = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.pinchStart = null;
      if (this.pointers.size === 0) {
        this.isPanning = false;
        this.panStart = null;
        this.viewportEl.classList.remove('is-panning');
      }
    };

    this.viewportEl.addEventListener('wheel', this._onWheel, { passive: false });
    this.viewportEl.addEventListener('pointerdown', this._onPointerDown);
    window.addEventListener('pointermove', this._onPointerMove);
    window.addEventListener('pointerup', this._onPointerUp);
    window.addEventListener('pointercancel', this._onPointerUp);
  }

  zoomAt(nextScale, pivotX, pivotY, animate = true) {
    const clamped = clamp(nextScale, this.minScale, this.maxScale);
    const ratio = clamped / this.scale;
    this.tx = pivotX - (pivotX - this.tx) * ratio;
    this.ty = pivotY - (pivotY - this.ty) * ratio;
    this.scale = clamped;
    this._clampTranslation();
    this._applyTransform(animate);
  }

  zoomIn() {
    const rect = this.viewportEl.getBoundingClientRect();
    this.zoomAt(this.scale * 1.35, rect.width / 2, rect.height / 2, true);
  }

  zoomOut() {
    const rect = this.viewportEl.getBoundingClientRect();
    this.zoomAt(this.scale / 1.35, rect.width / 2, rect.height / 2, true);
  }

  reset(animate = true) {
    this.scale = 1;
    this.tx = 0;
    this.ty = 0;
    this._applyTransform(animate);
  }

  /**
   * Smoothly centers a normalized label box {x, y, w, h} in the viewport.
   * Gently zooms in on very small labels (e.g., dense cortical surface plates).
   */
  focusBox(box, { autoZoomDense = true } = {}) {
    if (!box) return;
    const vpRect = this.viewportEl.getBoundingClientRect();
    const stageW = this.stageEl.offsetWidth || vpRect.width;
    const stageH = this.stageEl.offsetHeight || vpRect.height;
    if (!stageW || !stageH) return;

    let targetScale = this.scale;
    if (autoZoomDense && box.w < 0.11 && this.scale < 1.6) {
      targetScale = 1.65;
    }
    if (targetScale <= 1.02) {
      this.reset(true);
      return;
    }

    const boxCenterX = (box.x + box.w / 2) * stageW;
    const boxCenterY = (box.y + box.h / 2) * stageH;
    // Stage is centered inside viewport via flex; compute offset from viewport top-left
    const baseOffsetX = (vpRect.width - stageW) / 2;
    const baseOffsetY = (vpRect.height - stageH) / 2;

    this.scale = clamp(targetScale, this.minScale, this.maxScale);
    this.tx = vpRect.width / 2 - (baseOffsetX + boxCenterX) * this.scale;
    this.ty = vpRect.height / 2 - (baseOffsetY + boxCenterY) * this.scale;
    this._clampTranslation();
    this._applyTransform(true);
  }

  /**
   * Converts viewport client coordinates into normalized (0..1) image coordinates.
   */
  clientToNormalized(clientX, clientY) {
    const stageRect = this.stageEl.getBoundingClientRect();
    if (!stageRect.width || !stageRect.height) return { x: 0, y: 0 };
    return {
      x: clamp((clientX - stageRect.left) / stageRect.width, 0, 1),
      y: clamp((clientY - stageRect.top) / stageRect.height, 0, 1),
    };
  }

  _clampTranslation() {
    if (this.scale <= 1.01) {
      this.scale = 1;
      this.tx = 0;
      this.ty = 0;
      return;
    }
    const vpW = this.viewportEl.clientWidth;
    const vpH = this.viewportEl.clientHeight;
    const maxPanX = vpW * (this.scale - 0.35);
    const maxPanY = vpH * (this.scale - 0.35);
    const minPanX = -vpW * (this.scale - 0.35);
    const minPanY = -vpH * (this.scale - 0.35);
    this.tx = clamp(this.tx, minPanX, maxPanX);
    this.ty = clamp(this.ty, minPanY, maxPanY);
  }

  _applyTransform(animate) {
    this.stageEl.style.transition = animate ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)' : 'none';
    this.stageEl.style.transform = `translate3d(${this.tx}px, ${this.ty}px, 0) scale(${this.scale})`;
    this.viewportEl.classList.toggle('is-zoomed', this.scale > 1.01);
    if (this.onTransformChange) {
      this.onTransformChange({ scale: this.scale, tx: this.tx, ty: this.ty });
    }
  }

  destroy() {
    this.viewportEl.removeEventListener('wheel', this._onWheel);
    this.viewportEl.removeEventListener('pointerdown', this._onPointerDown);
    window.removeEventListener('pointermove', this._onPointerMove);
    window.removeEventListener('pointerup', this._onPointerUp);
    window.removeEventListener('pointercancel', this._onPointerUp);
  }
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}
