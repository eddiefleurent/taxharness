import * as pdfLib from "pdf-lib";
import {
  applyLegacyDecryption,
  authenticateLegacyPassword,
  type CapturedObjStm,
  decryptBytesR4,
  inspectLegacyEncryption,
  type PdfContextLike,
  type ResolvedCryptFilters,
  resolveCryptFiltersWithPdfLib,
} from "../../security/pdf-decrypt-legacy.js";

export { decryptBytesR4 };

export function resolveCryptFilters(context: PdfContextLike, encryptDict: pdfLib.PDFDict): ResolvedCryptFilters {
  return resolveCryptFiltersWithPdfLib(pdfLib, context, encryptDict);
}

export async function decryptStandardR4(
  bytes: Uint8Array,
  context: PdfContextLike,
  encryptDict: pdfLib.PDFDict,
  encryptRef: unknown,
  capturedObjStms: CapturedObjStm[],
  origForStream: typeof pdfLib.PDFObjectStreamParser.forStream,
): Promise<Uint8Array> {
  const params = inspectLegacyEncryption(pdfLib, context, encryptDict, 4, 4);
  if (!params) return bytes;
  const auth = authenticateLegacyPassword(params, "");
  if (!auth) return bytes;
  await applyLegacyDecryption(pdfLib, context, encryptRef, capturedObjStms, origForStream, params, auth.fileKey);
  if (encryptRef instanceof pdfLib.PDFRef) context.delete(encryptRef);
  delete context.trailerInfo.Encrypt;
  return pdfLib.PDFWriter.forContext(context, Number.POSITIVE_INFINITY).serializeToBuffer();
}
