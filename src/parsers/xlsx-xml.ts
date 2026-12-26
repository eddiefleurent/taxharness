import { MAX_CELL_CHARS, MAX_COLS, MAX_ROWS, WorkbookError } from "./workbook-core.js";

const XML_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

export const MAX_XML_DEPTH = 64;

export const MAX_SHARED_STRINGS = 500_000;

export function decodeXmlText(text: string): string {
  return text
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      const key = name.toLowerCase();
      return Object.hasOwn(XML_ENTITIES, key) ? (XML_ENTITIES[key] ?? whole) : whole;
    })
    .replace(/_x([0-9A-F]{4})_/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

const isXmlSpace = (code: number): boolean => code === 32 || code === 9 || code === 10 || code === 13;

function localName(rawName: string): string {
  const colon = rawName.indexOf(":");
  if (colon === -1) return rawName;
  if (colon === 0 || colon === rawName.length - 1 || rawName.indexOf(":", colon + 1) !== -1) {
    throw new WorkbookError("Malformed .xlsx XML: invalid qualified tag name");
  }
  return rawName.slice(colon + 1);
}

export function attr(attrs: string, name: string): string | undefined {
  let i = 0;
  const len = attrs.length;
  while (i < len) {
    while (i < len && isXmlSpace(attrs.charCodeAt(i))) i++;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && !isXmlSpace(attrs.charCodeAt(i)) && attrs.charCodeAt(i) !== 61) i++;
    const attrName = attrs.slice(nameStart, i);
    while (i < len && isXmlSpace(attrs.charCodeAt(i))) i++;
    if (i >= len || attrs.charCodeAt(i) !== 61) break;
    i++;
    while (i < len && isXmlSpace(attrs.charCodeAt(i))) i++;
    if (i >= len) break;
    const quote = attrs.charCodeAt(i);
    if (quote !== 34 && quote !== 39) break;
    i++;
    const valStart = i;
    const valEnd = attrs.indexOf(quote === 34 ? '"' : "'", i);
    if (valEnd === -1) break;
    if (attrName === name) return decodeXmlText(attrs.slice(valStart, valEnd));
    i = valEnd + 1;
  }
  return undefined;
}

interface XmlHandlers {
  onOpen?: (local: string, attrs: string, selfClosing: boolean) => void;
  onClose?: (local: string) => void;
  onText?: (text: string, isCdata: boolean, continued?: boolean) => void;
}

interface XmlScanner {
  write(chunk: string): void;
  finish(): void;
}

export const MAX_TAG_CHARS = 256 * 1024;
const MAX_ENTITY_LOOKBACK = 32;

function holdBackTextTail(text: string, start: number): number {
  const len = text.length;
  let flushEnd = len;

  const ampMin = Math.max(start, len - MAX_ENTITY_LOOKBACK);
  for (let i = len - 1; i >= ampMin; i--) {
    const ch = text.charCodeAt(i);
    if (ch === 59) break;
    if (ch === 38) {
      const tail = text.slice(i + 1);
      if (/^(?:#(?:[xX][0-9a-fA-F]*|\d*)?|[a-zA-Z]*)$/.test(tail)) {
        flushEnd = i;
      }
      break;
    }
  }

  const escMin = Math.max(start, len - 6);
  const escTail = text.slice(escMin);
  const escMatch = /_(?:[xX][0-9a-fA-F]{0,4})?$/.exec(escTail);
  if (escMatch) {
    const escPos = escMin + escMatch.index;
    let precedingEscapes = 0;
    let probe = escPos;
    while (probe >= start + 6 && /^_x[0-9a-fA-F]{4}$/i.test(text.slice(probe - 6, probe))) {
      precedingEscapes++;
      probe -= 6;
    }
    if (precedingEscapes % 2 === 0 && escPos < flushEnd) flushEnd = escPos;
  }

  return flushEnd;
}

type ScannerMode = "text" | "comment" | "pi" | "cdata";

export function createXmlScanner(handlers: XmlHandlers): XmlScanner {
  const stack: string[] = [];
  let mode: ScannerMode = "text";
  let carry = "";
  let textContinued = false;
  let cdataContinued = false;

  const pump = (chunk: string, eof: boolean): void => {
    const buf = carry.length > 0 ? carry + chunk : chunk;
    carry = "";
    const len = buf.length;
    let pos = 0;

    while (pos < len) {
      if (mode === "comment") {
        const end = buf.indexOf("-->", pos);
        if (end === -1) {
          if (eof) throw new WorkbookError("Malformed .xlsx XML: unclosed comment");
          carry = buf.slice(Math.max(pos, len - 2));
          return;
        }
        pos = end + 3;
        mode = "text";
        textContinued = false;
        continue;
      }

      if (mode === "pi") {
        const end = buf.indexOf("?>", pos);
        if (end === -1) {
          if (eof) throw new WorkbookError("Malformed .xlsx XML: unclosed processing instruction");
          carry = buf.slice(Math.max(pos, len - 1));
          return;
        }
        pos = end + 2;
        mode = "text";
        textContinued = false;
        continue;
      }

      if (mode === "cdata") {
        const end = buf.indexOf("]]>", pos);
        if (end === -1) {
          if (eof) throw new WorkbookError("Malformed .xlsx XML: unclosed CDATA section");
          const flushEnd = Math.max(pos, len - 2);
          if (flushEnd > pos) {
            handlers.onText?.(buf.slice(pos, flushEnd), true, cdataContinued);
            cdataContinued = true;
          }
          carry = buf.slice(flushEnd);
          return;
        }
        if (handlers.onText && end > pos) handlers.onText(buf.slice(pos, end), true, cdataContinued);
        pos = end + 3;
        mode = "text";
        cdataContinued = false;
        textContinued = false;
        continue;
      }

      const lt = buf.indexOf("<", pos);
      if (lt === -1) {
        if (eof) {
          if (handlers.onText && pos < len) handlers.onText(buf.slice(pos), false, textContinued);
          return;
        }
        const flushEnd = holdBackTextTail(buf, pos);
        if (flushEnd > pos) {
          handlers.onText?.(buf.slice(pos, flushEnd), false, textContinued);
          textContinued = true;
        }
        carry = buf.slice(flushEnd);
        return;
      }

      if (lt > pos) {
        handlers.onText?.(buf.slice(pos, lt), false, textContinued);
        textContinued = false;
      }
      if (lt + 1 >= len) {
        if (eof) throw new WorkbookError("Malformed .xlsx XML: truncated tag");
        carry = buf.slice(lt);
        return;
      }
      const next = buf.charCodeAt(lt + 1);

      if (next === 33) {
        if (buf.startsWith("<!--", lt)) {
          pos = lt + 4;
          mode = "comment";
          textContinued = false;
          continue;
        }
        if (buf.startsWith("<![CDATA[", lt)) {
          pos = lt + 9;
          mode = "cdata";
          cdataContinued = false;
          textContinued = false;
          continue;
        }
        const rem = buf.slice(lt);
        if (!eof && ("<!--".startsWith(rem) || "<![CDATA[".startsWith(rem))) {
          carry = rem;
          return;
        }
        throw new WorkbookError("Malformed .xlsx XML: unsupported declaration");
      }

      if (next === 63) {
        pos = lt + 2;
        mode = "pi";
        textContinued = false;
        continue;
      }

      if (next === 47) {
        const tagLimit = Math.min(len, lt + MAX_TAG_CHARS);
        let i = lt + 2;
        while (i < tagLimit && !isXmlSpace(buf.charCodeAt(i)) && buf.charCodeAt(i) !== 62) i++;
        const nameEnd = i;
        while (i < tagLimit && isXmlSpace(buf.charCodeAt(i))) i++;
        if (i >= lt + MAX_TAG_CHARS) throw new WorkbookError("Malformed .xlsx XML: closing tag exceeds the character limit");
        if (i >= len && !eof) {
          carry = buf.slice(lt);
          return;
        }
        const rawName = buf.slice(lt + 2, nameEnd);
        if (!rawName || i >= len || buf.charCodeAt(i) !== 62) throw new WorkbookError("Malformed .xlsx XML: invalid closing tag");
        if (stack.pop() !== rawName) throw new WorkbookError("Malformed .xlsx XML: mismatched closing tag");
        handlers.onClose?.(localName(rawName));
        pos = i + 1;
        textContinued = false;
        continue;
      }

      const tagLimit = Math.min(len, lt + MAX_TAG_CHARS);
      let i = lt + 1;
      while (i < tagLimit) {
        const ch = buf.charCodeAt(i);
        if (isXmlSpace(ch) || ch === 62 || ch === 47) break;
        if (ch === 60) throw new WorkbookError("Malformed .xlsx XML: unexpected '<' in tag");
        i++;
      }
      if (i >= lt + MAX_TAG_CHARS) throw new WorkbookError("Malformed .xlsx XML: tag exceeds the character limit");
      if (i >= len) {
        if (eof) throw new WorkbookError("Malformed .xlsx XML: unclosed tag");
        carry = buf.slice(lt);
        return;
      }
      const rawName = buf.slice(lt + 1, i);
      if (!rawName) throw new WorkbookError("Malformed .xlsx XML: empty tag name");
      const local = localName(rawName);
      const attrStart = i;
      let needMore = false;
      while (i < tagLimit) {
        const ch = buf.charCodeAt(i);
        if (ch === 34 || ch === 39) {
          const endQuote = buf.indexOf(ch === 34 ? '"' : "'", i + 1);
          if (endQuote === -1) {
            if (len - lt >= MAX_TAG_CHARS) throw new WorkbookError("Malformed .xlsx XML: tag exceeds the character limit");
            if (eof) throw new WorkbookError("Malformed .xlsx XML: unclosed attribute quote");
            needMore = true;
            break;
          }
          if (endQuote >= lt + MAX_TAG_CHARS) throw new WorkbookError("Malformed .xlsx XML: tag exceeds the character limit");
          i = endQuote + 1;
          continue;
        }
        if (ch === 62) break;
        if (ch === 60) throw new WorkbookError("Malformed .xlsx XML: unexpected '<' in tag");
        i++;
      }
      if (!needMore && i >= lt + MAX_TAG_CHARS) throw new WorkbookError("Malformed .xlsx XML: tag exceeds the character limit");
      if (needMore || i >= len) {
        if (eof) throw new WorkbookError("Malformed .xlsx XML: unclosed tag");
        carry = buf.slice(lt);
        return;
      }

      const selfClosing = i > attrStart && buf.charCodeAt(i - 1) === 47;
      const attrs = buf.slice(attrStart, selfClosing ? i - 1 : i);
      if (!selfClosing) {
        if (stack.length >= MAX_XML_DEPTH) throw new WorkbookError("Malformed .xlsx XML: element nesting limit exceeded");
        stack.push(rawName);
      }
      handlers.onOpen?.(local, attrs, selfClosing);
      pos = i + 1;
      textContinued = false;
    }

    if (eof) {
      if (mode === "comment") throw new WorkbookError("Malformed .xlsx XML: unclosed comment");
      if (mode === "pi") throw new WorkbookError("Malformed .xlsx XML: unclosed processing instruction");
      if (mode === "cdata") throw new WorkbookError("Malformed .xlsx XML: unclosed CDATA section");
    }
  };

  return {
    write(chunk: string): void {
      if (chunk.length > 0) pump(chunk, false);
    },
    finish(): void {
      pump("", true);
      if (stack.length > 0) throw new WorkbookError("Malformed .xlsx XML: unclosed element");
    },
  };
}

export function scanXml(xml: string, handlers: XmlHandlers): void {
  const scanner = createXmlScanner(handlers);
  scanner.write(xml);
  scanner.finish();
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

export function createXmlDecoder() {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return (bytes?: Uint8Array, stream = false): string => {
    try {
      return decoder.decode(bytes, { stream });
    } catch {
      throw new WorkbookError("Invalid UTF-8 in .xlsx XML");
    }
  };
}

export function checkCellRange(pos: [number, number] | undefined): asserts pos is [number, number] {
  if (!pos) throw new WorkbookError("Invalid .xlsx cell reference");
  if (pos[0] < 0 || pos[0] >= MAX_ROWS || pos[1] >= MAX_COLS) throw new WorkbookError("Spreadsheet cell is outside the supported range");
}

export function cellRef(ref: string): [number, number] | undefined {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(ref);
  if (!m) return undefined;
  let col = 0;
  for (const ch of m[1] ?? "") col = col * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]) - 1, col - 1];
}

export function resolvePath(base: string, target: string): string {
  const path = target.replace(/\\/g, "/");
  const parts = path.startsWith("/") ? [] : base.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "..") {
      if (!parts.length) throw new WorkbookError("Invalid worksheet target path");
      parts.pop();
    } else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}
