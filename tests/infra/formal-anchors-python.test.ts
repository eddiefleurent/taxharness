import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FORMAL_DIR = join(ROOT, "formal");
const ANCHORS = join(FORMAL_DIR, "z3/anchors.py");
const ANCHOR_MUTANTS = join(FORMAL_DIR, "z3/anchor_mutants.py");
const VENV_PYTHON = join(FORMAL_DIR, ".venv/bin/python");

function candidates(): string[] {
  return [process.env.TAXHARNESS_PYTHON, VENV_PYTHON, "python3"].filter((candidate): candidate is string => Boolean(candidate));
}

function findPython(probe: string): string | null {
  for (const candidate of candidates()) {
    if (!existsSync(candidate) && candidate.includes("/")) continue;
    if (spawnSync(candidate, ["-c", probe], { encoding: "utf8" }).status === 0) return candidate;
  }
  return null;
}

const python = findPython("import sys");

function runAnchorQualityProbe(snippetsByLabel: Record<string, string[]>, expectReject: boolean): void {
  expect(python).not.toBeNull();
  const script = [
    "import json, sys",
    `sys.path.insert(0, ${JSON.stringify(join(FORMAL_DIR, "z3"))})`,
    "from anchor_quality import AnchorDrift, check_anchor_quality, classify_anchor_snippet",
    `cases = json.loads(${JSON.stringify(JSON.stringify(snippetsByLabel))})`,
    `expect_reject = ${expectReject ? "True" : "False"}`,
    "for label, snippets in cases.items():",
    "  try:",
    '    check_anchor_quality({"synthetic.ts": snippets})',
    "  except AnchorDrift as exc:",
    "    if not expect_reject:",
    '      raise AssertionError(f"rejected valid case {label}: {exc}")',
    '    assert "quality:" in str(exc), str(exc)',
    "  else:",
    "    if expect_reject:",
    "      cats = [classify_anchor_snippet(s) for s in snippets]",
    '      raise AssertionError(f"accepted bad case {label} with categories {cats}: {snippets}")',
    'print("probe: ok")',
  ].join("\n");
  const run = spawnSync(python!, ["-S", "-c", script], { cwd: ROOT, encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
  expect(run.stdout).toContain("probe: ok");
}

describe("python z3 anchor snippets", () => {
  it("drifts on anchored parameter mutations and tolerates whitespace and trailing commas", () => {
    expect(python).not.toBeNull();
    const run = spawnSync(python!, ["-S", ANCHORS, "--self-test"], { cwd: ROOT, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("anchors self-test: ok");
  }, 90_000);

  it("validates all real federal and state anchor definitions against source files and quality rules", () => {
    expect(python).not.toBeNull();
    const script = [
      "import sys",
      "from pathlib import Path",
      `sys.path.insert(0, ${JSON.stringify(join(FORMAL_DIR, "z3"))})`,
      "from anchor_definitions import _ordered",
      "from anchor_quality import check_anchor_quality",
      "from anchors import check_snippets",
      "from coverage_ratchet import state_anchors",
      "ordered = _ordered()",
      "state_ordered = state_anchors()",
      "check_anchor_quality(ordered)",
      "check_anchor_quality(state_ordered)",
      "check_snippets(ordered, {rel: Path(rel).read_text() for rel in ordered})",
      "check_snippets(state_ordered, {rel: Path(rel).read_text() for rel in state_ordered})",
      'print(f"verified:{len(ordered) + len(state_ordered)}")',
    ].join("\n");
    const run = spawnSync(python!, ["-S", "-c", script], { cwd: ROOT, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toMatch(/verified:[1-9]\d*/);
  });

  it("runs anchor_mutants.py under python3 -S without Z3 on matching and drifted payloads", () => {
    const rel = "src/tax/core/salt-limit.ts";
    const original = readFileSync(join(ROOT, rel), "utf8");
    const drifted = original.replace("maxCents: worksheet.capCents,", "maxCents: 0,");
    expect(drifted).not.toBe(original);
    const payload = JSON.stringify([
      { id: "match", rel, text: original },
      { id: "drift", rel, text: drifted },
    ]);
    const run = spawnSync("python3", ["-S", ANCHOR_MUTANTS], { cwd: ROOT, input: payload, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ match: null, drift: expect.stringContaining(rel) });
  });

  it("rejects dangling assignments, arrow headers, bare declarations, dangling operators, and vacuous stubs", () => {
    const behavioral = "const excludedCents = Math.min(remaining[owner], premiumsCents, baseTaxableCents);";
    runAnchorQualityProbe(
      {
        empty: [],
        whitespaceOnly: ["   \n\t  "],
        lineCommentOnly: ["// behavioral formula"],
        blockCommentOnly: ["/* formula */"],
        emptyBlock: ["{}"],
        bareReturn: ["return;"],
        bareBreak: ["break"],
        bareContinue: ["continue;"],
        emptyFuncBody: ["export function compute(x: number): void {}"],
        emptyFuncNoReturnComment: ["const f = function () { /* stub */ };"],
        emptyFuncDeclComment: ["export function compute(x: number) { /* stub */ }"],
        emptyFuncExpr: ["const compute = function (cb: (x: number) => number): { a: number } {};"],
        importOnly: ['import { sumSafeCents } from "./money.js";'],
        commentGluedImport: ['import/*c*/sumSafeCents from "./money.js";'],
        reexportOnly: ['export { sumSafeCents } from "./money.js";'],
        reexportStar: ['export * from "./money.js";'],
        reexportNamespace: ['export * as ns from "./money.js";'],
        reexportTypeNamespace: ['export type * as Types from "./types.js";'],
        mixedImport: ['import { sumSafeCents } from "./money.js";', behavioral],
        signatureOnly: ["export function calculatePublicSafety402l(", "export function evaluateClergyTax("],
        multilineObjectReturnSig: ["export function evaluate(\n  input: TaxInput,\n): {\n  totalCents: number;\n}"],
        genericConstraintSig: ["export function mapItems<T extends Record<string, number>>(cb: (x: T) => T): T"],
        unclosedContainerOnly: ["const totalExcludedReceiptsCents = sumSafeCents(["],
        sigAndContainerOnly: ["export function evaluateStatutoryExclusions(", "const totalExcludedReceiptsCents = sumSafeCents(["],
        danglingConst: ["const section179ReducedDollarLimitCents ="],
        danglingLet: ["let remainingCents ="],
        danglingExportConst: ["export const taxCents: number ="],
        danglingGenericNoSpace: ["export const map: Record<string, number>="],
        danglingCompoundShift: ["flags <<="],
        danglingCompoundNullish: ["total ??="],
        danglingWithLineComment: ["const x = // rhs omitted"],
        danglingWithBlockComment: ["const x = /* rhs omitted */"],
        mixedDanglingAssignment: ["const section179ReducedDollarLimitCents =", behavioral],
        bareConst: ["const x;"],
        bareLetTyped: ["let y: number;"],
        bareFnType: ["export let fn: (a: number) => string;"],
        bareMultilineType: ["const map:\n  Record<string, number>;"],
        typeAliasOnly: ["export type Foo = { a: number };"],
        interfaceOnly: ["export interface Foo { a: number; }"],
        arrowBare: ["(x) =>"],
        arrowSingleParam: ["x =>"],
        arrowTyped: ["const fn = (x: number): number =>"],
        arrowBrace: ["const fn = (x: number): number => {"],
        arrowEmptyBody: ["const fn = (x: number): void => {}"],
        arrowGeneric: ["const fn = <T>(x: T): T =>"],
        arrowGenericExport: ["export const fn = async <T extends Record<string, number>>(x: T): Promise<T> =>"],
        arrowGenericBrace: ["export const fn = <T>(x: T): T => {"],
        arrowMultilineType: ["export const fn = (\n  a: number,\n  b: (x: number) => string,\n): {\n  total: number;\n} =>"],
        arrowWithComment: ["export const key = (f: Form1099G): string => /* body */"],
        mixedArrowHeader: ["const fn = (x: number): number =>", behavioral],
        mixedArrowBrace: ["const fn = (x: number): number => {", behavioral],
        danglingTernaryQ: ["const x = cond ?"],
        danglingTernaryColon: ["cond ? a :"],
        danglingPropertyKey: ["taxableCents:"],
        danglingNullish: ["const x = a ??"],
        danglingComparisonEq: ["a ==="],
        danglingComparisonLte: ["a <="],
        danglingDeclAnd: ["const ok = a &&"],
        danglingReturnOr: ["return a ||"],
        danglingDeclArith: ["const sum = a +"],
        danglingBareArith: ["foo +"],
        mixedDanglingBareArith: ["foo +", behavioral],
        danglingMemberArith: ["lot.proceedsCents -"],
        danglingExprArithOnly: ["a + b *"],
        danglingBareAnd: ["flag &&"],
        trailingLogicOnly: ['lot.source === "crypto" &&'],
      },
      true,
    );
  });

  it("accepts complete behavioral formulas, arrow expressions, comparisons, and mixed structural anchors", () => {
    const behavioral = "const excludedCents = Math.min(remaining[owner], premiumsCents, baseTaxableCents);";
    runAnchorQualityProbe(
      {
        mathFormula: [behavioral],
        schemaObject: ["export const Box12EntrySchema = z.object({ code: z.string(), amountCents: NonNegativeCentsSchema });"],
        controlFlowGuard: ["if (!travel.awayFromTaxHome || !travel.primarilyBusiness) {"],
        comparisons: ["a == b", "a === b", "a != b", "a !== b", "a <= b", "a >= b"],
        arrowExpression: ["(x) => x + 1"],
        typedArrowExpression: ["const scheduleALine = (cents: number): number => applyRationalRate(cents, num, den);"],
        genericArrowExpression: ["export const identity = <T>(x: T): T => x;"],
        arrowWithBodyBlock: ["const apply = (x: number): number => { return x + 1; };"],
        arrowReturningObject: ["const pair = (x: number) => ({ value: x });"],
        functionWithObjectReturnAndBody: ["export function compute(x: number): { total: number } { return { total: x }; }"],
        genericInitializerNoSpace: ["export const table: Record<string, number>= buildTable();"],
        typePropertyLiteral: ['type: "schedule-c",'],
        interfacePropertyLiteral: ['interface: "local",'],
        functionPrefixedCall: ["const x = functionCall(a, b);"],
        bareFunctionPrefixedCall: ["functionCall(a, b);"],
        switchCaseLabel: ['case "halfUp":'],
        stringWithArrowAndSlash: ['const note = "https://example.com => ok";'],
        templateWithInterpolation: [`const msg = \`url: https://example.com/\${count + 1}\`;`],
        postfixIncrement: ["count++;"],
        mixedHeaderAndFormula: ["export function evaluateStatutoryExclusions(", behavioral],
        mixedTrailingLogicAndFormula: ['lot.source === "crypto" &&', behavioral],
      },
      false,
    );
  });
});
