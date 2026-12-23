import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { analyzeReturnGaps } from "../../src/tax/quick-check.js";
import { runProperty } from "../helpers/property-harness.js";

const run = (extra: Record<string, unknown>) =>
  calculateReturn({ taxYear: 2025, roundingMode: "cents", state: "none", ...extra } as Parameters<typeof calculateReturn>[0]).federal;

describe("per-owner Schedule C on a joint return", () => {
  it("computes self-employment tax separately for each spouse's business", () => {
    runProperty({
      name: "joint SE tax equals the sum of two standalone owners",
      runs: 150,
      baseSeed: 0x5e_0001,
      generate: (rng) => ({
        primary: rng.cents(500, 400_000),
        spouse: rng.cents(500, 400_000),
        ownerOfBase: rng.pick(["primary", "spouse"] as const),
      }),
      check: ({ primary, spouse, ownerOfBase }) => {
        const joint = run({
          filingStatus: "mfj",
          scheduleCOwner: ownerOfBase,
          scheduleCNetProfitCents: ownerOfBase === "primary" ? primary : spouse,
          spouseScheduleCNetProfitCents: ownerOfBase === "primary" ? spouse : 0,
          ...(ownerOfBase === "spouse" && {
            form1099Necs: [{ id: "nec", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: primary }],
          }),
        });
        const primaryAlone = run({ filingStatus: "single", scheduleCNetProfitCents: primary });
        const spouseAlone = run({ filingStatus: "single", scheduleCNetProfitCents: spouse });
        expect(joint.seTaxCents).toBe(primaryAlone.seTaxCents + spouseAlone.seTaxCents);
        expect(joint.deductibleHalfSeTaxCents).toBe(primaryAlone.deductibleHalfSeTaxCents + spouseAlone.deductibleHalfSeTaxCents);
        expect(joint.scheduleCNetProfitCents).toBe(primary + spouse);
      },
    });
  });

  it("matches the legacy single-owner fields when only one spouse has a business", () => {
    runProperty({
      name: "spouse Schedule C field is equivalent to scheduleCOwner spouse",
      runs: 100,
      baseSeed: 0x5e_0002,
      generate: (rng) => ({ profit: rng.cents(500, 300_000) }),
      check: ({ profit }) => {
        const legacy = run({ filingStatus: "mfj", scheduleCOwner: "spouse", scheduleCNetProfitCents: profit });
        const perOwner = run({ filingStatus: "mfj", spouseScheduleCNetProfitCents: profit });
        expect(perOwner.seTaxCents).toBe(legacy.seTaxCents);
        expect(perOwner.agiCents).toBe(legacy.agiCents);
        expect(perOwner.totalTaxCents).toBe(legacy.totalTaxCents);
      },
    });
  });

  it("ignores a spouse business on a return that does not include the spouse", () => {
    const single = run({ filingStatus: "single", scheduleCNetProfitCents: 4_000_000 });
    const withIgnoredSpouse = run({ filingStatus: "single", scheduleCNetProfitCents: 4_000_000, spouseScheduleCNetProfitCents: 9_000_000 });
    expect(withIgnoredSpouse.seTaxCents).toBe(single.seTaxCents);
    expect(withIgnoredSpouse.agiCents).toBe(single.agiCents);
  });
});

describe("spouse Schedule C field equivalence in state credits and warnings", () => {
  it("leaves MFJ state tax unchanged when spouse profit moves to spouseScheduleCNetProfitCents", () => {
    runProperty({
      name: "state tax is identical for legacy and per-owner spouse Schedule C on MFJ returns",
      runs: 60,
      baseSeed: 0x5e_0003,
      generate: (rng) => ({
        state: rng.pick(["OH", "KY", "AR", "MO", "MN"] as const),
        profit: rng.cents(500, 300_000),
        primaryWages: rng.cents(2_000_000, 6_000_000),
        spouseWages: rng.cents(2_000_000, 6_000_000),
      }),
      check: ({ state, profit, primaryWages, spouseWages }) => {
        const w2s = [
          { id: "w1", employer: "Synthetic", owner: "primary" as const, box1WagesCents: primaryWages, box2FedWithheldCents: 0 },
          { id: "w2", employer: "Synthetic", owner: "spouse" as const, box1WagesCents: spouseWages, box2FedWithheldCents: 0 },
        ];
        const common = { taxYear: 2025, roundingMode: "cents", state, filingStatus: "mfj", w2s } as const;
        const legacy = calculateReturn({ ...common, scheduleCOwner: "spouse", scheduleCNetProfitCents: profit });
        const perOwner = calculateReturn({ ...common, spouseScheduleCNetProfitCents: profit });
        expect(perOwner.state).toEqual(legacy.state);
        expect(perOwner.federal.totalTaxCents).toBe(legacy.federal.totalTaxCents);
      },
    });
  });

  it("counts a spouse-only Schedule C in quick-check self-employment signals on a joint return", () => {
    const joint: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "mfj", state: "none", spouseScheduleCNetProfitCents: 500_000 };
    const analysis = analyzeReturnGaps(joint, calculateReturn(joint));
    expect(analysis.clues.some((clue) => clue.id === "estimated_payments_clue")).toBe(true);
    expect(analysis.missingDocRadar.find((entry) => entry.id === "side_gig")?.status).toBe("present");
    expect(analysis.opportunities.some((opp) => opp.id === "estimated_payments")).toBe(true);

    const single: TaxReturnInputDraft = { ...joint, filingStatus: "single" };
    const singleAnalysis = analyzeReturnGaps(single, calculateReturn(single));
    expect(singleAnalysis.clues.some((clue) => clue.id === "estimated_payments_clue")).toBe(false);
    expect(singleAnalysis.missingDocRadar.find((entry) => entry.id === "side_gig")?.status).toBe("missing");
    expect(singleAnalysis.opportunities.some((opp) => opp.id === "estimated_payments")).toBe(false);
  });

  it("warns about spouse Schedule C income on a non-joint return", () => {
    for (const filingStatus of ["mfs", "hoh", "single"] as const) {
      const result = calculateReturn({
        taxYear: 2025,
        roundingMode: "cents",
        state: "none",
        filingStatus,
        spouseScheduleCNetProfitCents: 500_000,
      } as Parameters<typeof calculateReturn>[0]);
      expect(result.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(true);
    }
  });
});
