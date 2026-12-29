/**
 * Browser-native image optimization and white-background flattening.
 * Ensures transparent textbook PNG/WebP figures with black labels remain 100% legible
 * in both the Student App and Gemini Vision analysis, while keeping repo sizes tiny.
 */

export function loadImageFromSrc(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load image file.'));
    img.src = src;
  });
}

export function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Could not decode uploaded image.'));
    };
    img.src = url;
  });
}

/**
 * Draws an image onto a pure white canvas, optionally scaling down to maxDimension,
 * and encodes as WebP (or PNG fallback).
 */
export async function optimizeFigureFile(file, { maxDimension = 1800, quality = 0.86 } = {}) {
  const img = await loadImageFromBlob(file);
  const origW = img.naturalWidth || img.width;
  const origH = img.naturalHeight || img.height;

  const scale = Math.min(1, maxDimension / Math.max(origW, origH));
  const targetW = Math.max(1, Math.round(origW * scale));
  const targetH = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');

  // Flatten any transparent background onto pure white so black textbook text stays crisp
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, targetW, targetH);

  let mimeType = 'image/webp';
  let ext = 'webp';
  let blob = await canvasToBlob(canvas, 'image/webp', quality);

  // Fallback for browsers without WebP canvas encoding
  if (!blob || blob.type !== 'image/webp') {
    mimeType = 'image/png';
    ext = 'png';
    blob = await canvasToBlob(canvas, 'image/png', 0.92);
  }

  return {
    blob,
    mimeType,
    ext,
    width: targetW,
    height: targetH,
    originalBytes: file.size || 0,
    optimizedBytes: blob.size,
  };
}

/**
 * Flattens any image URL or Blob onto a pure white canvas and returns base64 PNG/JPEG
 * ready to send to Gemini Vision.
 */
export async function imageSrcToFlattenedBase64(src, { maxDimension = 1600 } = {}) {
  const img = await loadImageFromSrc(src);
  const origW = img.naturalWidth || img.width;
  const origH = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDimension / Math.max(origW, origH));
  const w = Math.max(1, Math.round(origW * scale));
  const h = Math.max(1, Math.round(origH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);

  const dataUrl = canvas.toDataURL('image/png');
  const base64 = dataUrl.split(',')[1];
  return {
    base64,
    mimeType: 'image/png',
    width: origW,
    height: origH,
  };
}

function canvasToBlob(canvas, mimeType, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export function formatBytes(bytes) {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
