import type * as PdfLib from "pdf-lib";
import { canonicalPdfName } from "./pdf-preflight-content-scan.js";

type PdfLibModule = typeof PdfLib;

const EMPTY_ALIASES: ReadonlySet<string> = new Set();

export interface PdfDictLookup {
  lookupPlainKey(dict: PdfLib.PDFDict, name: string): PdfLib.PDFObject | undefined;
  lookupResourcesDict(dict: PdfLib.PDFDict, fallback: PdfLib.PDFDict | undefined): PdfLib.PDFDict | undefined;
}

export function createPdfDictLookup(pdfLib: PdfLibModule, onVisit: () => void, onTooComplex: () => never): PdfDictLookup {
  const aliasCache = new WeakMap<PdfLib.PDFDict, ReadonlySet<string>>();

  const getAliases = (dict: PdfLib.PDFDict): ReadonlySet<string> => {
    const cached = aliasCache.get(dict);
    if (cached !== undefined) return cached;
    let aliases: Set<string> | undefined;
    for (const key of dict.keys()) {
      onVisit();
      const canonical = canonicalPdfName(key.decodeText());
      if (key !== pdfLib.PDFName.of(canonical)) {
        if (!aliases) aliases = new Set();
        aliases.add(canonical);
      }
    }
    const resolved = aliases ?? EMPTY_ALIASES;
    aliasCache.set(dict, resolved);
    return resolved;
  };

  const lookupPlainKey = (dict: PdfLib.PDFDict, name: string): PdfLib.PDFObject | undefined => {
    if (getAliases(dict).has(name)) onTooComplex();
    const value = dict.lookup(pdfLib.PDFName.of(name));
    return value === pdfLib.PDFNull ? undefined : value;
  };

  const lookupResourcesDict = (dict: PdfLib.PDFDict, fallback: PdfLib.PDFDict | undefined): PdfLib.PDFDict | undefined => {
    const raw = lookupPlainKey(dict, "Resources");
    if (raw === undefined) return fallback;
    if (!(raw instanceof pdfLib.PDFDict)) onTooComplex();
    return raw;
  };

  return { lookupPlainKey, lookupResourcesDict };
}
