import { multiDeclarator } from "./affected-parse.js";

export interface ModuleSlices {
  owners: Map<string, number[]>;
  always: number[];
  aliases: Map<string, string>;
  idents: Map<number, string[]>;
  chunks: string[];
  ranges: Array<[number, number]>;
  imported: ReadonlySet<string>;
}

export interface Slice {
  idents: Set<string>;
  chunks: number[];
}

const DECLARED =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const\s+enum|const|let|var|function\s*\*?|class|enum|interface|type|namespace)\s+([\w$]+)/;
const DEFAULT_EXPR = /^export\s+default\b/;
const LOCAL_LIST = /^export\s+(?:type\s+)?\{([^}]*)\}\s*;?\s*$/;
const MODULE_LINKAGE =
  /^(?:import|export)(?:\s+type(?=[\s{*]))?\s*(?:\*(?:\s*as\s+[\w$]+)?|(?:[\w$]+\s*,\s*)?(?:\*\s*as\s+[\w$]+|\{[^}]*\})|[\w$]+)\s*from\s*["'][^"'\n]+["']\s*;?$|^import\s*["'][^"'\n]+["']\s*;?$/;
const PURE_INITIALIZER =
  /^\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|(?:<[^>]*>\s*)?\((?:[^()]|\([^()]*\))*\)\s*(?::\s*[^=]+?)?\s*=>|[\w$]+\s*=>|["'\d\w$.-][^(`]*;?\s*$)/;
const BINDING = /^(?:export\s+)?(?:declare\s+)?(?:const|let|var|using)\s+[\w$]+/;
const REGEX_PRECEDERS = new Set([..."(,=:[!&|?{};+-*%>~^"].map((ch) => ch.charCodeAt(0)));
const C = {
  tab: 9,
  newline: 10,
  carriage: 13,
  space: 32,
  doubleQuote: 34,
  dollar: 36,
  singleQuote: 39,
  openParen: 40,
  closeParen: 41,
  star: 42,
  slash: 47,
  semicolon: 59,
  openBracket: 91,
  backslash: 92,
  closeBracket: 93,
  backtick: 96,
  openBrace: 123,
  closeBrace: 125,
} as const;

function isSpace(code: number): boolean {
  return code === C.space || code === C.newline || code === C.tab || code === C.carriage;
}

function isWordCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === C.dollar ||
    code > 127
  );
}

function skipRegex(source: string, start: number): number {
  let inClass = false;
  for (let i = start + 1; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code === C.backslash) i++;
    else if (code === C.newline) return -1;
    else if (code === C.openBracket) inClass = true;
    else if (code === C.closeBracket) inClass = false;
    else if (code === C.slash && !inClass) return i;
  }
  return -1;
}

function skipQuoted(source: string, start: number, quote: number): number {
  for (let i = start + 1; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (code === C.backslash) i++;
    else if (code === quote) return i;
    else if (code === C.newline) return -1;
  }
  return -1;
}

function startsStatement(source: string, index: number): boolean {
  const code = source.charCodeAt(index);
  return !Number.isNaN(code) && !isSpace(code) && code !== C.closeBrace && code !== C.closeParen && code !== C.closeBracket;
}

export function splitStatements(source: string): { chunks: string[]; ranges: Array<[number, number]> } | null {
  const chunks: string[] = [];
  const ranges: Array<[number, number]> = [];
  const templates: number[] = [];
  let depth = 0;
  let start = 0;
  let previous = 0;
  const cut = (end: number): void => {
    const text = source.slice(start, end).trim();
    if (text.length > 0 && text !== ";") {
      chunks.push(text);
      ranges.push([start, end]);
    }
    start = end;
  };
  for (let i = 0; i < source.length; i++) {
    const code = source.charCodeAt(i);
    if (templates.length > 0 && templates[templates.length - 1] === depth) {
      if (code === C.backslash) i++;
      else if (code === C.backtick) {
        templates.pop();
        previous = C.dollar;
      } else if (code === C.dollar && source.charCodeAt(i + 1) === C.openBrace) {
        depth++;
        i++;
      }
      continue;
    }
    if (code === C.singleQuote || code === C.doubleQuote) {
      const end = skipQuoted(source, i, code);
      if (end >= 0) {
        i = end;
        previous = C.dollar;
        continue;
      }
    }
    if (code === C.backtick) {
      templates.push(depth);
      continue;
    }
    if (code === C.slash) {
      const next = source.charCodeAt(i + 1);
      if (next === C.slash || next === C.star) {
        const close = next === C.slash ? source.indexOf("\n", i) : source.indexOf("*/", i + 2);
        if (close < 0) return null;
        i = next === C.slash ? close - 1 : close + 1;
        continue;
      }
      const end = previous === 0 || REGEX_PRECEDERS.has(previous) ? skipRegex(source, i) : -1;
      if (end >= 0) {
        i = end;
        previous = C.dollar;
        continue;
      }
    }
    if (code === C.openBrace || code === C.openParen || code === C.openBracket) depth++;
    else if (code === C.closeBrace || code === C.closeParen || code === C.closeBracket) {
      depth--;
      if (depth < 0) return null;
    }
    if (depth === 0 && code === C.semicolon) cut(i + 1);
    else if (depth === 0 && code === C.newline && startsStatement(source, i + 1)) cut(i + 1);
    if (!isSpace(code)) previous = isWordCode(code) ? C.dollar : code;
  }
  if (depth !== 0 || templates.length > 0) return null;
  cut(source.length);
  return { chunks, ranges };
}

function identifiers(text: string, slices: ModuleSlices): string[] {
  const found = new Set<string>();
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (!isWordCode(code)) {
      i++;
      continue;
    }
    const start = i;
    while (i < text.length && isWordCode(text.charCodeAt(i))) i++;
    if (code >= 48 && code <= 57) continue;
    const ident = text.slice(start, i);
    if (slices.owners.has(ident) || slices.imported.has(ident)) found.add(ident);
  }
  return [...found];
}

function executesOnLoad(chunk: string, bindingLength: number): boolean {
  if (bindingLength > 0) {
    const initializer = chunk.slice(bindingLength);
    return (
      /(?:[^=!]=(?!=|>)|\+\+|--|\b(?:new|delete|await)\b)/.test(initializer.replace(/^[^=]*=/, "")) ||
      (!PURE_INITIALIZER.test(initializer) && /[(`]/.test(initializer))
    );
  }
  if (/^(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?class\b/.test(chunk)) {
    const header = chunk.slice(0, Math.max(chunk.indexOf("{"), 0));
    return header.includes("(") || /\bstatic\b|@|\[/.test(chunk);
  }
  if (/^(?:export\s+)?(?:declare\s+)?(?:async\s+)?function\b|^(?:export\s+)?(?:declare\s+)?(?:interface|type)\b/.test(chunk)) return false;
  if (DEFAULT_EXPR.test(chunk)) return !/^export\s+default\s+(?:async\s+)?(?:function\b|[\w$]+\s*;?$)/.test(chunk);
  return /[(`@]|\bnew\b/.test(chunk) || /^(?:export\s+)?(?:declare\s+)?namespace\b/.test(chunk);
}

export function analyzeSlices(source: string, imported: ReadonlySet<string>): ModuleSlices | null {
  const split = splitStatements(source);
  if (split === null) return null;
  const { chunks, ranges } = split;
  const slices: ModuleSlices = { owners: new Map(), always: [], aliases: new Map(), idents: new Map(), chunks, ranges, imported };
  chunks.forEach((chunk, index) => {
    if (MODULE_LINKAGE.test(chunk)) return;
    const list = LOCAL_LIST.exec(chunk);
    if (list) {
      for (const raw of (list[1] ?? "").split(",")) {
        const [local, exported] = raw
          .trim()
          .replace(/^type\s+/, "")
          .split(/\s+as\s+/);
        if (local) slices.aliases.set(exported ?? local, local);
      }
      return;
    }
    const declared = DECLARED.exec(chunk);
    const binding = BINDING.exec(chunk);
    const multi = binding !== null && multiDeclarator(chunk, binding[0].length);
    const names = [declared?.[1], DEFAULT_EXPR.test(chunk) ? "default" : undefined].filter((name) => name !== undefined);
    if (names.length === 0 || multi) {
      slices.always.push(index);
      return;
    }
    if (executesOnLoad(chunk, binding?.[0].length ?? 0)) slices.always.push(index);
    for (const name of names) slices.owners.set(name, [...(slices.owners.get(name) ?? []), index]);
  });
  return slices;
}

export function primeSlices(slices: ModuleSlices): ModuleSlices {
  slices.chunks.forEach((chunk, index) => {
    if (!slices.idents.has(index)) slices.idents.set(index, identifiers(chunk, slices));
  });
  return { ...slices, chunks: [] };
}

function closeOver(slices: ModuleSlices, seeds: readonly number[], reached: Set<string>, visited: Set<number>): void {
  const queue = [...seeds];
  while (queue.length > 0) {
    const index = queue.pop();
    if (index === undefined || visited.has(index)) continue;
    visited.add(index);
    let idents = slices.idents.get(index);
    if (idents === undefined) {
      idents = identifiers(slices.chunks[index] ?? "", slices);
      slices.idents.set(index, idents);
    }
    for (const ident of idents) {
      if (reached.has(ident)) continue;
      reached.add(ident);
      for (const owner of slices.owners.get(ident) ?? []) queue.push(owner);
    }
  }
}

const baseSlices = new WeakMap<ModuleSlices, Slice>();

export function baseSlice(slices: ModuleSlices): Slice {
  let base = baseSlices.get(slices);
  if (base === undefined) {
    const reached = new Set<string>();
    const visited = new Set<number>();
    closeOver(slices, slices.always, reached, visited);
    base = { idents: reached, chunks: [...visited] };
    baseSlices.set(slices, base);
  }
  return base;
}

export function sliceOf(slices: ModuleSlices, exported: string): Slice | null {
  const start = slices.aliases.get(exported) ?? exported;
  if (!slices.owners.has(start) && !slices.aliases.has(exported)) return null;
  const base = baseSlice(slices);
  const reached = new Set<string>(base.idents);
  const visited = new Set<number>(base.chunks);
  reached.add(start);
  closeOver(slices, slices.owners.get(start) ?? [], reached, visited);
  return { idents: reached, chunks: [...visited] };
}
