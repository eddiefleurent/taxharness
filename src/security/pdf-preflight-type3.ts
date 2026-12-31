import type * as PdfLib from "pdf-lib";
import { type ContentScanResult, canonicalPdfName } from "./pdf-preflight-content-scan.js";

type PdfLibModule = typeof PdfLib;

interface Type3FontInfo {
  scope: PdfLib.PDFDict | undefined;
  charProcs: Map<string, PdfLib.PDFRawStream[]>;
  allStreams: PdfLib.PDFRawStream[];
  codeToGlyph: ReadonlyArray<string | undefined>;
  encodingAmbiguous: boolean;
}

export interface Type3Scope {
  fonts: Map<string, Type3FontInfo[]>;
  fontList: Type3FontInfo[];
}

interface FormCostLike {
  effectiveBytes: number;
  doCalls: number;
  maxSubtreeDepth: number;
}

interface Type3BudgetLimits {
  pageBytes: number;
  pageCalls: number;
}

const ASCII_GLYPHS = (
  "space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash " +
  "zero one two three four five six seven eight nine colon semicolon less equal greater question at " +
  "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave " +
  "a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde"
).split(" ");

const WIN_ANSI_HIGH = (
  "bullet Euro bullet quotesinglbase florin quotedblbase ellipsis dagger daggerdbl circumflex perthousand Scaron guilsinglleft OE bullet Zcaron " +
  "bullet bullet quoteleft quoteright quotedblleft quotedblright bullet endash emdash tilde trademark scaron guilsinglright oe bullet zcaron Ydieresis " +
  "space exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron " +
  "degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown " +
  "Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis " +
  "Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls " +
  "agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis " +
  "eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis"
).split(" ");

const MAC_ROMAN_HIGH = (
  "Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave " +
  "ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis " +
  "dagger degree cent sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE Oslash " +
  "infinity plusminus lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ordmasculine Omega ae oslash " +
  "questiondown exclamdown logicalnot radical florin approxequal Delta guillemotleft guillemotright ellipsis space Agrave Atilde Otilde OE oe " +
  "endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl " +
  "daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex " +
  "apple Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron"
).split(" ");

const STANDARD_DIFFS = (
  "39 quoteright 96 quoteleft 161 exclamdown 162 cent 163 sterling 164 fraction 165 yen 166 florin 167 section 168 currency 169 quotesingle " +
  "170 quotedblleft 171 guillemotleft 172 guilsinglleft 173 guilsinglright 174 fi 175 fl 177 endash 178 dagger 179 daggerdbl 180 periodcentered " +
  "182 paragraph 183 bullet 184 quotesinglbase 185 quotedblbase 186 quotedblright 187 guillemotright 188 ellipsis 189 perthousand 191 questiondown " +
  "193 grave 194 acute 195 circumflex 196 tilde 197 macron 198 breve 199 dotaccent 200 dieresis 202 ring 203 cedilla 205 hungarumlaut " +
  "206 ogonek 207 caron 208 emdash 225 AE 227 ordfeminine 232 Lslash 233 Oslash 234 OE 235 ordmasculine 241 ae 245 dotlessi 248 lslash " +
  "249 oslash 250 oe 251 germandbls"
).split(" ");

export function addBounded(current: number, delta: number, limit: number, onTooLarge: () => never): number {
  const next = current + delta;
  if (!Number.isSafeInteger(next) || next > limit) onTooLarge();
  return next;
}

export function mulBounded(a: number, b: number, limit: number, onTooLarge: () => never): number {
  const prod = a * b;
  if (!Number.isSafeInteger(prod) || prod > limit) onTooLarge();
  return prod;
}

function buildAsciiBase(): Array<string | undefined> {
  const table: Array<string | undefined> = new Array(256).fill(undefined);
  for (let i = 0; i < ASCII_GLYPHS.length; i++) table[0x20 + i] = ASCII_GLYPHS[i];
  return table;
}

function buildBaseEncoding(name: string): Array<string | undefined> | null {
  if (name === "WinAnsiEncoding") {
    const table = buildAsciiBase();
    for (let i = 0; i < WIN_ANSI_HIGH.length; i++) table[0x7f + i] = WIN_ANSI_HIGH[i];
    return table;
  }
  if (name === "MacRomanEncoding") {
    const table = buildAsciiBase();
    for (let i = 0; i < MAC_ROMAN_HIGH.length; i++) table[0x80 + i] = MAC_ROMAN_HIGH[i];
    return table;
  }
  if (name === "StandardEncoding") {
    const table = buildAsciiBase();
    for (let i = 0; i < STANDARD_DIFFS.length; i += 2) table[Number(STANDARD_DIFFS[i])] = STANDARD_DIFFS[i + 1];
    return table;
  }
  return null;
}

export function lookupPlainKey(
  pdfLib: PdfLibModule,
  dict: PdfLib.PDFDict,
  name: string,
  onTooComplex: () => never,
): PdfLib.PDFObject | undefined {
  const plain = pdfLib.PDFName.of(name);
  for (const key of dict.keys()) if (key !== plain && canonicalPdfName(key.decodeText()) === name) onTooComplex();
  const value = dict.lookup(plain);
  return value === pdfLib.PDFNull ? undefined : value;
}

export function lookupResourcesDict(
  pdfLib: PdfLibModule,
  dict: PdfLib.PDFDict,
  fallback: PdfLib.PDFDict | undefined,
  onTooComplex: () => never,
): PdfLib.PDFDict | undefined {
  const raw = lookupPlainKey(pdfLib, dict, "Resources", onTooComplex);
  if (raw === undefined) return fallback;
  if (!(raw instanceof pdfLib.PDFDict)) onTooComplex();
  return raw;
}

function resolveType3Encoding(
  pdfLib: PdfLibModule,
  font: PdfLib.PDFDict,
  onVisit: () => void,
  onTooComplex: () => never,
): { codeToGlyph: ReadonlyArray<string | undefined>; ambiguous: boolean } {
  const { PDFArray, PDFDict, PDFName, PDFNumber } = pdfLib;
  const encoding = lookupPlainKey(pdfLib, font, "Encoding", onTooComplex);
  if (encoding === undefined) return { codeToGlyph: [], ambiguous: true };
  if (encoding instanceof PDFName) {
    const table = buildBaseEncoding(canonicalPdfName(encoding.decodeText()));
    return table ? { codeToGlyph: table, ambiguous: false } : { codeToGlyph: [], ambiguous: true };
  }
  if (!(encoding instanceof PDFDict)) return { codeToGlyph: [], ambiguous: true };
  const baseObj = lookupPlainKey(pdfLib, encoding, "BaseEncoding", onTooComplex);
  let table: Array<string | undefined>;
  if (baseObj === undefined) table = new Array<string | undefined>(256).fill(undefined);
  else if (baseObj instanceof PDFName) {
    const base = buildBaseEncoding(canonicalPdfName(baseObj.decodeText()));
    if (!base) return { codeToGlyph: [], ambiguous: true };
    table = base;
  } else return { codeToGlyph: [], ambiguous: true };
  const diffs = lookupPlainKey(pdfLib, encoding, "Differences", onTooComplex);
  if (diffs === undefined) return { codeToGlyph: table, ambiguous: false };
  if (!(diffs instanceof PDFArray)) return { codeToGlyph: [], ambiguous: true };
  let code = -1;
  for (let i = 0; i < diffs.size(); i++) {
    onVisit();
    const item = diffs.lookup(i);
    if (item instanceof PDFNumber) {
      const n = item.asNumber();
      if (!Number.isInteger(n) || n < 0 || n > 255) return { codeToGlyph: [], ambiguous: true };
      code = n;
    } else if (item instanceof PDFName) {
      if (code < 0 || code > 255) return { codeToGlyph: [], ambiguous: true };
      table[code] = canonicalPdfName(item.decodeText());
      code += 1;
    } else return { codeToGlyph: [], ambiguous: true };
  }
  return { codeToGlyph: table, ambiguous: false };
}

export function indexType3Fonts(
  pdfLib: PdfLibModule,
  resources: PdfLib.PDFDict,
  onVisit: () => void,
  onTooComplex: () => never,
): Type3Scope {
  const fonts = new Map<string, Type3FontInfo[]>();
  const fontList: Type3FontInfo[] = [];
  const { PDFDict, PDFName, PDFRawStream, PDFRef } = pdfLib;
  const fontDict = lookupPlainKey(pdfLib, resources, "Font", onTooComplex);
  if (fontDict === undefined) return { fonts, fontList };
  if (!(fontDict instanceof PDFDict)) onTooComplex();
  for (const key of fontDict.keys()) {
    onVisit();
    const font = fontDict.lookup(key);
    if (font instanceof PDFRef) onTooComplex();
    if (!(font instanceof PDFDict)) continue;
    const subtype = lookupPlainKey(pdfLib, font, "Subtype", onTooComplex);
    if (!(subtype instanceof PDFName) || canonicalPdfName(subtype.decodeText()) !== "Type3") continue;
    const scope = lookupResourcesDict(pdfLib, font, resources, onTooComplex);
    const charProcsRaw = lookupPlainKey(pdfLib, font, "CharProcs", onTooComplex);
    if (charProcsRaw !== undefined && !(charProcsRaw instanceof PDFDict)) onTooComplex();
    const charProcs = new Map<string, PdfLib.PDFRawStream[]>();
    const uniqueStreams = new Set<PdfLib.PDFRawStream>();
    if (charProcsRaw instanceof PDFDict) {
      for (const glyphKey of charProcsRaw.keys()) {
        onVisit();
        const glyph = charProcsRaw.lookup(glyphKey);
        if (glyph instanceof PDFRef) onTooComplex();
        if (!(glyph instanceof PDFRawStream)) continue;
        const glyphName = canonicalPdfName(glyphKey.decodeText());
        const list = charProcs.get(glyphName);
        if (list) list.push(glyph);
        else charProcs.set(glyphName, [glyph]);
        uniqueStreams.add(glyph);
      }
    }
    const { codeToGlyph, ambiguous } = resolveType3Encoding(pdfLib, font, onVisit, onTooComplex);
    const info: Type3FontInfo = { scope, charProcs, allStreams: [...uniqueStreams], codeToGlyph, encodingAmbiguous: ambiguous };
    const name = canonicalPdfName(key.decodeText());
    const sameName = fonts.get(name);
    if (sameName) sameName.push(info);
    else fonts.set(name, [info]);
    fontList.push(info);
  }
  return { fonts, fontList };
}

export async function chargeType3Draws(
  type3Scope: Type3Scope,
  scan: ContentScanResult | undefined,
  includeBaseline: boolean,
  depth: number,
  cost: FormCostLike,
  evaluateForm: (form: PdfLib.PDFRawStream, callerResources: PdfLib.PDFDict | undefined, depth: number) => Promise<FormCostLike>,
  limits: Type3BudgetLimits,
  onTooComplex: () => never,
  onTooLarge: () => never,
): Promise<void> {
  if (scan?.ambiguousText) onTooComplex();
  const perFontDraws = new Map<Type3FontInfo, Map<PdfLib.PDFRawStream, number>>();
  const perFontFallback = new Map<Type3FontInfo, number>();
  if (scan) {
    for (const [fontName, byteCounts] of scan.fontDraws) {
      const matched = type3Scope.fonts.get(fontName);
      if (!matched) continue;
      for (const info of matched) {
        if (info.encodingAmbiguous) {
          let total = 0;
          for (let c = 0; c < 256; c++) total += byteCounts[c] ?? 0;
          if (total > 0) perFontFallback.set(info, (perFontFallback.get(info) ?? 0) + total);
          continue;
        }
        let drawMap = perFontDraws.get(info);
        for (let c = 0; c < 256; c++) {
          const count = byteCounts[c] ?? 0;
          if (count === 0) continue;
          const glyphName = info.codeToGlyph[c] ?? ".notdef";
          const streams = info.charProcs.get(glyphName);
          if (!streams) continue;
          if (!drawMap) {
            drawMap = new Map();
            perFontDraws.set(info, drawMap);
          }
          for (const stream of streams) drawMap.set(stream, (drawMap.get(stream) ?? 0) + count);
        }
      }
    }
  }
  const unknownDraws = scan?.unknownFontDraws ?? 0;
  let maxScopeBytes = 0;
  let maxScopeCalls = 0;
  let maxScopeDepth = 0;
  for (const info of type3Scope.fontList) {
    const drawMap = perFontDraws.get(info);
    const fallbackDraws = perFontFallback.get(info) ?? 0;
    const evaluateAll = includeBaseline || fallbackDraws > 0 || unknownDraws > 0;
    const streamsToEval = evaluateAll ? info.allStreams : drawMap ? [...drawMap.keys()] : [];
    let maxFontBytes = 0;
    let maxFontCalls = 0;
    let maxFontDepth = 0;
    for (const stream of streamsToEval) {
      const childCost = await evaluateForm(stream, info.scope, depth + 1);
      maxFontBytes = Math.max(maxFontBytes, childCost.effectiveBytes);
      maxFontCalls = Math.max(maxFontCalls, childCost.doCalls);
      maxFontDepth = Math.max(maxFontDepth, childCost.maxSubtreeDepth);
      const drawCount = drawMap?.get(stream) ?? 0;
      const multiplier = includeBaseline ? Math.max(1, drawCount) : drawCount;
      if (multiplier > 0) {
        const addedBytes = mulBounded(multiplier, childCost.effectiveBytes, limits.pageBytes, onTooLarge);
        cost.effectiveBytes = addBounded(cost.effectiveBytes, addedBytes, limits.pageBytes, onTooLarge);
        const addedCalls = mulBounded(multiplier, childCost.doCalls, limits.pageCalls, onTooLarge);
        cost.doCalls = addBounded(cost.doCalls, addedCalls, limits.pageCalls, onTooLarge);
        cost.maxSubtreeDepth = Math.max(cost.maxSubtreeDepth, 1 + childCost.maxSubtreeDepth);
      }
    }
    if (fallbackDraws > 0) {
      const addedBytes = mulBounded(fallbackDraws, maxFontBytes, limits.pageBytes, onTooLarge);
      cost.effectiveBytes = addBounded(cost.effectiveBytes, addedBytes, limits.pageBytes, onTooLarge);
      const addedCalls = mulBounded(fallbackDraws, maxFontCalls, limits.pageCalls, onTooLarge);
      cost.doCalls = addBounded(cost.doCalls, addedCalls, limits.pageCalls, onTooLarge);
      if (maxFontDepth > 0) cost.maxSubtreeDepth = Math.max(cost.maxSubtreeDepth, 1 + maxFontDepth);
    }
    maxScopeBytes = Math.max(maxScopeBytes, maxFontBytes);
    maxScopeCalls = Math.max(maxScopeCalls, maxFontCalls);
    maxScopeDepth = Math.max(maxScopeDepth, maxFontDepth);
  }
  if (unknownDraws > 0) {
    const addedBytes = mulBounded(unknownDraws, maxScopeBytes, limits.pageBytes, onTooLarge);
    cost.effectiveBytes = addBounded(cost.effectiveBytes, addedBytes, limits.pageBytes, onTooLarge);
    const addedCalls = mulBounded(unknownDraws, maxScopeCalls, limits.pageCalls, onTooLarge);
    cost.doCalls = addBounded(cost.doCalls, addedCalls, limits.pageCalls, onTooLarge);
    if (maxScopeDepth > 0) cost.maxSubtreeDepth = Math.max(cost.maxSubtreeDepth, 1 + maxScopeDepth);
  }
}
