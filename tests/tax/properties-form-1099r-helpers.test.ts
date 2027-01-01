import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { EngineWarning } from "../../src/tax/core/engine-warning.js";
import {
  checkForm5329DateGate,
  classify1099RDistributionAccount,
  isEarlyDistribution,
  isIraDistribution,
  isIraOrRothExcessReturn,
  isRothIraDistribution,
  isSimpleIraDistribution,
  isSubjectToEarlyDistributionPenalty,
  nonRollover1099RGrossCents,
  parseBox7DistributionCodes,
  taxableAmountFor1099R,
} from "../../src/tax/core/form-1099r-helpers.js";
import type { Form5329YearParams } from "../../src/tax/core/params-year-shape.js";
import { type Form1099R, Form1099RSchema } from "../../src/tax/core/schemas.js";

const SAMPLE_CODES = [
  "",
  "1",
  "2",
  "3",
  "4",
  "7",
  "8",
  "B",
  "G",
  "H",
  "J",
  "N",
  "P",
  "Q",
  "R",
  "S",
  "T",
  "8J",
  "B8",
  "1 - Early distribution",
  "7 (Normal)",
  "J/8",
  "INVALID LONG TEXT",
];

function make1099R(overrides: Partial<Form1099R> = {}): Form1099R {
  return Form1099RSchema.parse({
    id: "r1",
    owner: "primary",
    payer: "Custodian",
    box1GrossDistributionCents: 100_000,
    box4FedWithheldCents: 0,
    box7DistributionCode: "7",
    iraSepSimple: false,
    isRothConversion: false,
    ...overrides,
  });
}

describe("form-1099r-helpers independent properties", () => {
  it("parseBox7DistributionCodes returns at most 2 uppercase alphanumeric single-char codes and is case/whitespace invariant", () => {
    fc.assert(
      fc.property(fc.constantFrom(...SAMPLE_CODES), (raw) => {
        const codes = parseBox7DistributionCodes(raw);
        expect(codes.length).toBeLessThanOrEqual(2);
        for (const c of codes) {
          expect(c).toMatch(/^[A-Z0-9]$/);
        }
        expect(parseBox7DistributionCodes(`  ${raw.toLowerCase()}  `)).toEqual(codes);
      }),
    );
  });

  it("account classification predicates partition the 4 account types consistently", () => {
    fc.assert(
      fc.property(fc.constantFrom(...SAMPLE_CODES), fc.boolean(), fc.boolean(), (code, iraSepSimple, isRothConversion) => {
        const form = { box7DistributionCode: code, iraSepSimple, isRothConversion };
        const acct = classify1099RDistributionAccount(form);
        expect(isRothIraDistribution(form)).toBe(acct === "roth_ira");
        expect(isSimpleIraDistribution(form)).toBe(acct === "simple_ira");
        expect(isIraDistribution(form)).toBe(acct !== "non_ira_plan");
        if (isRothIraDistribution(form)) {
          expect(isSimpleIraDistribution(form)).toBe(false);
          expect(isIraDistribution(form)).toBe(true);
        }
      }),
    );
  });

  it("nonRollover1099RGrossCents and taxableAmountFor1099R obey non-negativity, gross ceiling, and excess-return zeroing", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.option(fc.integer({ min: 0, max: 5_000_000 }), { nil: undefined }),
        fc.constantFrom(...SAMPLE_CODES),
        fc.boolean(),
        fc.boolean(),
        (gross, rollover, box2a, code, iraSepSimple, isRothConversion) => {
          const form = {
            box1GrossDistributionCents: gross,
            rolloverCents: rollover,
            box2aTaxableAmountCents: box2a,
            box7DistributionCode: code,
            iraSepSimple,
            isRothConversion,
          };
          const net = nonRollover1099RGrossCents(form);
          expect(net).toBe(Math.max(0, gross - rollover));
          const taxable = taxableAmountFor1099R(form);
          expect(taxable).toBeGreaterThanOrEqual(0);
          expect(taxable).toBeLessThanOrEqual(net);
          if (box2a !== undefined) {
            expect(taxable).toBe(Math.min(box2a, net));
          } else if (isIraOrRothExcessReturn(form)) {
            expect(taxable).toBe(0);
          }
        },
      ),
    );
  });

  it("isEarlyDistribution and isSubjectToEarlyDistributionPenalty respect Roth conversion, age >= 61, and exception override", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SAMPLE_CODES),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }),
        (code, isRothConversion, earlyException, under59Half, recipientAge) => {
          const form = make1099R({
            box7DistributionCode: code,
            isRothConversion,
            earlyDistributionException: earlyException,
            recipientUnderAge59Half: under59Half,
          });
          const early = isEarlyDistribution(form, recipientAge);
          const penalized = isSubjectToEarlyDistributionPenalty(form, recipientAge);
          if (isRothConversion || (recipientAge !== undefined && recipientAge >= 61)) {
            expect(early).toBe(false);
          }
          if (earlyException) {
            expect(penalized).toBe(false);
          }
          expect(penalized).toBe(!earlyException && early);
        },
      ),
    );
  });

  it("checkForm5329DateGate enforces strict after-cutoff same-year date comparison and emits exactly one warning on failure", () => {
    const baseParams: Form5329YearParams = {
      firstTimeHomebuyerLifetimeCapCents: 1_000_000,
      birthOrAdoptionPerChildCapCents: 500_000,
      disasterPerEventCapCents: 2_200_000,
      domesticAbuseCapCents: 1_000_000,
      emergencyPersonalExpenseCapCents: 100_000,
      longTermCareAnnualCapCents: 250_000,
      rmdAge: 73,
      rmdStandardRateNum: 1n,
      rmdStandardRateDen: 4n,
      rmdReducedRateNum: 1n,
      rmdReducedRateDen: 10n,
      rmdReducedRateAvailable: true,
    };
    const yearParams: Form5329YearParams = {
      ...baseParams,
      publicSafety25YearAfterYmd: 20221229,
      terminalIllnessAfterYmd: 20221229,
      longTermCareAfterYmd: 20251229,
    };
    const noGateParams: Form5329YearParams = {
      ...baseParams,
      publicSafety25YearAfterYmd: undefined,
      terminalIllnessAfterYmd: undefined,
      longTermCareAfterYmd: undefined,
    };
    const codes = ["01", "20", "24"] as const;
    const dates = [
      undefined,
      "",
      "2022-12-28",
      "2022-12-29",
      "2022-12-30",
      "2023-01-01",
      "2025-12-29",
      "2025-12-30",
      "2026-01-01",
      "not-a-date",
    ];
    for (const code of codes) {
      for (const date of dates) {
        const warnings: EngineWarning[] = [];
        const ok = checkForm5329DateGate(code, date, yearParams, "Primary", warnings);
        if (ok) {
          expect(warnings).toHaveLength(0);
        } else {
          expect(warnings).toHaveLength(1);
          if (!date) {
            expect(warnings[0]?.message).toContain("supply distributionDate");
          }
        }
      }
      const noGateWarnings: EngineWarning[] = [];
      expect(checkForm5329DateGate(code, undefined, noGateParams, "Primary", noGateWarnings)).toBe(true);
      expect(noGateWarnings).toHaveLength(0);
    }
  });
});
