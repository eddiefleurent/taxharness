export type ScannedExport = { file: string; name: string; localName: string; line: number; kind: "value" | "type" };

export type ScannedSpecRef = { spec: string; names: string[]; wildcard: boolean };

export type ModuleScanResult = {
  refs: ScannedSpecRef[];
  starExports: string[];
  exports: ScannedExport[];
  hasDynamicImport: boolean;
  uncertain: boolean;
};

type NamedClauseItem = { original: string; exported: string; exportedOffset: number; isTypeOnly: boolean };

const STATEMENT_START = /(?:^|[;{}\n])[ \t]*(import|export)\b/g;
const FROM_CLAUSE =
  /(import|export)(\s+type(?=[\s{*]))?\s*(\*(?:\s*as\s+[\w$]+)?|(?:[\w$]+\s*,\s*)?(?:\*\s*as\s+[\w$]+|\{[^}]*\})|[\w$]+)\s*from\s*(["'])([^"'\n]*)\4/y;
const SIDE_EFFECT = /import\s*(["'])([^"'\n]*)\1/y;
const IMPORT_NON_STMT = /import\s*(?:\.|\?:|:|\()/y;
const EXPORT_NON_STMT = /export\s*(?:\?:|:|\(|[,}])/y;
const DEFAULT_EXPORT = /export\s+(?:declare\s+)?default\b/y;
const LOCAL_LIST = /export\s+(type\s+)?\{([^}]*)\}(?!\s*from\b)/y;
const DECLARATION =
  /export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(const\s+enum|const|let|var|function\s*\*?|class|enum|interface|type)\s+([\w$]+)/y;
const INLINE_STMT = /[;{}][ \t]*(?:import|export)\b/;
const MULTI_DECL_NEXT = /^\s*(?:[\w$]+\s*[=:;,]|[{[])/;
const CONTINUATION = new Set([...",.?:|&+-*/=(<[".split("").map((ch) => ch.charCodeAt(0))]);
const OPENERS = new Set([40, 91, 123]);
const CLOSERS = new Set([41, 93, 125]);
const QUOTES = new Set([34, 39, 96]);
const MASK_TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`/g;
const AMBIGUOUS_COMMENT_OR_CONTINUE = /\\(?:\r?\n|\/\*)|\[[^\n\]]*\/\*/;

function stickyMatch(pattern: RegExp, source: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(source);
}

function hasBacktickKeyword(source: string): boolean {
  let i = source.indexOf("`");
  while (i !== -1) {
    const end = source.indexOf("`", i + 1);
    if (end === -1) return true;
    const body = source.slice(i, end);
    if (body.includes("import") || body.includes("export")) return true;
    i = source.indexOf("`", end + 1);
  }
  return false;
}

function maskSource(source: string): string {
  const needsMask = source.includes("//") || source.includes("/*") || hasBacktickKeyword(source) || INLINE_STMT.test(source);
  if (!needsMask) return source;
  return source.replace(MASK_TOKEN, (match) => {
    const first = match.charCodeAt(0);
    if (first === 34 || first === 39) return `${match[0]}${" ".repeat(match.length - 2)}${match[0]}`;
    return match.includes("\n") ? match.replace(/[^\n]/g, " ") : " ".repeat(match.length);
  });
}

function buildLineStarts(source: string): number[] {
  const starts = [0];
  let idx = source.indexOf("\n");
  while (idx !== -1) {
    starts.push(idx + 1);
    idx = source.indexOf("\n", idx + 1);
  }
  return starts;
}

function lineOf(starts: readonly number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function parseNamedList(list: string, listOffset: number): NamedClauseItem[] | null {
  const out: NamedClauseItem[] = [];
  let cursor = 0;
  while (cursor <= list.length) {
    const comma = list.indexOf(",", cursor);
    const end = comma === -1 ? list.length : comma;
    const raw = list.slice(cursor, end);
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      const lead = raw.length - raw.trimStart().length;
      let itemOffset = listOffset + cursor + lead;
      let body = trimmed;
      let isTypeOnly = false;
      const typeMatch = /^type\s+(?!as\b(?!\s+as\b))/.exec(body);
      if (typeMatch) {
        isTypeOnly = true;
        body = body.slice(typeMatch[0].length);
        itemOffset += typeMatch[0].length;
      }
      const asMatch = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(body);
      if (!asMatch?.[1]) return null;
      const original = asMatch[1];
      const exported = asMatch[2] ?? original;
      const exportedOffset = asMatch[2] ? itemOffset + body.length - exported.length : itemOffset;
      out.push({ original, exported, exportedOffset, isTypeOnly });
    }
    if (comma === -1) break;
    cursor = comma + 1;
  }
  return out;
}

function skipString(source: string, from: number, quote: number): number {
  for (let i = from + 1; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code === 92) i++;
    else if (code === quote) return i;
  }
  return source.length;
}

function nextNonSpace(source: string, from: number): number {
  let i = from;
  while (i < source.length) {
    const code = source.charCodeAt(i);
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13) break;
    i++;
  }
  return i;
}

function multiDeclarator(source: string, from: number): boolean {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (QUOTES.has(code)) i = skipString(source, i, code);
    else if (OPENERS.has(code)) depth++;
    else if (CLOSERS.has(code)) {
      depth--;
      if (depth < 0) return false;
    } else if (depth !== 0) continue;
    else if (code === 59) return false;
    else if (code === 10 && !CONTINUATION.has(source.charCodeAt(nextNonSpace(source, i + 1)))) return false;
    else if (code === 44 && MULTI_DECL_NEXT.test(source.slice(i + 1, i + 80))) return true;
  }
  return false;
}

function parseImportClause(clause: string, spec: string, refs: ScannedSpecRef[]): boolean {
  const text = clause.trim();
  if (/^\*\s+as\s+[\w$]+$/.test(text) || /^[\w$]+\s*,\s*\*\s+as\s+[\w$]+$/.test(text)) {
    refs.push({ spec, names: [], wildcard: true });
    return true;
  }
  if (/^[\w$]+$/.test(text)) return true;
  const braceStart = text.indexOf("{");
  const braceEnd = text.lastIndexOf("}");
  if (braceStart === -1 || braceEnd !== text.length - 1) return false;
  const head = text.slice(0, braceStart).trim();
  if (head.length > 0 && !/^[\w$]+\s*,$/.test(head)) return false;
  const items = parseNamedList(text.slice(braceStart + 1, braceEnd), 0);
  if (!items) return false;
  refs.push({ spec, names: items.map((item) => item.original), wildcard: false });
  return true;
}

function parseExportFromClause(clause: string, spec: string, refs: ScannedSpecRef[], starExports: string[]): boolean {
  const text = clause.trim();
  if (text === "*") {
    starExports.push(spec);
    return true;
  }
  if (/^\*\s+as\s+[\w$]+$/.test(text)) {
    refs.push({ spec, names: [], wildcard: true });
    return true;
  }
  if (!text.startsWith("{") || !text.endsWith("}")) return false;
  const items = parseNamedList(text.slice(1, -1), 0);
  if (!items) return false;
  refs.push({ spec, names: items.map((item) => item.original), wildcard: false });
  return true;
}

export function scanModule(file: string, source: string, collectExports: boolean): ModuleScanResult {
  if (source.includes("import(")) {
    return { refs: [], starExports: [], exports: [], hasDynamicImport: true, uncertain: false };
  }
  if (AMBIGUOUS_COMMENT_OR_CONTINUE.test(source)) {
    return { refs: [], starExports: [], exports: [], hasDynamicImport: false, uncertain: true };
  }
  const text = maskSource(source);
  const refs: ScannedSpecRef[] = [];
  const starExports: string[] = [];
  const exportsByName = new Map<string, ScannedExport>();
  let starts: number[] | null = null;
  let uncertain = false;
  let hasDynamicImport = false;

  const lineAt = (offset: number): number => {
    if (starts === null) starts = buildLineStarts(source);
    return lineOf(starts, offset);
  };

  const recordExport = (name: string, localName: string, offset: number, kind: "value" | "type"): void => {
    if (collectExports && !exportsByName.has(name)) {
      exportsByName.set(name, { file, name, localName, line: lineAt(offset), kind });
    }
  };

  for (const start of text.matchAll(STATEMENT_START)) {
    const keyword = start[1] ?? "";
    const at = start.index + start[0].length - keyword.length;
    const from = stickyMatch(FROM_CLAUSE, text, at);
    if (from) {
      const clause = from[3] ?? "";
      const specLen = (from[5] ?? "").length;
      const specEnd = at + from[0].length - 1;
      const spec = source.slice(specEnd - specLen, specEnd);
      if (spec.includes("\\")) {
        uncertain = true;
        continue;
      }
      const ok = keyword === "import" ? parseImportClause(clause, spec, refs) : parseExportFromClause(clause, spec, refs, starExports);
      if (!ok) uncertain = true;
      continue;
    }
    if (keyword === "import") {
      if (stickyMatch(SIDE_EFFECT, text, at)) continue;
      const nonStmt = stickyMatch(IMPORT_NON_STMT, text, at);
      if (nonStmt) {
        if (nonStmt[0].endsWith("(")) hasDynamicImport = true;
        continue;
      }
      uncertain = true;
      continue;
    }
    if (stickyMatch(EXPORT_NON_STMT, text, at) || stickyMatch(DEFAULT_EXPORT, text, at)) continue;
    const localList = stickyMatch(LOCAL_LIST, text, at);
    if (localList) {
      const stmtTypeOnly = localList[1] !== undefined;
      const body = localList[2] ?? "";
      const bodyOffset = at + localList[0].indexOf("{") + 1;
      const items = parseNamedList(body, bodyOffset);
      if (!items) {
        uncertain = true;
        continue;
      }
      for (const item of items) {
        recordExport(item.exported, item.original, item.exportedOffset, stmtTypeOnly || item.isTypeOnly ? "type" : "value");
      }
      continue;
    }
    const decl = stickyMatch(DECLARATION, text, at);
    if (decl?.[1] && decl[2]) {
      const kw = decl[1];
      const name = decl[2];
      const nameOffset = at + decl[0].length - name.length;
      if ((kw === "const" || kw === "let" || kw === "var") && multiDeclarator(text, at + decl[0].length)) {
        uncertain = true;
        continue;
      }
      recordExport(name, name, nameOffset, kw === "interface" || kw === "type" ? "type" : "value");
      continue;
    }
    uncertain = true;
  }

  return { refs, starExports, exports: [...exportsByName.values()], hasDynamicImport, uncertain };
}
