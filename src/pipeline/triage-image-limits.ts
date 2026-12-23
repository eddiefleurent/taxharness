export const MAX_TRIAGE_IMAGE_BYTES = 250 * 1024;
export const MAX_TRIAGE_IMAGES_TOTAL_BYTES = 8 * 1024 * 1024;
export const MAX_TRIAGE_IMAGE_DIMENSION = 1024;
export const TRIAGE_JPEG_QUALITY = 0.7;

export function isJpegBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}
