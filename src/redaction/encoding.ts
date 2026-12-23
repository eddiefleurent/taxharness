export const MAX_OWNER_NAMES = 64;

export function parseKnownNames(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;|\r\n]/)) {
    const name = part.trim();
    if (name.length < 2) continue;
    const key = name.normalize("NFC").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

const BASE64_CHUNK_SIZE = 0x4000;

export function toBase64Chunked(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const end = Math.min(i + BASE64_CHUNK_SIZE, bytes.length);
    parts.push(String.fromCharCode(...bytes.subarray(i, end)));
  }
  return btoa(parts.join(""));
}

export function toBase64(bytes: Uint8Array): string {
  const nativeToBase64: unknown = Reflect.get(bytes, "toBase64");
  if (typeof nativeToBase64 === "function") {
    const encoded: unknown = Reflect.apply(nativeToBase64, bytes, []);
    if (typeof encoded === "string") return encoded;
  }
  const maybeBuffer: unknown = Reflect.get(globalThis, "Buffer");
  if (typeof maybeBuffer === "function") {
    const from: unknown = Reflect.get(maybeBuffer, "from");
    if (typeof from === "function") {
      const buf: unknown = Reflect.apply(from, maybeBuffer, [bytes.buffer, bytes.byteOffset, bytes.byteLength]);
      if (buf && typeof buf === "object") {
        const toStringFn: unknown = Reflect.get(buf, "toString");
        if (typeof toStringFn === "function") {
          const encoded: unknown = Reflect.apply(toStringFn, buf, ["base64"]);
          if (typeof encoded === "string") return encoded;
        }
      }
    }
  }
  return toBase64Chunked(bytes);
}
