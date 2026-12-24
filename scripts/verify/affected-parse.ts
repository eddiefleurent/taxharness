export const WHOLE = "*";

export interface ImportBinding {
  local: string;
  imported: string;
}

export interface ImportUse {
  spec: string;
  bindings: ImportBinding[];
}

export interface ReExport {
  spec: string;
  exported: string;
  imported: string;
}

export interface ModuleFacts {
  imports: ImportUse[];
  reExports: ReExport[];
  stars: string[];
  sideEffects: string[];
  locals: Set<string>;
  uncertain: boolean;
  linkage: Array<[number, number]>;
}

export interface TokenHit {
  kind: "path" | "bare" | "load" | "walk";
  value: string;
  at: number;
}

export interface TokenFacts {
  pathTokens: string[];
  bareTokens: string[];
  computedLoads: boolean;
  walks: boolean;
}

const STATEMENT_START = /(?:^|[;{}\n])[ \t]*(import|export)\b/g;
const FROM_CLAUSE =
  /(import|export)(\s+type(?=[\s{*]))?\s*(\*(?:\s*as\s+[\w$]+)?|(?:[\w$]+\s*,\s*)?(?:\*\s*as\s+[\w$]+|\{[^}]*\})|[\w$]+)\s*from\s*(["'])([^"'\n]+)\4/y;
const SIDE_EFFECT = /import\s*(["'])([^"'\n]+)\1/y;
const DECLARATION =
  /export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(const\s+enum|const|let|var|using|function\s*\*?|class|enum|interface|type|namespace|module|import)\s+([\w$]+)/y;
const DEFAULT_EXPORT = /export\s+default\b/y;
const LOCAL_LIST = /export\s+(?:type\s+)?\{([^}]*)\}(?!\s*from\b)/y;
const UNCERTAIN_EXPORT = /export\s*(?:=|as\s+namespace\b|(?:declare\s+)?(?:const|let|var)\s*[{[])/y;
const BINDING_DECLARATION = /export\s+(?:declare\s+)?(?:const|let|var|using)\s+[\w$]+/y;
const COMPUTED_LOAD = /\b(?:import|require|importActual|importOriginal)\s*\(\s*(?![\s"'`)])|\b(?:import|require)\s*\(\s*`[^`]*\$\{/g;
const SIMPLE_STRING_G = /(?:"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\$\n]*)`)/g;
const STRING_LITERAL_Y = /(?:"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\$\n]*)`)/y;
const ARRAY_JOIN_Y =
  /\[\s*((?:(?:"[^"\\\n]*"|'[^'\\\n]*'|`[^`\\$\n]*`)\s*(?:,\s*(?:"[^"\\\n]*"|'[^'\\\n]*'|`[^`\\$\n]*`)\s*)*,?\s*))\s*\]\s*\.join\(\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)'|`([^`\\$\n]*)`)?\s*\)/y;
const IDENT_ARG_Y = /([\w$]+)\s*(?:\)|,)/y;
const CALL_END_Y = /\s*(?:\)|,)/y;
const EXPR_END_Y = /[ \t]*(?:;|\r?\n(?![ \t]*[+.?])|$)/y;
const CONST_DECL = /\bconst\s+([\w$]+)(?:\s*:\s*string)?\s*=\s*/g;
const DIRECTORY_WALK_MARKERS = ["readdir", "opendir", "glob(", "Glob(", "globSync(", "scandir", "fdir", "ls-files"];
const LOAD_MARKERS = ["import", "require"];
const QUOTED_NAME = /(["'`])([\w.@-]{1,64}|\.\.(?:\/\.\.)*\/?)\1/g;
const RELATIVE_PATH = /^(?:\.\.?\/)+[\w@-]/;

function stickyMatch(pattern: RegExp, source: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at;
  return pattern.exec(source);
}

function splitClauseNames(list: string): Array<{ imported: string; local: string }> {
  const out: Array<{ imported: string; local: string }> = [];
  for (const raw of list.split(",")) {
    const item = raw.trim().replace(/^type\s+/, "");
    if (item.length === 0) continue;
    const [imported, alias] = item.split(/\s+as\s+/);
    if (imported === undefined) continue;
    out.push({ imported, local: alias ?? imported });
  }
  return out;
}

function importBindings(clause: string): ImportBinding[] {
  const text = clause.trim();
  const namespace = /\*\s+as\s+([\w$]+)/.exec(text);
  if (text.length === 0 || (text.includes("*") && !namespace)) return [{ local: "", imported: WHOLE }];
  const bindings: ImportBinding[] = namespace?.[1] ? [{ local: namespace[1], imported: WHOLE }] : [];
  const braceStart = text.indexOf("{");
  const head = (braceStart === -1 ? text : text.slice(0, braceStart))
    .replace(/\*\s+as\s+[\w$]+/, "")
    .replace(/,\s*$/, "")
    .trim();
  if (/^[\w$]+$/.test(head)) bindings.push({ local: head, imported: "default" });
  else if (head.length > 0) return [{ local: "", imported: WHOLE }];
  if (braceStart !== -1) {
    const braceEnd = text.indexOf("}", braceStart);
    if (braceEnd === -1) return [{ local: "", imported: WHOLE }];
    for (const entry of splitClauseNames(text.slice(braceStart + 1, braceEnd))) bindings.push(entry);
  }
  return bindings.length === 0 ? [{ local: "", imported: WHOLE }] : bindings;
}

function addExportFrom(facts: ModuleFacts, clause: string, spec: string): boolean {
  const text = clause.trim();
  if (text === "*") {
    facts.stars.push(spec);
    return true;
  }
  const namespace = /^\*\s+as\s+([\w$]+)$/.exec(text);
  if (namespace?.[1]) {
    facts.reExports.push({ spec, exported: namespace[1], imported: WHOLE });
    return true;
  }
  if (!text.startsWith("{") || !text.endsWith("}")) return false;
  for (const entry of splitClauseNames(text.slice(1, -1))) facts.reExports.push({ spec, exported: entry.local, imported: entry.imported });
  return true;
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

const CONTINUATION = new Set([...",.?:|&+-*/="].map((ch) => ch.charCodeAt(0)));
const OPENERS = new Set([40, 91, 123]);
const CLOSERS = new Set([41, 93, 125]);
const QUOTES = new Set([34, 39, 96]);

export function multiDeclarator(source: string, from: number): boolean {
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
    else if (code === 44 && /^\s*[\w$]+\s*[=:;]/.test(source.slice(i + 1, i + 80))) return true;
  }
  return false;
}

export function parseModule(source: string): ModuleFacts {
  const facts: ModuleFacts = { imports: [], reExports: [], stars: [], sideEffects: [], locals: new Set(), uncertain: false, linkage: [] };
  for (const start of source.matchAll(STATEMENT_START)) {
    const keyword = start[1] ?? "";
    const at = start.index + start[0].length - keyword.length;
    const from = stickyMatch(FROM_CLAUSE, source, at);
    if (from) {
      const [whole, , , clause = "", , spec = ""] = from;
      if (keyword === "import") facts.imports.push({ spec, bindings: importBindings(clause) });
      else if (!addExportFrom(facts, clause, spec)) facts.uncertain = true;
      facts.linkage.push([at, at + whole.length]);
      continue;
    }
    if (keyword === "import") {
      const sideEffect = stickyMatch(SIDE_EFFECT, source, at);
      if (sideEffect?.[2]) {
        facts.sideEffects.push(sideEffect[2]);
        facts.linkage.push([at, at + sideEffect[0].length]);
      }
      continue;
    }
    if (stickyMatch(UNCERTAIN_EXPORT, source, at)) facts.uncertain = true;
    const binding = stickyMatch(BINDING_DECLARATION, source, at);
    if (binding && multiDeclarator(source, at + binding[0].length)) facts.uncertain = true;
    const declared = stickyMatch(DECLARATION, source, at);
    if (declared?.[2]) facts.locals.add(declared[2]);
    const isDefault = stickyMatch(DEFAULT_EXPORT, source, at) !== null;
    if (isDefault) facts.locals.add("default");
    const list = declared || isDefault ? null : stickyMatch(LOCAL_LIST, source, at);
    if (list) for (const entry of splitClauseNames(list[1] ?? "")) facts.locals.add(entry.local);
    if (!declared && !isDefault && !list) facts.uncertain = true;
  }
  return facts;
}

function isPathCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 46 ||
    code === 64 ||
    code === 45 ||
    code === 47
  );
}

function pathRuns(text: string): Array<[string, number]> {
  const runs: Array<[string, number]> = [];
  let slash = text.indexOf("/");
  while (slash !== -1) {
    let start = slash;
    while (start > 0 && isPathCode(text.charCodeAt(start - 1))) start--;
    let end = slash + 1;
    while (end < text.length && isPathCode(text.charCodeAt(end))) end++;
    runs.push([text.slice(start, end), start]);
    slash = text.indexOf("/", end);
  }
  return runs;
}

function markerPositions(text: string, marker: string, kind: TokenHit["kind"], hits: TokenHit[]): void {
  let at = text.indexOf(marker);
  while (at !== -1) {
    hits.push({ kind, value: marker, at });
    at = text.indexOf(marker, at + marker.length);
  }
}

function matchConstStringAt(text: string, at: number): { value: string; end: number } | null {
  const literal = stickyMatch(STRING_LITERAL_Y, text, at);
  if (literal) return { value: literal[1] ?? literal[2] ?? literal[3] ?? "", end: at + literal[0].length };
  const joined = stickyMatch(ARRAY_JOIN_Y, text, at);
  if (!joined) return null;
  const parts: string[] = [];
  for (const item of (joined[1] ?? "").matchAll(SIMPLE_STRING_G)) parts.push(item[1] ?? item[2] ?? item[3] ?? "");
  const sep = joined[2] ?? joined[3] ?? joined[4] ?? ",";
  return { value: parts.join(sep), end: at + joined[0].length };
}

function isSafeConstIdent(text: string, name: string, declNameAt: number): boolean {
  const esc = name.replace(/\\/g, "\\\\").replace(/\$/g, "\\$");
  const decls = [...text.matchAll(new RegExp(`\\b(?:const|let|var|function|class)\\s+${esc}\\b`, "g"))];
  if (decls.length !== 1) return false;
  if (new RegExp(`\\b(?:const|let|var)\\s*(?:\\{[^}]{0,300}|\\[[^\\]]{0,300})\\b${esc}\\b`).test(text)) return false;
  for (const write of text.matchAll(new RegExp(`(?<![.\\w$])${esc}\\s*(?:[+\\-*/%&|^]?=(?!=)|\\+\\+|--)`, "g"))) {
    if (write.index !== declNameAt) return false;
  }
  const param = new RegExp(
    `[(,]\\s*(?:\\.\\.\\.)?${esc}\\s*[?:=]|\\bcatch\\s*\\(\\s*${esc}\\b|(?:\\b(?:async\\s+)?|\\(\\s*)${esc}\\s*=>|\\([^)]{0,300}\\b${esc}\\b[^)]{0,300}\\)\\s*(?::[^\\n{=;]+)?(?:=>|\\{)`,
  );
  return !param.test(text);
}

function collectConstStrings(text: string): Map<string, { value: string; at: number }> {
  const bindings = new Map<string, { value: string; at: number }>();
  for (const match of text.matchAll(CONST_DECL)) {
    const name = match[1];
    if (!name) continue;
    const evaled = matchConstStringAt(text, match.index + match[0].length);
    if (!evaled || !stickyMatch(EXPR_END_Y, text, evaled.end)) continue;
    const declNameAt = text.indexOf(name, match.index);
    if (!isSafeConstIdent(text, name, declNameAt)) continue;
    bindings.set(name, { value: evaled.value, at: match.index });
  }
  return bindings;
}

function resolveFoldedLoad(
  text: string,
  argStart: number,
  loadAt: number,
  constStrings: ReadonlyMap<string, { value: string; at: number }> | null,
): string | null {
  const ident = stickyMatch(IDENT_ARG_Y, text, argStart);
  if (ident?.[1]) {
    const binding = constStrings?.get(ident[1]);
    return binding && binding.at < loadAt ? binding.value : null;
  }
  const inline = matchConstStringAt(text, argStart);
  if (inline && stickyMatch(CALL_END_Y, text, inline.end)) return inline.value;
  return null;
}

export function scanTokenHits(text: string, topNames: ReadonlySet<string>, withWalks: boolean): TokenHit[] {
  const hits: TokenHit[] = [];
  if (withWalks) for (const marker of DIRECTORY_WALK_MARKERS) markerPositions(text, marker, "walk", hits);
  if (LOAD_MARKERS.some((marker) => text.includes(marker))) {
    const matches = [...text.matchAll(COMPUTED_LOAD)];
    const constStrings = matches.length > 0 ? collectConstStrings(text) : null;
    for (const match of matches) {
      const folded = resolveFoldedLoad(text, match.index + match[0].length, match.index, constStrings);
      if (folded !== null && folded.length > 0) {
        if (folded.startsWith(".") || folded.startsWith("/")) {
          hits.push({ kind: "path", value: folded, at: match.index });
          continue;
        }
        if (!folded.startsWith("file:")) continue;
      }
      hits.push({ kind: "load", value: match[0], at: match.index });
    }
  }
  for (const [run, at] of pathRuns(text)) {
    if (RELATIVE_PATH.test(run)) {
      hits.push({ kind: "path", value: run, at });
      continue;
    }
    const segments = run.split("/");
    let offset = 0;
    for (let i = 0; i < segments.length - 1; i++) {
      const segment = segments[i] ?? "";
      if (topNames.has(segment)) hits.push({ kind: "path", value: `/${run.slice(offset)}`, at });
      offset += segment.length + 1;
    }
  }
  for (const match of text.matchAll(QUOTED_NAME)) {
    const name = match[2] ?? "";
    if (name.startsWith("..")) hits.push({ kind: "path", value: name, at: match.index });
    else if (topNames.has(name)) hits.push({ kind: "bare", value: name, at: match.index });
  }
  return hits;
}

export function summarizeHits(hits: readonly TokenHit[]): TokenFacts {
  return {
    pathTokens: hits.filter((hit) => hit.kind === "path").map((hit) => hit.value),
    bareTokens: hits.filter((hit) => hit.kind === "bare").map((hit) => hit.value),
    computedLoads: hits.some((hit) => hit.kind === "load"),
    walks: hits.some((hit) => hit.kind === "walk"),
  };
}

export function moduleTokenHits(source: string, facts: ModuleFacts, topNames: ReadonlySet<string>, withWalks: boolean): TokenHit[] {
  let text = "";
  let cursor = 0;
  for (const [start, end] of facts.linkage) {
    if (start < cursor) continue;
    text += `${source.slice(cursor, start)}${" ".repeat(end - start)}`;
    cursor = end;
  }
  return scanTokenHits(text + source.slice(cursor), topNames, withWalks);
}
