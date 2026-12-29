/**
 * Renders a quiz figure onto an offscreen canvas for Word (.docx) and Canvas QTI export:
 * - Flattens transparent backgrounds onto crisp white
 * - Paints non-quiz Cover / Hide masks seamlessly
 * - Covers every quiz label with a clean opaque box labeled a, b, c, d...
 * - Supports grouping duplicate labels across multi-panel figures under the same letter
 */

import { normalizeAnswer } from './fuzzy.js';
import { loadImageFromSrc } from './image-utils.js';

export function indexToLetter(idx) {
  let n = idx;
  let out = '';
  do {
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return out;
}

/**
 * Sorts figure labels in natural reading order (top-to-bottom within left/right regions)
 * and assigns callout letters a, b, c, d...
 */
export function assignFigureCallouts(labels = [], { groupDuplicates = true } = {}) {
  const sorted = [...labels].sort((a, b) => {
    const ay = a.box?.y ?? a.pin?.y ?? 0;
    const by = b.box?.y ?? b.pin?.y ?? 0;
    const ax = a.box?.x ?? a.pin?.x ?? 0;
    const bx = b.box?.x ?? b.pin?.x ?? 0;
    if (Math.abs(ay - by) > 0.06) return ay - by;
    return ax - bx;
  });

  const callouts = []; // unique blanks: [{ letter, text, aliases, hint, note, boxes, pins }]
  const byKey = new Map();

  for (const lbl of sorted) {
    const normKey = normalizeAnswer(lbl.text) || lbl.id;
    if (groupDuplicates && byKey.has(normKey)) {
      const existing = byKey.get(normKey);
      existing.boxes.push(lbl.box);
      if (lbl.pin) existing.pins.push(lbl.pin);
      for (const al of lbl.aliases || []) {
        if (!existing.aliases.includes(al)) existing.aliases.push(al);
      }
      if (!existing.note && lbl.note) existing.note = lbl.note;
      continue;
    }

    const letter = indexToLetter(callouts.length);
    const entry = {
      letter,
      text: lbl.text || `Label ${letter}`,
      aliases: [...(lbl.aliases || [])],
      hint: lbl.hint || '',
      note: lbl.note || '',
      boxes: lbl.box ? [lbl.box] : [],
      pins: lbl.pin ? [lbl.pin] : [],
    };
    callouts.push(entry);
    byKey.set(normKey, entry);
  }

  return callouts;
}

/**
 * Renders the annotated masked figure to a PNG Uint8Array + dimensions + callout key.
 */
export async function renderMaskedFigurePng(item, imageUrl, {
  groupDuplicates = true,
  maxWidth = 1400,
} = {}) {
  const img = await loadImageFromSrc(imageUrl);
  const origW = img.naturalWidth || img.width || 1000;
  const origH = img.naturalHeight || img.height || 600;
  const scale = Math.min(1, maxWidth / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  // 1. Pure white background
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);

  // 2. Non-quiz Cover / Hide masks (seamless)
  for (const cov of item.covers || []) {
    ctx.fillStyle = cov.fill || '#ffffff';
    ctx.fillRect(
      Math.floor(cov.box.x * w) - 1,
      Math.floor(cov.box.y * h) - 1,
      Math.ceil(cov.box.w * w) + 2,
      Math.ceil(cov.box.h * h) + 2
    );
  }

  // 3. Assign letters a, b, c, d... and paint opaque occlusion boxes / pins
  const callouts = assignFigureCallouts(item.labels || [], { groupDuplicates });
  const isPinMode = item.interactionStyle === 'pin';
  const baseFont = Math.max(14, Math.min(26, Math.round(Math.min(w, h) * 0.036)));

  for (const c of callouts) {
    if (isPinMode && c.pins.length) {
      const r = Math.max(12, Math.round(baseFont * 0.78));
      for (const pin of c.pins) {
        const cx = pin.x * w;
        const cy = pin.y * h;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = '#0f6277';
        ctx.fill();
        ctx.lineWidth = Math.max(2, r * 0.16);
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = `800 ${Math.round(r * 1.15)}px Segoe UI, Arial, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.letter, cx, cy + 1);
      }
    } else {
      for (const box of c.boxes) {
        const rx = Math.max(0, Math.floor(box.x * w) - 2);
        const ry = Math.max(0, Math.floor(box.y * h) - 2);
        const rw = Math.min(w - rx, Math.ceil(box.w * w) + 4);
        const rh = Math.min(h - ry, Math.ceil(box.h * h) + 4);
        const radius = Math.min(8, Math.round(Math.min(rw, rh) * 0.22));

        // Opaque light-tinted occlusion box covering all underlying printed text
        drawRoundedRect(ctx, rx, ry, rw, rh, radius);
        ctx.fillStyle = '#edf4f8';
        ctx.fill();
        ctx.lineWidth = Math.max(2, Math.round(w * 0.0022));
        ctx.strokeStyle = '#0f6277';
        ctx.stroke();

        // Crisp high-contrast letter badge centered in box
        const fontSize = Math.max(13, Math.min(baseFont, Math.round(rh * 0.68), Math.round(rw * 0.55)));
        const badgeR = Math.max(11, Math.round(fontSize * 0.72));
        const cx = rx + rw / 2;
        const cy = ry + rh / 2;

        if (rw >= badgeR * 2.1 && rh >= badgeR * 1.9) {
          ctx.beginPath();
          ctx.arc(cx, cy, badgeR, 0, Math.PI * 2);
          ctx.fillStyle = '#0f6277';
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.font = `800 ${fontSize}px Segoe UI, Arial, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(c.letter, cx, cy + 1);
        } else {
          ctx.fillStyle = '#0a4e60';
          ctx.font = `800 ${fontSize}px Segoe UI, Arial, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(c.letter, cx, cy + 1);
        }
      }
    }
  }

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  const arrayBuf = await blob.arrayBuffer();

  return {
    pngBytes: new Uint8Array(arrayBuf),
    width: w,
    height: h,
    callouts,
  };
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
