import * as pdfLib from "pdf-lib";
import { aes256CbcDecrypt, decryptAndSerialize, parseEncryptedPdfOnce, verifyPassword } from "../../security/pdf-decrypt-core.js";
import { decryptStringsInObjectWithPdfLib, toBufferSource } from "../../security/pdf-decrypt-legacy.js";

const DECRYPT_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const decryptCache = new Map<string, Uint8Array>();
const decryptInFlight = new Map<string, Promise<Uint8Array>>();
let decryptCacheBytes = 0;

function rememberDecrypted(key: string, bytes: Uint8Array): void {
  if (bytes.byteLength > DECRYPT_CACHE_MAX_BYTES) return;
  const existing = decryptCache.get(key);
  if (existing) {
    decryptCache.delete(key);
    decryptCacheBytes -= existing.byteLength;
  }
  decryptCache.set(key, bytes);
  decryptCacheBytes += bytes.byteLength;
  while (decryptCacheBytes > DECRYPT_CACHE_MAX_BYTES) {
    const oldest = decryptCache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = decryptCache.get(oldest);
    decryptCache.delete(oldest);
    decryptCacheBytes -= evicted?.byteLength ?? 0;
  }
}

async function decryptCacheKey(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", toBufferSource(bytes));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hasEncryptMarker(bytes: Uint8Array): boolean {
  const needle = [0x2f, 0x45, 0x6e, 0x63, 0x72, 0x79, 0x70, 0x74] as const;
  const limit = bytes.length - needle.length;
  let start = bytes.indexOf(needle[0]);
  while (start !== -1 && start <= limit) {
    let matched = true;
    for (let j = 1; j < needle.length; j++) {
      if (bytes[start + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
    start = bytes.indexOf(needle[0], start + 1);
  }
  return false;
}

export async function decryptStringsInObject(obj: unknown, fek: Uint8Array): Promise<void> {
  await decryptStringsInObjectWithPdfLib(pdfLib, obj, (data) => aes256CbcDecrypt(fek, data));
}

async function runDecryptEmptyPassword(bytes: Uint8Array): Promise<Uint8Array> {
  const parsed = await parseEncryptedPdfOnce(pdfLib, bytes);
  if (parsed.kind !== "encrypted") return bytes;
  const auth = await verifyPassword(parsed, "");
  if (!auth) return bytes;
  const decrypted = await decryptAndSerialize(pdfLib, parsed, auth.fileKey);
  return decrypted ? decrypted.bytes : bytes;
}

export function clearDecryptCache(): void {
  decryptCache.clear();
  decryptInFlight.clear();
  decryptCacheBytes = 0;
}

export async function decryptPdfIfEncrypted(bytes: Uint8Array, options?: { cache?: boolean }): Promise<Uint8Array> {
  if (!hasEncryptMarker(bytes)) return bytes;
  if (options?.cache !== true) return runDecryptEmptyPassword(bytes);
  const key = await decryptCacheKey(bytes);
  const cached = decryptCache.get(key);
  if (cached) {
    decryptCache.delete(key);
    decryptCache.set(key, cached);
    return cached;
  }
  const pending = decryptInFlight.get(key);
  if (pending) return pending;
  const job = (async () => {
    const decrypted = await runDecryptEmptyPassword(bytes);
    if (decrypted !== bytes) rememberDecrypted(key, decrypted);
    return decrypted;
  })();
  decryptInFlight.set(key, job);
  try {
    return await job;
  } finally {
    decryptInFlight.delete(key);
  }
}
