import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FORMAL_DIR = join(ROOT, "formal");
const ANCHORS = join(FORMAL_DIR, "z3/anchors.py");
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

describe("python z3 anchor snippets", () => {
  it("drifts on anchored parameter mutations and tolerates whitespace and trailing commas", () => {
    expect(python).not.toBeNull();
    const run = spawnSync(python!, ["-S", ANCHORS, "--self-test"], { cwd: ROOT, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("anchors self-test: ok");
  });

  it("rejects signature-only, import-only, and unclosed-container anchor sets while accepting formula anchors", () => {
    expect(python).not.toBeNull();
    const script = [
      "import sys",
      `sys.path.insert(0, ${JSON.stringify(join(FORMAL_DIR, "z3"))})`,
      "from anchors import AnchorDrift, check_anchor_quality",
      "bad = [",
      '  ["export function calculatePublicSafety402l(", "export function evaluateClergyTax("],',
      "  ['import { sumSafeCents } from \"./money.js\";'],",
      '  ["const totalExcludedReceiptsCents = sumSafeCents(["],',
      '  ["export function evaluateStatutoryExclusions(", "const totalExcludedReceiptsCents = sumSafeCents(["],',
      '  ["const section179ReducedDollarLimitCents ="],',
      "]",
      "for snippets in bad:",
      "  try:",
      '    check_anchor_quality({"synthetic.ts": snippets})',
      "  except AnchorDrift as exc:",
      '    assert "quality:" in str(exc), str(exc)',
      "  else:",
      '    raise AssertionError(f"accepted weak anchors: {snippets}")',
      "good = [",
      '  ["const excludedCents = Math.min(remaining[owner], premiumsCents, baseTaxableCents);"],',
      '  ["export const Box12EntrySchema = z.object({ code: z.string(), amountCents: NonNegativeCentsSchema });"],',
      '  ["if (!travel.awayFromTaxHome || !travel.primarilyBusiness) {"],',
      "]",
      "for snippets in good:",
      '  check_anchor_quality({"synthetic.ts": snippets})',
      'print("quality-guard: ok")',
    ].join("\n");
    const run = spawnSync(python!, ["-S", "-c", script], { cwd: ROOT, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("quality-guard: ok");
  });
});
