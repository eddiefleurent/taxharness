import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { createScanner, LanguageVariant, type Scanner, SyntaxKind, tokenIsIdentifierOrKeyword } from "typescript/ast";
import { parseRatchet } from "./ratchet.js";

export interface CommentToken {
  start: number;
  end: number;
  line: number;
  endLine: number;
  text: string;
  directive: boolean;
}

export interface FileCommentStats {
  comments: number;
  directives: number;
  blocks: number;
  commentLines: number;
  commentOnlyLines: number;
}

export interface Ratchet {
  files: Record<string, number>;
}

export interface RatchetViolation {
  file: string;
  count: number;
  ceiling: number;
}

export const SCAN_ROOTS = ["src", "scripts", "tests"] as const;
export const RATCHET_PATH = "config/.comment-ratchet.json";
const SKIP_DIRS = new Set(["node_modules", "dist", "private"]);
const DIRECTIVE = /^(\/\/\/\s*<reference\s|\/\/\s*@ts-expect-error\b)/;

const TRIVIA = new Set<SyntaxKind>([SyntaxKind.WhitespaceTrivia, SyntaxKind.NewLineTrivia, SyntaxKind.ConflictMarkerTrivia]);

const EXPRESSION_END = new Set<SyntaxKind>([
  SyntaxKind.Identifier,
  SyntaxKind.PrivateIdentifier,
  SyntaxKind.NumericLiteral,
  SyntaxKind.BigIntLiteral,
  SyntaxKind.StringLiteral,
  SyntaxKind.RegularExpressionLiteral,
  SyntaxKind.NoSubstitutionTemplateLiteral,
  SyntaxKind.TemplateTail,
  SyntaxKind.CloseParenToken,
  SyntaxKind.CloseBracketToken,
  SyntaxKind.PlusPlusToken,
  SyntaxKind.MinusMinusToken,
  SyntaxKind.ThisKeyword,
  SyntaxKind.SuperKeyword,
  SyntaxKind.TrueKeyword,
  SyntaxKind.FalseKeyword,
  SyntaxKind.NullKeyword,
]);

const STATEMENT_HEADS = new Set<SyntaxKind>([SyntaxKind.IfKeyword, SyntaxKind.WhileKeyword, SyntaxKind.ForKeyword, SyntaxKind.WithKeyword]);

type Frame = { kind: "brace" | "template" | "jsxExpr" | "jsxChildren" } | { kind: "jsxTag"; closing: boolean };

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

function lineOf(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function nextSignificant(scanner: Scanner): SyntaxKind {
  for (;;) {
    const kind = scanner.scan();
    if (!TRIVIA.has(kind) && kind !== SyntaxKind.SingleLineCommentTrivia && kind !== SyntaxKind.MultiLineCommentTrivia) return kind;
  }
}

function opensGenericArrow(scanner: Scanner): boolean {
  return scanner.lookAhead(() => {
    let first = nextSignificant(scanner);
    if (first === SyntaxKind.ConstKeyword) first = nextSignificant(scanner);
    if (!tokenIsIdentifierOrKeyword(first)) return false;
    const second = nextSignificant(scanner);
    if (second === SyntaxKind.ExtendsKeyword) {
      const third = nextSignificant(scanner);
      return third !== SyntaxKind.EqualsToken && third !== SyntaxKind.GreaterThanToken && third !== SyntaxKind.SlashToken;
    }
    return second === SyntaxKind.CommaToken || second === SyntaxKind.EqualsToken;
  });
}

export function scanComments(text: string, jsx = false): CommentToken[] {
  const scanner = createScanner(false, jsx ? LanguageVariant.JSX : LanguageVariant.Standard, text);
  const starts = lineStarts(text);
  const comments: CommentToken[] = [];
  const frames: Frame[] = [];
  const parens: boolean[] = [];
  let prev: SyntaxKind = SyntaxKind.Unknown;

  for (;;) {
    const top = frames[frames.length - 1];

    if (top?.kind === "jsxChildren") {
      const kind = scanner.scanJsxToken();
      if (kind === SyntaxKind.EndOfFile) break;
      if (kind === SyntaxKind.OpenBraceToken) frames.push({ kind: "jsxExpr" });
      else if (kind === SyntaxKind.LessThanToken) frames.push({ kind: "jsxTag", closing: false });
      else if (kind === SyntaxKind.LessThanSlashToken) frames[frames.length - 1] = { kind: "jsxTag", closing: true };
      prev = kind;
      continue;
    }

    let kind = scanner.scan();
    if (kind === SyntaxKind.EndOfFile) break;
    if (scanner.getTokenEnd() <= scanner.getTokenFullStart()) {
      throw new Error(`comment scanner made no progress at offset ${scanner.getTokenStart()}`);
    }
    if (kind === SyntaxKind.SingleLineCommentTrivia || kind === SyntaxKind.MultiLineCommentTrivia) {
      const start = scanner.getTokenStart();
      const end = scanner.getTokenEnd();
      const body = text.slice(start, end);
      comments.push({
        start,
        end,
        line: lineOf(starts, start),
        endLine: lineOf(starts, end - 1),
        text: body,
        directive: DIRECTIVE.test(body),
      });
      continue;
    }
    if (TRIVIA.has(kind)) continue;

    if (top?.kind === "jsxTag") {
      if (kind === SyntaxKind.EqualsToken) {
        if (scanner.scanJsxAttributeValue() === SyntaxKind.OpenBraceToken) frames.push({ kind: "jsxExpr" });
      } else if (kind === SyntaxKind.OpenBraceToken) {
        frames.push({ kind: "jsxExpr" });
      } else if (kind === SyntaxKind.SlashToken) {
        top.closing = true;
      } else if (kind === SyntaxKind.GreaterThanToken) {
        if (top.closing) frames.pop();
        else frames[frames.length - 1] = { kind: "jsxChildren" };
        prev = SyntaxKind.CloseParenToken;
      }
      continue;
    }

    if (kind === SyntaxKind.ExclamationToken) {
      prev = EXPRESSION_END.has(prev) ? SyntaxKind.CloseParenToken : kind;
      continue;
    }
    if (kind === SyntaxKind.SlashToken || kind === SyntaxKind.SlashEqualsToken) {
      if (!EXPRESSION_END.has(prev)) kind = scanner.reScanSlashToken();
    } else if (kind === SyntaxKind.LessThanToken && jsx && !EXPRESSION_END.has(prev) && !opensGenericArrow(scanner)) {
      frames.push({ kind: "jsxTag", closing: false });
      continue;
    } else if (kind === SyntaxKind.TemplateHead) {
      frames.push({ kind: "template" });
    } else if (kind === SyntaxKind.OpenParenToken) {
      parens.push(STATEMENT_HEADS.has(prev));
    } else if (kind === SyntaxKind.CloseParenToken && parens.pop()) {
      prev = SyntaxKind.SemicolonToken;
      continue;
    } else if (kind === SyntaxKind.AwaitKeyword && prev === SyntaxKind.ForKeyword) {
      continue;
    } else if (kind === SyntaxKind.OpenBraceToken) {
      frames.push({ kind: "brace" });
    } else if (kind === SyntaxKind.CloseBraceToken) {
      const frame = frames.pop();
      if (frame?.kind === "template") {
        kind = scanner.reScanTemplateToken(false);
        if (kind === SyntaxKind.TemplateMiddle) frames.push({ kind: "template" });
      }
    }
    const afterDot: boolean = prev === SyntaxKind.DotToken || prev === SyntaxKind.QuestionDotToken;
    prev = tokenIsIdentifierOrKeyword(kind) && (afterDot || !scanner.isReservedWord()) ? SyntaxKind.Identifier : kind;
  }
  return comments;
}

export function commentStats(text: string, comments: CommentToken[]): FileCommentStats {
  const counted = comments.filter((c) => !c.directive);
  const starts = lineStarts(text);
  const touched = new Set<number>();
  const mask = new Uint8Array(text.length);
  for (const c of counted) {
    for (let l = c.line; l <= c.endLine; l++) touched.add(l);
    mask.fill(1, c.start, c.end);
  }
  let commentOnlyLines = 0;
  for (const line of touched) {
    const from = starts[line - 1];
    if (from === undefined) continue;
    const to = line < starts.length ? (starts[line] ?? text.length) - 1 : text.length;
    let onlyComment = true;
    for (let i = from; i < to; i++) {
      const ch = text.charCodeAt(i);
      if (mask[i] === 0 && ch !== 32 && ch !== 9 && ch !== 13) {
        onlyComment = false;
        break;
      }
    }
    if (onlyComment) commentOnlyLines++;
  }
  let blocks = 0;
  let lastEnd = -2;
  for (const c of counted) {
    if (c.line > lastEnd + 1) blocks++;
    lastEnd = c.endLine;
  }
  return { comments: counted.length, directives: comments.length - counted.length, blocks, commentLines: touched.size, commentOnlyLines };
}

export function listSourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        out.push(relative(root, join(dir, entry.name)).split(sep).join("/"));
      }
    }
  };
  for (const scanRoot of SCAN_ROOTS) walk(join(root, scanRoot));
  return out.sort();
}

export function scanFile(root: string, file: string): { comments: CommentToken[]; stats: FileCommentStats } {
  const text = readFileSync(join(root, file), "utf8");
  const comments = scanComments(text, file.endsWith(".tsx"));
  return { comments, stats: commentStats(text, comments) };
}

export function checkRatchet(counts: Record<string, number>, ratchet: Ratchet): RatchetViolation[] {
  const violations: RatchetViolation[] = [];
  for (const [file, count] of Object.entries(counts)) {
    const ceiling = ratchet.files[file] ?? 0;
    if (count > ceiling) violations.push({ file, count, ceiling });
  }
  return violations.sort((a, b) => a.file.localeCompare(b.file));
}

export function updateRatchet(counts: Record<string, number>, ratchet: Ratchet, allowIncrease = false): Ratchet {
  const files: Record<string, number> = {};
  const names = new Set([...Object.keys(ratchet.files), ...Object.keys(counts)]);
  for (const file of [...names].sort()) {
    const count = counts[file] ?? 0;
    const ceiling = ratchet.files[file] ?? 0;
    const next = allowIncrease ? count : Math.min(count, ceiling);
    if (next > 0) files[file] = next;
  }
  return { files };
}

function readRatchet(path: string): Ratchet {
  if (!existsSync(path)) return { files: {} };
  return parseRatchet(path);
}

function formatRatchet(ratchet: Ratchet): string {
  return `${JSON.stringify(ratchet, null, 2)}\n`;
}

function main(argv: string[]): number {
  const root = process.cwd();
  const flags = new Set(argv.filter((a) => a.startsWith("--")));
  const targets = argv.filter((a) => !a.startsWith("--"));
  const ratchetPath = join(root, RATCHET_PATH);
  const ratchet = readRatchet(ratchetPath);
  const files = listSourceFiles(root);

  const counts: Record<string, number> = {};
  const totals: FileCommentStats = { comments: 0, directives: 0, blocks: 0, commentLines: 0, commentOnlyLines: 0 };
  const perFile: Array<[string, FileCommentStats, CommentToken[]]> = [];
  for (const file of files) {
    const { comments, stats } = scanFile(root, file);
    counts[file] = stats.comments;
    const keys: (keyof FileCommentStats)[] = ["comments", "directives", "blocks", "commentLines", "commentOnlyLines"];
    for (const key of keys) totals[key] += stats[key];
    perFile.push([file, stats, comments]);
  }

  if (flags.has("--report") || flags.has("--stats")) {
    if (flags.has("--report")) {
      for (const [file, stats, comments] of perFile) {
        if (stats.comments === 0) continue;
        if (targets.length > 0 && !targets.some((t) => file === t || file.startsWith(`${t.replace(/\/$/, "")}/`))) continue;
        console.log(
          `${file}: ${stats.comments} comments, ${stats.blocks} blocks, ${stats.commentLines} lines (ceiling ${ratchet.files[file] ?? 0})`,
        );
        if (targets.length > 0) {
          for (const c of comments) if (!c.directive) console.log(`  ${c.line}: ${c.text.split("\n").join("\n      ")}`);
        }
      }
    }
    console.log(
      `total: ${files.length} files, ${totals.comments} comments, ${totals.blocks} blocks, ${totals.commentLines} comment lines, ${totals.commentOnlyLines} comment-only lines, ${totals.directives} directives`,
    );
    return 0;
  }

  if (flags.has("--update-ratchet")) {
    const next = updateRatchet(counts, ratchet, flags.has("--allow-increase"));
    writeFileSync(ratchetPath, formatRatchet(next));
    const ceiling = Object.values(next.files).reduce((a, b) => a + b, 0);
    console.log(`lint:comments ratchet updated: ${Object.keys(next.files).length} files, ${ceiling} comments allowed`);
  }

  const active = flags.has("--update-ratchet") ? readRatchet(ratchetPath) : ratchet;
  const violations = checkRatchet(counts, active);
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(`lint:comments ${v.file}: ${v.count} comments exceeds ratchet ceiling ${v.ceiling}`);
    }
    console.error("Delete the new comments. Knowledge lives in clear names, types, and tests.");
    return 1;
  }
  const allowed = Object.values(active.files).reduce((a, b) => a + b, 0);
  console.log(`lint:comments ok: ${totals.comments} comments in ${files.length} files (ratchet allows ${allowed})`);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
