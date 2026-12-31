import { type Cell, createSharedStringCell, DateStyleTable, MAX_SHEETS, WorkbookError } from "./workbook-core.js";
import { attr, MAX_SHARED_STRINGS, RichTextCollector, resolvePath, scanXml } from "./xlsx-xml.js";
import type { ZipArchiveReader } from "./zip.js";

export function parseWorkbookPart(workbookXml: string): {
  date1904: boolean;
  sheetEntries: Array<{ name: string; rid?: string }>;
  seenSheetRids: Set<string>;
} {
  let date1904 = false;
  const sheetEntries: Array<{ name: string; rid?: string }> = [];
  const seenSheetRids = new Set<string>();
  scanXml(workbookXml, {
    onOpen(local, attrs) {
      if (local === "workbookPr") {
        const raw = attr(attrs, "date1904");
        if (raw !== undefined && /^(?:1|true)$/i.test(raw.trim())) date1904 = true;
      } else if (local === "sheet") {
        if (sheetEntries.length >= MAX_SHEETS) throw new WorkbookError("Workbook exceeds the sheet limit");
        const rid = attr(attrs, "r:id") ?? attr(attrs, "id");
        if (rid) {
          if (seenSheetRids.has(rid)) throw new WorkbookError("Workbook contains duplicate sheet relationship IDs");
          seenSheetRids.add(rid);
        }
        sheetEntries.push({ name: attr(attrs, "name") ?? "", rid });
      }
    },
  });
  return { date1904, sheetEntries, seenSheetRids };
}

export function parseRelsPart(relsXml: string, seenSheetRids: ReadonlySet<string>, reader: ZipArchiveReader): Map<string, string> {
  const rels = new Map<string, string>();
  scanXml(relsXml, {
    onOpen(local, attrs) {
      if (local !== "Relationship") return;
      const id = attr(attrs, "Id");
      const target = attr(attrs, "Target");
      if (!id || !seenSheetRids.has(id)) return;
      if (rels.has(id)) throw new WorkbookError("Workbook contains duplicate relationship IDs");
      if (!target || attr(attrs, "TargetMode") === "External") throw new WorkbookError("Invalid worksheet relationship");
      const path = resolvePath("xl/workbook.xml", target);
      const fallback = /^xl\/xl\//i.test(path) && !reader.has(path);
      rels.set(id, fallback ? path.slice(3) : path);
    },
  });
  return rels;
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
