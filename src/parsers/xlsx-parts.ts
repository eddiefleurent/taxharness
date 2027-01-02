import { type Cell, createSharedStringCell, DateStyleTable, MAX_CELL_CHARS, MAX_SHEETS, WorkbookError } from "./workbook-core.js";
import { attr, decodeXmlText, forEachAttr, MAX_SHARED_STRINGS, resolvePath, scanXml } from "./xlsx-xml.js";
import type { ZipArchiveReader } from "./zip.js";

const REL_NAMESPACES = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  "http://purl.oclc.org/ooxml/officeDocument/relationships",
]);

const SHARED_STRINGS_REL_TYPES = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings",
  "http://purl.oclc.org/ooxml/officeDocument/relationships/sharedStrings",
]);

const STYLES_REL_TYPES = new Set([
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
  "http://purl.oclc.org/ooxml/officeDocument/relationships/styles",
]);

interface WorkbookRelationships {
  sheets: Map<string, string>;
  sharedStringsPath?: string;
  stylesPath?: string;
}

function resolveRelTarget(target: string | undefined, targetMode: string | undefined, label: string, reader: ZipArchiveReader): string {
  const trimmed = target?.trim();
  if (!trimmed || targetMode?.trim().toLowerCase() === "external") {
    throw new WorkbookError(`Invalid ${label} relationship`);
  }
  const path = resolvePath("xl/workbook.xml", trimmed, label);
  if (!path) throw new WorkbookError(`Invalid ${label} relationship`);
  const fallback = /^xl\/xl\//i.test(path) && !reader.has(path);
  return fallback ? path.slice(3) : path;
}

export function parseWorkbookPart(workbookXml: string): {
  date1904: boolean;
  sheetEntries: Array<{ name: string; rid?: string }>;
  seenSheetRids: Set<string>;
} {
  let date1904 = false;
  const sheetEntries: Array<{ name: string; rid?: string }> = [];
  const seenSheetRids = new Set<string>();
  const activeNs = new Map<string, string>();
  const nsStack: Array<Array<[string, string | undefined]>> = [];

  const restoreFrame = (frame: Array<[string, string | undefined]>) => {
    for (let i = frame.length - 1; i >= 0; i--) {
      const entry = frame[i];
      if (!entry) continue;
      if (entry[1] === undefined) activeNs.delete(entry[0]);
      else activeNs.set(entry[0], entry[1]);
    }
  };

  scanXml(workbookXml, {
    onOpen(local, attrs, selfClosing) {
      const frame: Array<[string, string | undefined]> = [];
      let sheetName = "";
      let fallbackRId: string | undefined;
      let fallbackId: string | undefined;
      let prefixedIds: Array<[string, string]> | undefined;

      forEachAttr(attrs, (name, value) => {
        if (name.startsWith("xmlns:") && name.length > 6) {
          const prefix = name.slice(6);
          frame.push([prefix, activeNs.get(prefix)]);
          activeNs.set(prefix, value.trim());
        } else if (local === "sheet") {
          if (name === "name") sheetName = value;
          else if (name === "id") fallbackId = value;
          else if (name.endsWith(":id") && name.length > 3) {
            const prefix = name.slice(0, -3);
            if (prefix === "r") fallbackRId = value;
            prefixedIds ??= [];
            prefixedIds.push([prefix, value]);
          }
        }
      });

      if (local === "workbookPr") {
        const raw = attr(attrs, "date1904");
        if (raw !== undefined && /^(?:1|true)$/i.test(raw.trim())) date1904 = true;
      } else if (local === "sheet") {
        if (sheetEntries.length >= MAX_SHEETS) throw new WorkbookError("Workbook exceeds the sheet limit");
        let nsRid: string | undefined;
        if (prefixedIds) {
          for (const [prefix, value] of prefixedIds) {
            const uri = activeNs.get(prefix);
            if (uri && REL_NAMESPACES.has(uri)) {
              nsRid = value;
              break;
            }
          }
        }
        const rid = nsRid ?? (!activeNs.has("r") ? fallbackRId : undefined) ?? fallbackId;
        if (rid) {
          if (seenSheetRids.has(rid)) throw new WorkbookError("Workbook contains duplicate sheet relationship IDs");
          seenSheetRids.add(rid);
        }
        sheetEntries.push({ name: sheetName, rid });
      }

      if (selfClosing) restoreFrame(frame);
      else nsStack.push(frame);
    },
    onClose() {
      const frame = nsStack.pop();
      if (frame) restoreFrame(frame);
    },
  });
  return { date1904, sheetEntries, seenSheetRids };
}

export function parseRelsPart(relsXml: string, seenSheetRids: ReadonlySet<string>, reader: ZipArchiveReader): WorkbookRelationships {
  const sheets = new Map<string, string>();
  let sharedStringsPath: string | undefined;
  let stylesPath: string | undefined;
  scanXml(relsXml, {
    onOpen(local, attrs) {
      if (local !== "Relationship") return;
      const id = attr(attrs, "Id");
      const target = attr(attrs, "Target");
      const type = attr(attrs, "Type")?.trim();
      const targetMode = attr(attrs, "TargetMode");
      if (id && seenSheetRids.has(id)) {
        if (sheets.has(id)) throw new WorkbookError("Workbook contains duplicate relationship IDs");
        sheets.set(id, resolveRelTarget(target, targetMode, "worksheet", reader));
        return;
      }
      if (type && SHARED_STRINGS_REL_TYPES.has(type)) {
        const resolved = resolveRelTarget(target, targetMode, "sharedStrings", reader);
        sharedStringsPath ??= resolved;
      } else if (type && STYLES_REL_TYPES.has(type)) {
        const resolved = resolveRelTarget(target, targetMode, "styles", reader);
        stylesPath ??= resolved;
      }
    },
  });
  return { sheets, ...(sharedStringsPath !== undefined ? { sharedStringsPath } : {}), ...(stylesPath !== undefined ? { stylesPath } : {}) };
}

export class RichTextCollector {
  active = false;
  rPhDepth = 0;
  inT = false;
  text = "";
  constructor(private readonly maxChars = MAX_CELL_CHARS) {}
  start(): void {
    this.active = true;
    this.rPhDepth = 0;
    this.inT = false;
    this.text = "";
  }
  stop(): void {
    this.active = false;
    this.rPhDepth = 0;
    this.inT = false;
  }
  reset(): void {
    this.stop();
    this.text = "";
  }
  onOpen(local: string, selfClosing: boolean): void {
    if (!this.active || selfClosing) return;
    if (local === "rPh") this.rPhDepth++;
    else if (local === "t" && this.rPhDepth === 0) this.inT = true;
  }
  onText(chunk: string, isCdata: boolean): void {
    if (!this.inT) return;
    const decoded = isCdata ? chunk : decodeXmlText(chunk);
    if (this.text.length + decoded.length > this.maxChars) {
      throw new WorkbookError("Spreadsheet cell exceeds the character limit");
    }
    this.text += decoded;
  }
  onClose(local: string): void {
    if (!this.active) return;
    if (local === "t") this.inT = false;
    else if (local === "rPh" && this.rPhDepth > 0) this.rPhDepth--;
  }
}

export function parseSharedStringsPart(sharedXml: string, maxCellChars: number): Array<Extract<Cell, { kind: "string" }>> {
  const shared: Array<Extract<Cell, { kind: "string" }>> = [];
  const rich = new RichTextCollector(maxCellChars);
  scanXml(sharedXml, {
    onOpen(local, _attrs, selfClosing) {
      if (local === "si") {
        if (rich.active) throw new WorkbookError("Malformed .xlsx XML: nested <si> element");
        if (shared.length >= MAX_SHARED_STRINGS) throw new WorkbookError("Workbook exceeds the shared strings limit");
        if (selfClosing) shared.push(createSharedStringCell(""));
        else rich.start();
      } else {
        rich.onOpen(local, selfClosing);
      }
    },
    onText: (chunk, isCdata) => rich.onText(chunk, isCdata),
    onClose(local) {
      if (local === "si" && rich.active) {
        shared.push(createSharedStringCell(rich.text));
        rich.reset();
      } else {
        rich.onClose(local);
      }
    },
  });
  return shared;
}

export function parseStylesPart(stylesXml: string): (style: number) => boolean {
  const styles = new DateStyleTable();
  let inCellXfs = false;
  let seenCellXfs = false;
  scanXml(stylesXml, {
    onOpen(local, attrs, selfClosing) {
      if (local === "numFmt") {
        styles.addFormat(Number(attr(attrs, "numFmtId")), attr(attrs, "formatCode"));
      } else if (local === "cellXfs" && !seenCellXfs) {
        seenCellXfs = true;
        if (!selfClosing) inCellXfs = true;
      } else if (local === "xf" && inCellXfs) {
        styles.addStyle(Number(attr(attrs, "numFmtId") ?? 0));
      }
    },
    onClose(local) {
      if (local === "cellXfs") inCellXfs = false;
    },
  });
  return styles.build();
}
