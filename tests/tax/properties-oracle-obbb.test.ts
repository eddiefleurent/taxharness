import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { obbbDivergenceReason } from "../../scripts/oracles/divergences-obbb.js";
import { normalizeTaxHarnessObbb } from "../../scripts/oracles/obbb-fields.js";
import { mapToPolicyEngineObbb } from "../../scripts/oracles/obbb-mapper.js";
import { generateObbbVectors } from "../../scripts/oracles/obbb-profiles.js";
import { calculateReturn } from "../../src/tax/engine.js";

const runner = "scripts/oracles/oracle-obbb.ts";

describe("federal oracle's cited PolicyEngine differences", () => {
  it("uses the exact profile, year, field, and amount and leaves other differences unexplained", () => {
    const claim = { profile: "marketplace_aptc_repayment", year: 2026, field: "ptc", delta: -2.16 } as const;
    expect(obbbDivergenceReason(claim)).toContain("Rev. Proc. 2025-25");
    expect(obbbDivergenceReason({ ...claim, year: 2025 })).toBeUndefined();
    expect(obbbDivergenceReason({ ...claim, delta: -2.15 })).toBeUndefined();
    expect(obbbDivergenceReason({ ...claim, field: "fiitax", delta: -5802 })).toContain("§ 36B(f)(2)(A)");
    expect(obbbDivergenceReason({ ...claim, profile: "rental_loss_suspended_with_niit", field: "niit", delta: -570 })).toContain("§ 469");
  });
});

function withTempDir(run: (directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), "taxharness-obbb-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function fakeOutputRows(overrideYear?: number) {
  return generateObbbVectors().map(({ taxsimid, draft }) => {
    const result = calculateReturn(draft);
    const normalized = normalizeTaxHarnessObbb(result);
    return { taxsimid, year: overrideYear ?? draft.taxYear, state: 0, siitax: 0, ...normalized };
  });
}

describe("oracle-obbb CLI safety guards", () => {
  it("refuses --external when it collides with generated policyengine-input.json via direct, normalized, or symlinked path", () => {
    withTempDir((dir) => {
      const sentinel = JSON.stringify(fakeOutputRows());
      const inputPath = join(dir, "policyengine-input.json");
      const linkPath = join(dir, "saved-report.json");
      writeFileSync(inputPath, sentinel);
      symlinkSync(inputPath, linkPath);

      for (const externalPath of [inputPath, join(dir, ".", "policyengine-input.json"), linkPath]) {
        const child = spawnSync("bun", [runner, "--external", externalPath, "--out", dir], { encoding: "utf8" });
        expect(child.status).toBe(1);
        expect(child.stderr).toContain("policyengine-input.json");
        expect(readFileSync(inputPath, "utf8")).toBe(sentinel);
      }
    });
  });

  it("removes stale output files before invoking the live Python bridge even when it fails", () => {
    withTempDir((dir) => {
      const outputPath = join(dir, "policyengine-output.json");
      const comparisonPath = join(dir, "comparison.json");
      const writeStale = () => {
        writeFileSync(outputPath, "stale-output");
        writeFileSync(comparisonPath, "stale-comparison");
      };

      writeStale();
      const firstBridge = spawnSync("bun", [runner, "--live", "--python", join(dir, "missing-python"), "--out", dir], { encoding: "utf8" });
      expect(firstBridge.status).toBe(1);
      expect(existsSync(outputPath)).toBe(false);
      expect(existsSync(comparisonPath)).toBe(false);

      writeStale();
      const fakePython = join(dir, "fake-python");
      writeFileSync(fakePython, '#!/usr/bin/env bash\necho "federal bridge failure" >&2\nexit 2\n');
      chmodSync(fakePython, 0o755);
      const secondBridge = spawnSync("bun", [runner, "--live", "--python", fakePython, "--out", dir], { encoding: "utf8" });
      expect(secondBridge.status).toBe(1);
      expect(secondBridge.stderr).toContain("federal bridge failure");
      expect(existsSync(outputPath)).toBe(false);
      expect(existsSync(comparisonPath)).toBe(false);
    });
  });

  it("replays a saved policyengine-output.json without deleting it and leaves no stale live outputs on identity mismatch", () => {
    withTempDir((dir) => {
      const savedPath = join(dir, "policyengine-output.json");
      const saved = JSON.stringify(fakeOutputRows(), null, 2);
      writeFileSync(savedPath, saved);
      const replay = spawnSync("bun", [runner, "--external", savedPath, "--out", dir], { encoding: "utf8" });
      expect(replay.status).toBe(0);
      expect(readFileSync(savedPath, "utf8")).toBe(saved);
      expect(existsSync(join(dir, "comparison.json"))).toBe(true);

      const mismatched = fakeOutputRows(2024);
      const rowsPath = join(dir, "rows.json");
      writeFileSync(rowsPath, JSON.stringify(mismatched));
      const fakePython = join(dir, "fake-python");
      writeFileSync(fakePython, `#!/usr/bin/env bash\ncat "${rowsPath}"\n`);
      chmodSync(fakePython, 0o755);
      const liveMismatch = spawnSync("bun", [runner, "--live", "--python", fakePython, "--out", dir], { encoding: "utf8" });
      expect(liveMismatch.status).toBe(1);
      expect(liveMismatch.stderr).toContain("Missing or mismatched PolicyEngine result");
      expect(existsSync(savedPath)).toBe(false);
      expect(existsSync(join(dir, "comparison.json"))).toBe(false);
    });
  });

  it("rejects replay missing a federal interaction amount instead of silently accepting it", () => {
    withTempDir((dir) => {
      const savedPath = join(dir, "saved-report.json");
      const rows = fakeOutputRows();
      writeFileSync(savedPath, JSON.stringify(rows.map(({ ptc: _ptc, ...row }) => row)));
      const replay = spawnSync("bun", [runner, "--external", savedPath, "--out", dir], { encoding: "utf8" });
      expect(replay.status).toBe(1);
      expect(replay.stderr).toContain('"ptc"');
      expect(existsSync(join(dir, "comparison.json"))).toBe(false);
    });
  });
});

describe("federal oracle depth inputs", () => {
  it.each([2025, 2026] as const)("maps the %i synthetic inputs at the right entity and dollar scale", (year) => {
    const vectors = generateObbbVectors().filter(({ draft }) => draft.taxYear === year);
    const situation = (name: (typeof vectors)[number]["profile"]) => {
      const vector = vectors.find(({ profile }) => profile === name);
      if (!vector) throw new Error(`Missing profile ${name}`);
      return mapToPolicyEngineObbb(vector.draft, vector.taxsimid).situation;
    };
    expect(situation("amt_iso_exercise").tax_units.filer).toHaveProperty("amt_non_agi_income", { [year]: 120_000 });
    expect(situation("itemized_charitable_floor").people.primary?.charitable_cash_donations).toEqual({ [year]: 8_000 });
    expect(situation("cdcc_two_children").tax_units.filer.tax_unit_childcare_expenses).toEqual({ [year]: 7_800 });
    expect(situation("education_aotc").people.primary?.qualified_tuition_expenses).toEqual({ [year]: 4_200 });
    expect(
      situation("education_llc_phaseout").people.primary?.attends_eligible_educational_institution_for_lifetime_learning_credit,
    ).toEqual({ [year]: true });
    expect(situation("savers_credit").people.primary?.roth_ira_contributions).toEqual({ [year]: 2_100 });
    expect(situation("marketplace_ptc_cliff").tax_units.filer).toMatchObject({
      aca_ptc_slcsp: { [year]: 12_000 },
      selected_marketplace_plan_premium_proxy: { [year]: 11_500 },
    });
    expect(situation("social_security_senior_partial").people.primary?.social_security_retirement).toEqual({ [year]: 24_000 });
    expect(situation("rental_loss_suspended_with_niit").people.primary?.rental_income).toEqual({ [year]: -22_000 });
    expect(situation("salt_cap").tax_units.filer).not.toHaveProperty("amt_non_agi_income");
    expect(situation("salt_cap").tax_units.filer.takes_up_aca_if_eligible).toEqual({ [year]: false });
  });

  it.each([2025, 2026] as const)("exercises the %i AMT phaseout, marketplace rules, and rental-loss bands", (year) => {
    const vectors = generateObbbVectors().filter(({ draft }) => draft.taxYear === year);
    const federal = (name: (typeof vectors)[number]["profile"]) => {
      const vector = vectors.find(({ profile }) => profile === name);
      if (!vector) throw new Error(`Missing profile ${name}`);
      return calculateReturn(vector.draft).federal;
    };
    expect(federal("amt_salt_addback").amtCents).toBeGreaterThan(0);
    expect(federal("amt_exemption_phaseout").form6251?.exemptionCents).toBe(year === 2025 ? 8_093_750 : 1_260_000);
    expect(federal("marketplace_ptc_cliff").form8962?.cliffIneligible).toBe(year === 2026);
    expect(federal("marketplace_aptc_repayment").form8962?.repaymentCapCents).toBe(year === 2025 ? 97_500 : null);
    expect(federal("rental_loss_allowance_full").form8582?.specialAllowanceCents).toBe(2_500_000);
    expect(federal("rental_loss_allowance_phaseout").form8582?.specialAllowanceCents).toBe(1_250_000);
    const suspended = federal("rental_loss_suspended_with_niit");
    expect(suspended.form8582?.passiveLossDisallowedCents).toBe(2_200_000);
    expect(suspended.niitCents).toBe(57_000);
  });

  it("strips amt_non_agi_income before instantiating Simulation so ISO adjustment cannot double-count", () => {
    withTempDir((dir) => {
      mkdirSync(join(dir, "policyengine_us"));
      writeFileSync(
        join(dir, "policyengine_us", "__init__.py"),
        [
          "class Simulation:",
          "    def __init__(self, situation):",
          "        filer = situation['tax_units']['filer']",
          "        self.leaked = filer.get('amt_non_agi_income', {}).get('2025', 0)",
          "        self.amti = 100000 + self.leaked",
          "    def calculate(self, name, year):",
          "        if name == 'amt_income_before_separate_addition':",
          "            return self.amti",
          "        if name == 'amt_exemption':",
          "            return [self.amti]",
          "        return [0]",
          "    def set_input(self, name, year, value):",
          "        if name == 'amt_income_before_separate_addition':",
          "            self.amti = value",
        ].join("\n"),
      );
      const inputPath = join(dir, "input.json");
      writeFileSync(
        inputPath,
        JSON.stringify([{ taxsimid: 1, year: 2025, situation: { tax_units: { filer: { amt_non_agi_income: { "2025": 50000 } } } } }]),
      );
      const child = spawnSync("python3", [resolve("scripts/oracles/run_policyengine_obbb.py"), inputPath], {
        encoding: "utf8",
        env: { ...process.env, PYTHONPATH: dir, PYTHONDONTWRITEBYTECODE: "1" },
      });
      expect(child.status, child.stderr).toBe(0);
      const [row] = JSON.parse(child.stdout);
      expect(row.amtExemption).toBe(150000);
    });
  });
});
