import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkRatchet,
  commentStats,
  listSourceFiles,
  RATCHET_PATH,
  type Ratchet,
  scanComments,
  scanFile,
  updateRatchet,
} from "../../scripts/lint/lint-comments.js";

const texts = (source: string, jsx = false) => scanComments(source, jsx).map((c) => c.text);

describe("lint-comments scanner", () => {
  it("ignores https:// and comment markers inside strings and template literals", () => {
    const source = [
      `const a = "https://example.com/a//b";`,
      `const b = 'http://x/* not */';`,
      "const c = `https://example.com/${'//'}/*${`// ${1}`}*/`;",
      "const d = `line\n// still a template\n`;",
    ].join("\n");
    expect(texts(source)).toEqual([]);
  });

  it("ignores comment markers inside regular expression literals", () => {
    const source = [
      `const re = /https?:\\/\\/[^/]+\\/\\*/g;`,
      `const ok = a && !/[0#?]/.test(b);`,
      `const ratio = total / count / 2;`,
      `if (typeof x === "string") return /\\/\\//.test(x);`,
    ].join("\n");
    expect(texts(source)).toEqual([]);
  });

  it("ignores JSX text and attribute strings but counts JSX expression comments", () => {
    const source = `const el = <a href="https://x.example" title="// no">// text /* no */ {/* yes */}</a>;`;
    expect(texts(source, true)).toEqual(["/* yes */"]);
  });

  it("counts line, block, and JSDoc comments and exempts tool directives", () => {
    const source = [
      `/// <reference types="vite/client" />`,
      `// @ts-expect-error legacy`,
      `const a = 1; // trailing`,
      `/** doc */`,
      `/* block`,
      `   two */`,
    ].join("\n");
    const comments = scanComments(source);
    expect(comments.map((c) => c.directive)).toEqual([true, true, false, false, false]);
    const stats = commentStats(source, comments);
    expect(stats).toEqual({ comments: 3, directives: 2, blocks: 1, commentLines: 4, commentOnlyLines: 3 });
  });

  it("never counts a shebang", () => {
    expect(texts("#!/usr/bin/env bun\nconst a = 1;\n")).toEqual([]);
  });
});

describe("lint-comments ratchet", () => {
  const ratchet: Ratchet = { files: { "src/a.ts": 3, "src/b.ts": 1 } };

  it("allows counts at or below the ceiling", () => {
    expect(checkRatchet({ "src/a.ts": 3, "src/b.ts": 0, "src/c.ts": 0 }, ratchet)).toEqual([]);
  });

  it("flags a file above its ceiling and a new file with any comment", () => {
    expect(checkRatchet({ "src/a.ts": 4, "src/b.ts": 1, "src/new.ts": 1 }, ratchet)).toEqual([
      { file: "src/a.ts", count: 4, ceiling: 3 },
      { file: "src/new.ts", count: 1, ceiling: 0 },
    ]);
  });

  it("only lowers ceilings and drops files that reach zero", () => {
    expect(updateRatchet({ "src/a.ts": 2, "src/b.ts": 0, "src/new.ts": 5 }, ratchet)).toEqual({ files: { "src/a.ts": 2 } });
    expect(updateRatchet({ "src/a.ts": 9, "src/b.ts": 1 }, ratchet)).toEqual(ratchet);
  });

  it("raises a ceiling only with allowIncrease", () => {
    expect(updateRatchet({ "src/a.ts": 9, "src/new.ts": 2 }, ratchet, true)).toEqual({ files: { "src/a.ts": 9, "src/new.ts": 2 } });
  });

  it("the repository satisfies the zero-comment rule with no stale ratchet file", () => {
    const root = process.cwd();
    expect(existsSync(RATCHET_PATH)).toBe(false);
    const counts = Object.fromEntries(listSourceFiles(root).map((f) => [f, scanFile(root, f).stats.comments]));
    expect(checkRatchet(counts, { files: {} })).toEqual([]);
    expect(Object.keys(counts)).toContain("scripts/lint/lint-comments.ts");
  });
});
