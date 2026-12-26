import { decryptAndSerialize, parseEncryptedPdfOnce, verifyPassword } from "./pdf-decrypt-core.js";
import {
  assertBoundedRawStreamInflation,
  countPdfPageObjects,
  hasEncryptDictionary,
  INGEST_MAX_PAGES,
  preflightEncryptedPdfStructure,
  preflightPdfBytes,
} from "./pdf-preflight.js";

export { INGEST_MAX_PAGES };

type LocalUnlock =
  | { kind: "plain" }
  | { kind: "unlocked"; bytes: Uint8Array<ArrayBuffer>; pages: number }
  | { kind: "locked" | "cancelled" | "unsupported" };

export async function unlockLocalPdf(
  bytes: Uint8Array,
  readPassword: (retry: boolean) => Promise<string | null>,
  maxBytes: number,
  signal?: AbortSignal,
  maxPages: number = INGEST_MAX_PAGES,
): Promise<LocalUnlock> {
  if (bytes.byteLength > maxBytes) return { kind: "unsupported" };
  if (!hasEncryptDictionary(bytes)) return { kind: "plain" };
  try {
    await preflightEncryptedPdfStructure(bytes, maxBytes);
    const pdfLib = await import("pdf-lib");
    const parsed = await parseEncryptedPdfOnce(pdfLib, bytes);
    if (parsed.kind === "plain") return { kind: "plain" };
    if (parsed.kind === "unsupported") return { kind: "unsupported" };
    const { params } = parsed;
    const passthrough = params.kind === "legacy" ? ["/Identity", "/None"].includes(params.resolved.stm.method) : !params.decryptStreams;
    if (passthrough) {
      let remaining = parsed.remainingInflationBytes;
      for (const { stm } of parsed.capturedObjStms) {
        remaining -= await assertBoundedRawStreamInflation(pdfLib, stm, remaining);
      }
    }
    const complete = async (credentials: string): Promise<LocalUnlock | null> => {
      const auth = await verifyPassword(parsed, credentials);
      if (!auth) return null;
      if (!auth.isOwner && (!parsed.permissions.copy || !parsed.permissions.modify)) return { kind: "unsupported" };
      const decrypted = await decryptAndSerialize(pdfLib, parsed, auth.fileKey, maxPages);
      if (!decrypted) return { kind: "unsupported" };
      const { bytes: output, pages } = decrypted;
      if (output.length > maxBytes || hasEncryptDictionary(output)) return { kind: "unsupported" };
      await preflightPdfBytes(output, maxBytes, { skipContentBudget: true });
      const serializedPages = countPdfPageObjects(output);
      if (!Number.isSafeInteger(serializedPages) || serializedPages < pages || serializedPages > maxPages) return { kind: "unsupported" };
      return { kind: "unlocked", bytes: new Uint8Array(output), pages };
    };
    const empty = await complete("");
    if (empty) return empty;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) return { kind: "cancelled" };
      const credentials = await readPassword(attempt > 0);
      if (credentials === null || signal?.aborted) return { kind: "cancelled" };
      if (!credentials) return { kind: "locked" };
      const result = await complete(credentials);
      if (result) return result;
    }
    return { kind: "locked" };
  } catch {
    return { kind: "unsupported" };
  }
}
