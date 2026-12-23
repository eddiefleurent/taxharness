export const MIN_PDF_ZOOM = 0.5;
export const MAX_PDF_ZOOM = 3;
const PDF_ZOOM_STEP = 0.25;
export const DEFAULT_PDF_ZOOM = 1;
const BASE_RENDER_SCALE = 1.5;

export function clampPdfZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_PDF_ZOOM;
  return Math.min(MAX_PDF_ZOOM, Math.max(MIN_PDF_ZOOM, Math.round(value * 100) / 100));
}

export function stepPdfZoom(current: number, direction: -1 | 1): number {
  const stepped = Math.round((current + direction * PDF_ZOOM_STEP) / PDF_ZOOM_STEP) * PDF_ZOOM_STEP;
  return clampPdfZoom(stepped);
}

export function formatPdfZoomPercent(zoom: number): string {
  return `${Math.round(clampPdfZoom(zoom) * 100)}%`;
}

export function computePdfRenderScale(zoom: number): number {
  const clamped = clampPdfZoom(zoom);
  const quantized = Math.round(clamped * 4) / 4;
  return Math.min(4, Math.max(0.75, Math.round(quantized * BASE_RENDER_SCALE * 100) / 100));
}

export function touchPairDistance(first: { clientX: number; clientY: number }, second: { clientX: number; clientY: number }): number {
  return Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY);
}

export function pinchPdfZoom(startZoom: number, startDistance: number, currentDistance: number): number {
  if (startDistance <= 0 || currentDistance <= 0) return clampPdfZoom(startZoom);
  return clampPdfZoom(startZoom * (currentDistance / startDistance));
}
