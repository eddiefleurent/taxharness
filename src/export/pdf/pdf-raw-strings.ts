const hexVal = (b: number | undefined) =>
  b === undefined ? -1 : b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;

const ESCAPES: Record<number, number> = { 110: 0x0a, 114: 0x0d, 116: 0x09, 98: 0x08, 102: 0x0c };

function decodePdfBytes(raw: readonly number[], maxChars: number): string | null {
  if (raw.length >= 2 && raw[0] === 0xfe && raw[1] === 0xff) {
    if (Math.floor((raw.length - 2) / 2) > maxChars) return null;
    let out = "";
    for (let i = 2; i + 1 < raw.length; i += 2) out += String.fromCharCode(((raw[i] ?? 0) << 8) | (raw[i + 1] ?? 0));
    return out;
  }
  if (raw.length > maxChars) return null;
  let out = "";
  for (const byte of raw) out += String.fromCharCode(byte);
  return out;
}

function decodeOctal(buf: Uint8Array, i: number, end: number, first: number): { byte: number; next: number } {
  let oct = first - 0x30;
  let pos = i;
  for (let k = 0; k < 2 && pos + 1 < end; k++) {
    const d = buf[pos + 1] ?? 0;
    if (d < 0x30 || d > 0x37) break;
    oct = (oct << 3) + (d - 0x30);
    pos += 1;
  }
  return { byte: oct & 0xff, next: pos };
}

export function decodeBoundedPdfString(buf: Uint8Array, start: number, end: number, maxChars: number): string | null | undefined {
  if (start >= end) return undefined;
  const maxRaw = maxChars * 2 + 4;
  const raw: number[] = [];
  if (buf[start] === 0x28) {
    let depth = 1;
    for (let i = start + 1; i < end && depth > 0; i++) {
      const b = buf[i] ?? 0;
      if (b === 0x5c && ++i < end) {
        const esc = buf[i] ?? 0;
        if (esc in ESCAPES) raw.push(ESCAPES[esc] ?? esc);
        else if (esc === 0x0d) {
          if (buf[i + 1] === 0x0a) i += 1;
        } else if (esc >= 0x30 && esc <= 0x37) {
          const parsed = decodeOctal(buf, i, end, esc);
          raw.push(parsed.byte);
          i = parsed.next;
        } else if (esc !== 0x0a) raw.push(esc);
      } else if (b === 0x28) {
        depth += 1;
        raw.push(b);
      } else if (b === 0x29) {
        if (--depth > 0) raw.push(b);
      } else raw.push(b);
      if (raw.length > maxRaw) return null;
    }
    return decodePdfBytes(raw, maxChars);
  }
  if (buf[start] === 0x3c && buf[start + 1] !== 0x3c) {
    let hi = -1;
    for (let i = start + 1; i < end && buf[i] !== 0x3e; i++) {
      const nib = hexVal(buf[i]);
      if (nib < 0) continue;
      if (hi < 0) hi = nib;
      else {
        raw.push((hi << 4) | nib);
        hi = -1;
        if (raw.length > maxRaw) return null;
      }
    }
    if (hi >= 0) raw.push(hi << 4);
    return decodePdfBytes(raw, maxChars);
  }
  return undefined;
}

function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (bytes.buffer instanceof ArrayBuffer) return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

type InflateResult = { ok: true; data: Uint8Array } | { ok: false; error: "too_large" | "invalid_or_encrypted_pdf" };
type InflateStagesResult =
  { ok: true; data: Uint8Array; totalInflated: number } | { ok: false; error: "too_large" | "invalid_or_encrypted_pdf" };

export async function inflateDeflateStages(
  raw: Uint8Array,
  stages: number,
  maxStreamBytes: number,
  remainingTotalBytes: number,
): Promise<InflateStagesResult> {
  if (stages === 0) {
    if (raw.byteLength > maxStreamBytes || raw.byteLength > remainingTotalBytes) return { ok: false, error: "too_large" };
    return { ok: true, data: raw, totalInflated: raw.byteLength };
  }
  let data = raw;
  let totalInflated = 0;
  for (let stage = 0; stage < stages; stage++) {
    const cap = Math.min(maxStreamBytes, remainingTotalBytes - totalInflated);
    if (cap < 0) return { ok: false, error: "too_large" };
    const inflated = await inflateDeflateBounded(data, cap);
    if (!inflated.ok) return inflated;
    totalInflated += inflated.data.byteLength;
    data = inflated.data;
  }
  return { ok: true, data, totalInflated };
}

async function inflateDeflateBounded(body: Uint8Array, cap: number): Promise<InflateResult> {
  if (typeof DecompressionStream !== "function") return { ok: false, error: "invalid_or_encrypted_pdf" };
  try {
    const stream = new DecompressionStream("deflate");
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    void writer
      .write(toBufferSource(body))
      .then(() => writer.close())
      .catch(() => undefined);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return { ok: true, data: out };
      }
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, error: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, error: "invalid_or_encrypted_pdf" };
  }
}
