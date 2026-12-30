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

  // 3. Assign letters a, b, c, d... and paint print-crisp occlusion boxes & high-contrast badges
  const callouts = assignFigureCallouts(item.labels || [], { groupDuplicates });
  const isPinMode = item.interactionStyle === 'pin';

  // Scale callout badges relative to image width so letters stay ~12-14pt when printed at 6.2" wide
  const targetBadgeR = Math.max(15, Math.min(28, Math.round(w * 0.022)));
  const borderWidth = Math.max(2, Math.round(w * 0.0024));

  // Pass A: Paint all opaque occlusion rectangles first so badges never get clipped by neighboring boxes
  if (!isPinMode) {
    for (const c of callouts) {
      for (const box of c.boxes) {
        const rx = Math.max(0, Math.floor(box.x * w) - 3);
        const ry = Math.max(0, Math.floor(box.y * h) - 3);
        const rw = Math.min(w - rx, Math.ceil(box.w * w) + 6);
        const rh = Math.min(h - ry, Math.ceil(box.h * h) + 6);
        const radius = Math.min(8, Math.round(Math.min(rw, rh) * 0.22));

        drawRoundedRect(ctx, rx, ry, rw, rh, radius);
        ctx.fillStyle = '#f8fafc';
        ctx.fill();
        ctx.lineWidth = borderWidth;
        ctx.strokeStyle = '#334155';
        ctx.stroke();
      }
    }
  }

  // Pass B: Draw uniform, high-contrast circular letter badges (sharp in color AND B&W printouts!)
  for (const c of callouts) {
    const labelStr = c.letter;
    const isMultiChar = labelStr.length > 1;
    const badgeR = isMultiChar ? Math.round(targetBadgeR * 1.15) : targetBadgeR;
    const fontSize = Math.round(badgeR * (isMultiChar ? 1.05 : 1.32));

    const drawBadgeAt = (rawCx, rawCy) => {
      const margin = badgeR + 3;
      const cx = Math.max(margin, Math.min(w - margin, rawCx));
      const cy = Math.max(margin, Math.min(h - margin, rawCy));

      // Crisp white halo ring so badge pops cleanly over dark/busy borders & MRI backgrounds
      ctx.beginPath();
      ctx.arc(cx, cy, badgeR + Math.max(2, Math.round(badgeR * 0.14)), 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();

      // Deep high-contrast ink circle (prints solid black/navy even on B&W laser printers)
      ctx.beginPath();
      ctx.arc(cx, cy, badgeR, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = `900 ${fontSize}px Arial, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      // Slight optical vertical tweak for lowercase glyphs (a, b, c, d, g, p...)
      ctx.fillText(labelStr, cx, cy + Math.round(fontSize * 0.04));
    };

    if (isPinMode && c.pins.length) {
      for (const pin of c.pins) {
        drawBadgeAt(pin.x * w, pin.y * h);
      }
    } else {
      for (const box of c.boxes) {
        const cx = (box.x + box.w / 2) * w;
        const cy = (box.y + box.h / 2) * h;
        drawBadgeAt(cx, cy);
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
