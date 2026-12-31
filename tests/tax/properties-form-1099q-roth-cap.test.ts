import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;

const BASE_IRA_LIMIT_CENTS: Record<TaxYear, number> = { 2022: d(6_000), 2023: d(6_500), 2024: d(7_000), 2025: d(7_000), 2026: d(7_500) };
const CATCH_UP_IRA_LIMIT_CENTS: Record<TaxYear, number> = {
  2022: d(1_000),
  2023: d(1_000),
  2024: d(1_000),
  2025: d(1_000),
  2026: d(1_100),
};

const LIFETIME_LIMIT_CENTS = d(35_000);

function baseReturn(
  taxYear: TaxYear,
  filingStatus: TaxReturnInputDraft["filingStatus"] = "single",
  wagesCents = d(50_000),
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

function oracleProratedEarnings(earningsCents: number, grossCents: number, excludedCents: number): number {
  if (grossCents <= 0 || earningsCents <= 0) return 0;
  const numerator = BigInt(earningsCents) * BigInt(Math.max(0, grossCents - excludedCents));
  const denominator = BigInt(grossCents);
  return Number((2n * numerator + denominator) / (2n * denominator));
}

function oracleTenPercentTaxCents(taxableCents: number): number {
  return Number((2n * BigInt(taxableCents) + 10n) / 20n);
}

function formatWholeDollarLimit(cents: number): string {
  return `$${(cents / 100).toLocaleString("en-US")}`;
}

describe("Form 1099-Q 529-to-Roth annual cap and beneficiary IRA coordination", () => {
  it("excludes a TY2026 $7,500 529-to-Roth rollover in full with zero excess tax", () => {
    const result = calculateReturn({
      ...baseReturn(2026),
      form1099Qs: [
        { box1GrossDistributionCents: d(7_500), box2EarningsCents: d(2_500), box3BasisCents: d(5_000), rothRolloverCents: d(7_500) },
      ],
    });
    expect(result.invariants).toEqual([]);
    const form = result.federal.form1099Q?.forms[0];
    expect(form?.eligibleRothRolloverCents).toBe(d(7_500));
    expect(form?.excessRothRolloverCents).toBe(0);
    expect(form?.taxableEarningsCents).toBe(0);
    expect(form?.additionalTaxCents).toBe(0);
    expect(result.federal.form1099Q?.totalTaxableEarningsCents).toBe(0);
    expect(result.federal.form1099Q?.totalAdditionalTaxCents).toBe(0);
    expect(result.warnings.map((warning) => warning.code)).not.toContain("FORM_1099Q_ROTH_ROLLOVER_CAPPED");
  });

  it("property: TY2026 full-limit rollovers stay excluded across earnings and basis splits", () => {
    runProperty({
      name: "form-1099q-2026-full-exclusion",
      runs: 40,
      baseSeed: 0x1099_2026,
      generate: (rng) => {
        const earnings = rng.int(0, d(7_500));
        return { earnings };
      },
      check: ({ earnings }) => {
        const result = calculateReturn({
          ...baseReturn(2026),
          form1099Qs: [
            {
              box1GrossDistributionCents: d(7_500),
              box2EarningsCents: earnings,
              box3BasisCents: d(7_500) - earnings,
              rothRolloverCents: d(7_500),
            },
          ],
        });
        expect(result.invariants).toEqual([]);
        const form = result.federal.form1099Q?.forms[0];
        expect(form?.eligibleRothRolloverCents).toBe(d(7_500));
        expect(form?.excessRothRolloverCents).toBe(0);
        expect(form?.taxableEarningsCents).toBe(0);
        expect(form?.additionalTaxCents).toBe(0);
        expect(result.federal.otherTaxesCents).toBe(0);
      },
    });
  });

  it("keeps the TY2025 $7,000 annual cap and reports the current-year limit", () => {
    const result = calculateReturn({
      ...baseReturn(2025),
      form1099Qs: [
        { box1GrossDistributionCents: d(10_000), box2EarningsCents: d(5_000), box3BasisCents: d(5_000), rothRolloverCents: d(10_000) },
      ],
    });
    expect(result.invariants).toEqual([]);
    const form = result.federal.form1099Q?.forms[0];
    expect(form?.eligibleRothRolloverCents).toBe(d(7_000));
    expect(form?.excessRothRolloverCents).toBe(d(3_000));
    expect(form?.taxableEarningsCents).toBe(oracleProratedEarnings(d(5_000), d(10_000), d(7_000)));
    expect(form?.taxableEarningsCents).toBe(d(1_500));
    expect(form?.additionalTaxCents).toBe(oracleTenPercentTaxCents(d(1_500)));
    expect(form?.additionalTaxCents).toBe(d(150));
    const warning = result.warnings.find((entry) => entry.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED");
    expect(warning?.message).toContain("$7,000");
    expect(warning?.message).not.toContain("$7,500");
  });

  it("caps a 2025 rollover after $4,000 beneficiary IRA contributions and taxes the excess earnings", () => {
    const result = calculateReturn({
      ...baseReturn(2025),
      form1099Qs: [
        {
          box1GrossDistributionCents: d(5_000),
          box2EarningsCents: d(2_000),
          box3BasisCents: d(3_000),
          rothRolloverCents: d(5_000),
          beneficiaryIraContributionsCents: d(4_000),
        },
      ],
    });
    expect(result.invariants).toEqual([]);
    const form = result.federal.form1099Q?.forms[0];
    expect(form?.eligibleRothRolloverCents).toBe(d(3_000));
    expect(form?.excessRothRolloverCents).toBe(d(2_000));
    expect(form?.taxableEarningsCents).toBe(oracleProratedEarnings(d(2_000), d(5_000), d(3_000)));
    expect(form?.taxableEarningsCents).toBe(d(800));
    expect(form?.additionalTaxCents).toBe(oracleTenPercentTaxCents(d(800)));
    expect(form?.additionalTaxCents).toBe(d(80));
    const warning = result.warnings.find((entry) => entry.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED");
    expect(warning?.message).toContain("$7,000");
    expect(warning?.message).toContain("$4,000.00");
    expect(warning?.message).toContain("$3,000");

    const allEarningsResult = calculateReturn({
      ...baseReturn(2025),
      form1099Qs: [
        {
          box1GrossDistributionCents: d(5_000),
          box2EarningsCents: d(5_000),
          rothRolloverCents: d(5_000),
          beneficiaryIraContributionsCents: d(4_000),
        },
      ],
    });
    expect(allEarningsResult.invariants).toEqual([]);
    const allEarningsForm = allEarningsResult.federal.form1099Q?.forms[0];
    expect(allEarningsForm?.eligibleRothRolloverCents).toBe(d(3_000));
    expect(allEarningsForm?.excessRothRolloverCents).toBe(d(2_000));
    expect(allEarningsForm?.taxableEarningsCents).toBe(d(2_000));
    expect(allEarningsForm?.additionalTaxCents).toBe(d(200));
  });

  it("coordinates the annual cap with taxpayer and spouse IRA contributions", () => {
    const single = calculateReturn({
      ...baseReturn(2025),
      iraDeduction: { primary: { traditionalContributionCents: d(4_000) } },
      form1099Qs: [{ box1GrossDistributionCents: d(5_000), box2EarningsCents: d(5_000), rothRolloverCents: d(5_000) }],
    });
    expect(single.invariants).toEqual([]);
    const singleForm = single.federal.form1099Q?.forms[0];
    expect(singleForm?.eligibleRothRolloverCents).toBe(d(3_000));
    expect(singleForm?.excessRothRolloverCents).toBe(d(2_000));
    expect(singleForm?.taxableEarningsCents).toBe(d(2_000));
    expect(singleForm?.additionalTaxCents).toBe(d(200));
    expect(single.warnings.map((warning) => warning.code)).toContain("FORM_1099Q_ROTH_ROLLOVER_CAPPED");

    const mfj = calculateReturn({
      ...baseReturn(2025, "mfj"),
      w2s: [
        { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(50_000), box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "Acme", box1WagesCents: d(50_000), box2FedWithheldCents: 0 },
      ],
      iraDeduction: { primary: { rothContributionCents: d(7_000) }, spouse: { rothContributionCents: d(4_000) } },
      form1099Qs: [{ owner: "spouse", box1GrossDistributionCents: d(5_000), box2EarningsCents: d(5_000), rothRolloverCents: d(5_000) }],
    });
    expect(mfj.invariants).toEqual([]);
    const spouseForm = mfj.federal.form1099Q?.forms[0];
    expect(spouseForm?.eligibleRothRolloverCents).toBe(d(3_000));
    expect(spouseForm?.excessRothRolloverCents).toBe(d(2_000));
    expect(spouseForm?.taxableEarningsCents).toBe(d(2_000));
    expect(spouseForm?.additionalTaxCents).toBe(d(200));
  });

  it("treats explicit zero beneficiary contributions as overriding inferred taxpayer contributions", () => {
    const result = calculateReturn({
      ...baseReturn(2025),
      iraDeduction: { primary: { rothContributionCents: d(7_000) } },
      form1099Qs: [
        {
          box1GrossDistributionCents: d(5_000),
          box2EarningsCents: d(5_000),
          rothRolloverCents: d(5_000),
          beneficiaryIraContributionsCents: 0,
        },
      ],
    });
    expect(result.invariants).toEqual([]);
    expect(result.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(d(5_000));
    expect(result.federal.form1099Q?.totalTaxableEarningsCents).toBe(0);
  });

  it("property: annual and lifetime caps are tracked per beneficiary and prior rollover seeds before requests", () => {
    runProperty({
      name: "form-1099q-per-beneficiary-caps",
      runs: 120,
      baseSeed: 0x1099_beef,
      generate: (rng) => ({
        primaryPrior: rng.int(0, 3_900) * 100,
        spousePrior: rng.int(0, 3_900) * 100,
        primaryRollover: rng.int(0, 1_200) * 100,
        spouseRollover: rng.int(0, 1_200) * 100,
        primaryContrib: rng.int(0, 900) * 100,
        spouseContrib: rng.int(0, 900) * 100,
      }),
      check: (c) => {
        const forms: TaxReturnInputDraft["form1099Qs"] = [
          {
            owner: "primary",
            box1GrossDistributionCents: d(20_000),
            box2EarningsCents: d(5_000),
            box3BasisCents: d(15_000),
            rothRolloverCents: c.primaryRollover,
            priorRothRolloverCents: c.primaryPrior,
            beneficiaryIraContributionsCents: c.primaryContrib,
          },
          {
            owner: "spouse",
            box1GrossDistributionCents: d(20_000),
            box2EarningsCents: d(5_000),
            box3BasisCents: d(15_000),
            rothRolloverCents: c.spouseRollover,
            priorRothRolloverCents: c.spousePrior,
            beneficiaryIraContributionsCents: c.spouseContrib,
          },
        ];
        const forward = calculateReturn({
          ...baseReturn(2025, "mfj"),
          w2s: [
            { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(50_000), box2FedWithheldCents: 0 },
            { id: "w2", owner: "spouse", employer: "Acme", box1WagesCents: d(50_000), box2FedWithheldCents: 0 },
          ],
          form1099Qs: forms,
        });
        const reversed = calculateReturn({
          ...baseReturn(2025, "mfj"),
          w2s: [
            { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(50_000), box2FedWithheldCents: 0 },
            { id: "w2", owner: "spouse", employer: "Acme", box1WagesCents: d(50_000), box2FedWithheldCents: 0 },
          ],
          form1099Qs: [...(forms ?? [])].reverse(),
        });
        expect(forward.invariants).toEqual([]);
        expect(reversed.invariants).toEqual([]);
        const expected = (contrib: number, prior: number, rollover: number) => {
          const annualRemaining = Math.max(0, BASE_IRA_LIMIT_CENTS[2025] - contrib);
          const lifetimeRemaining = Math.max(0, LIFETIME_LIMIT_CENTS - prior);
          const eligible = Math.min(rollover, annualRemaining, lifetimeRemaining);
          return { eligible, excess: rollover - eligible };
        };
        const primaryExpected = expected(c.primaryContrib, c.primaryPrior, c.primaryRollover);
        const spouseExpected = expected(c.spouseContrib, c.spousePrior, c.spouseRollover);
        const forwardPrimary = forward.federal.form1099Q?.forms[0];
        const forwardSpouse = forward.federal.form1099Q?.forms[1];
        expect(forwardPrimary?.eligibleRothRolloverCents).toBe(primaryExpected.eligible);
        expect(forwardPrimary?.excessRothRolloverCents).toBe(primaryExpected.excess);
        expect(forwardSpouse?.eligibleRothRolloverCents).toBe(spouseExpected.eligible);
        expect(forwardSpouse?.excessRothRolloverCents).toBe(spouseExpected.excess);
        expect(reversed.federal.form1099Q?.forms[1]?.eligibleRothRolloverCents).toBe(primaryExpected.eligible);
        expect(reversed.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(spouseExpected.eligible);
        expect(reversed.federal.form1099Q?.totalTaxableEarningsCents).toBe(forward.federal.form1099Q?.totalTaxableEarningsCents);
        expect(reversed.federal.form1099Q?.totalAdditionalTaxCents).toBe(forward.federal.form1099Q?.totalAdditionalTaxCents);
      },
    });
  });

  it("property: an earlier rollover cannot bypass a later form's prior lifetime rollover seed", () => {
    runProperty({
      name: "form-1099q-prior-seed-before-requests",
      runs: 120,
      baseSeed: 0x1099_cafe,
      generate: (rng) => ({ prior: rng.int(20_000, 40_000) * 100, rollover: rng.int(1_000, 20_000) * 100 }),
      check: ({ prior, rollover }) => {
        const rolloverForm: TaxReturnInputDraft["form1099Qs"] = [
          {
            box1GrossDistributionCents: d(20_000),
            box2EarningsCents: d(5_000),
            box3BasisCents: d(15_000),
            rothRolloverCents: rollover,
            priorRothRolloverCents: 0,
          },
        ];
        const priorForm: TaxReturnInputDraft["form1099Qs"] = [
          {
            box1GrossDistributionCents: d(20_000),
            box2EarningsCents: d(0),
            box3BasisCents: d(20_000),
            rothRolloverCents: 0,
            priorRothRolloverCents: prior,
          },
        ];
        const lifetimeRemaining = Math.max(0, LIFETIME_LIMIT_CENTS - prior);
        const expectedEligible = Math.min(rollover, BASE_IRA_LIMIT_CENTS[2025], lifetimeRemaining);
        const forward = calculateReturn({ ...baseReturn(2025), form1099Qs: [...(rolloverForm ?? []), ...(priorForm ?? [])] });
        const reversed = calculateReturn({ ...baseReturn(2025), form1099Qs: [...(priorForm ?? []), ...(rolloverForm ?? [])] });
        expect(forward.invariants).toEqual([]);
        expect(reversed.invariants).toEqual([]);
        expect(forward.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(expectedEligible);
        expect(reversed.federal.form1099Q?.forms[1]?.eligibleRothRolloverCents).toBe(expectedEligible);
        expect(forward.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(
          reversed.federal.form1099Q?.forms[1]?.eligibleRothRolloverCents,
        );
        expect(forward.federal.form1099Q?.totalTaxableEarningsCents).toBe(reversed.federal.form1099Q?.totalTaxableEarningsCents);
        expect(forward.federal.form1099Q?.totalAdditionalTaxCents).toBe(reversed.federal.form1099Q?.totalAdditionalTaxCents);
      },
    });
  });

  it("property: a beneficiary's prior lifetime total repeated on several forms counts once", () => {
    runProperty({
      name: "form-1099q-repeated-prior-counts-once",
      runs: 120,
      baseSeed: 0x1099_0862,
      generate: (rng) => ({
        prior: rng.int(20_000, 40_000) * 100,
        rollovers: Array.from({ length: rng.int(2, 4) }, () => rng.int(0, 5_000) * 100),
      }),
      check: ({ prior, rollovers }) => {
        const result = calculateReturn({
          ...baseReturn(2025),
          form1099Qs: rollovers.map((rothRolloverCents) => ({
            box1GrossDistributionCents: d(10_000),
            box2EarningsCents: d(2_000),
            box3BasisCents: d(8_000),
            rothRolloverCents,
            priorRothRolloverCents: prior,
          })),
        });
        expect(result.invariants).toEqual([]);
        const total = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
        const eligible = total((result.federal.form1099Q?.forms ?? []).map((form) => form.eligibleRothRolloverCents));
        expect(eligible).toBe(Math.min(total(rollovers), BASE_IRA_LIMIT_CENTS[2025], Math.max(0, LIFETIME_LIMIT_CENTS - prior)));
      },
    });
  });

  it("property: annual cap and excess earnings match the independent statutory oracle", () => {
    runProperty({
      name: "form-1099q-annual-cap-and-ira-coordination",
      runs: 120,
      baseSeed: 0x1099_ca90,
      generate: (rng) => {
        const taxYear = rng.pick([2024, 2025, 2026] as const);
        const gross = rng.int(0, 20_000) * 100;
        const earnings = gross === 0 ? 0 : rng.int(0, gross / 100) * 100;
        const rollover = gross === 0 ? 0 : rng.int(0, gross / 100) * 100;
        const beneficiaryContrib = rng.int(0, 10_000) * 100;
        return { taxYear, gross, earnings, rollover, beneficiaryContrib, explicit: rng.bool() };
      },
      check: (c) => {
        const result = calculateReturn({
          ...baseReturn(c.taxYear),
          ...(c.explicit ? {} : { iraDeduction: { primary: { rothContributionCents: c.beneficiaryContrib } } }),
          form1099Qs: [
            {
              box1GrossDistributionCents: c.gross,
              box2EarningsCents: c.earnings,
              box3BasisCents: c.gross - c.earnings,
              rothRolloverCents: c.rollover,
              ...(c.explicit ? { beneficiaryIraContributionsCents: c.beneficiaryContrib } : {}),
            },
          ],
        });
        expect(result.invariants).toEqual([]);
        const annualLimit = BASE_IRA_LIMIT_CENTS[c.taxYear];
        const availableAnnual = Math.max(0, annualLimit - c.beneficiaryContrib);
        const eligible = Math.min(c.rollover, availableAnnual, LIFETIME_LIMIT_CENTS);
        const excess = c.rollover - eligible;
        const excluded = Math.min(c.gross, eligible);
        const taxable = oracleProratedEarnings(c.earnings, c.gross, excluded);
        const form = result.federal.form1099Q?.forms[0];
        expect(form?.eligibleRothRolloverCents).toBe(eligible);
        expect(form?.excessRothRolloverCents).toBe(excess);
        expect(form?.taxableEarningsCents).toBe(taxable);
        expect(form?.additionalTaxCents).toBe(oracleTenPercentTaxCents(taxable));
        const warning = result.warnings.find((entry) => entry.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED");
        if (excess > 0 && c.rollover > 0) {
          expect(warning?.code).toBe("FORM_1099Q_ROTH_ROLLOVER_CAPPED");
          expect(warning?.message).toContain(formatWholeDollarLimit(annualLimit));
        } else {
          expect(result.warnings.map((entry) => entry.code)).not.toContain("FORM_1099Q_ROTH_ROLLOVER_CAPPED");
        }
      },
    });
  });

  it("caps rollovers by earned income, supports IRC 219(c) spousal compensation, and honors explicit beneficiary overrides", () => {
    const qForm = (
      gross: number,
      earnings: number,
      rollover: number,
      extra?: Partial<NonNullable<TaxReturnInputDraft["form1099Qs"]>[number]>,
    ) => ({
      box1GrossDistributionCents: gross,
      box2EarningsCents: earnings,
      box3BasisCents: gross - earnings,
      rothRolloverCents: rollover,
      ...extra,
    });

    const zeroWages = calculateReturn({ ...baseReturn(2025, "single", 0), form1099Qs: [qForm(d(7_000), d(3_000), d(7_000))] });
    expect(zeroWages.invariants).toEqual([]);
    expect(zeroWages.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(0);
    expect(zeroWages.federal.form1099Q?.forms[0]?.taxableEarningsCents).toBe(d(3_000));
    expect(zeroWages.federal.otherIncomeCents).toBe(d(3_000));
    expect(zeroWages.federal.otherTaxesCents).toBe(d(300));
    expect(zeroWages.warnings.find((e) => e.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED")?.message).toContain(
      "$0.00 of beneficiary taxable compensation",
    );

    const partialWages = calculateReturn({
      ...baseReturn(2025, "single", d(4_000)),
      iraDeduction: { primary: { traditionalContributionCents: d(1_000) } },
      form1099Qs: [qForm(d(6_000), d(3_000), d(6_000))],
    });
    expect(partialWages.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(d(3_000));
    expect(partialWages.federal.form1099Q?.forms[0]?.taxableEarningsCents).toBe(d(1_500));
    expect(partialWages.federal.otherTaxesCents).toBe(d(150));

    const mfjSpousal = calculateReturn({
      ...baseReturn(2025, "mfj", d(10_000)),
      iraDeduction: { primary: { rothContributionCents: d(6_000) } },
      form1099Qs: [qForm(d(6_000), d(3_000), d(6_000), { owner: "spouse" })],
    });
    expect(mfjSpousal.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(d(4_000));
    expect(mfjSpousal.federal.otherTaxesCents).toBe(d(100));

    const childZeroComp = calculateReturn({
      ...baseReturn(2025, "single", d(80_000)),
      primaryAge: 55,
      form1099Qs: [qForm(d(8_000), d(4_000), d(8_000), { beneficiaryTaxableCompensationCents: 0, beneficiaryAge: 22 })],
    });
    expect(childZeroComp.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(0);
    expect(childZeroComp.federal.otherTaxesCents).toBe(d(400));

    const childYoungAge = calculateReturn({
      ...baseReturn(2025, "single", d(80_000)),
      primaryAge: 55,
      form1099Qs: [qForm(d(8_000), d(4_000), d(8_000), { beneficiaryTaxableCompensationCents: d(20_000), beneficiaryAge: 22 })],
    });
    expect(childYoungAge.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(d(7_000));
    expect(childYoungAge.federal.form1099Q?.forms[0]?.excessRothRolloverCents).toBe(d(1_000));
  });

  it("applies age 50+ catch-up limits in 2024 ($8,000), 2025 ($8,000), and 2026 ($8,600) consistently on Schedule 1 and 2", () => {
    for (const [taxYear, expectedCap] of [
      [2024, d(8_000)],
      [2025, d(8_000)],
      [2026, d(8_600)],
    ] as const) {
      const exact = calculateReturn({
        ...baseReturn(taxYear, "single", d(50_000)),
        primaryAge: 55,
        form1099Qs: [
          {
            box1GrossDistributionCents: expectedCap,
            box2EarningsCents: d(2_000),
            box3BasisCents: expectedCap - d(2_000),
            rothRolloverCents: expectedCap,
          },
        ],
      });
      expect(exact.invariants).toEqual([]);
      expect(exact.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(expectedCap);
      expect(exact.federal.otherTaxesCents).toBe(0);
      expect(exact.warnings.map((w) => w.code)).not.toContain("FORM_1099Q_ROTH_ROLLOVER_CAPPED");

      const over = calculateReturn({
        ...baseReturn(taxYear, "single", d(50_000)),
        primaryAge: 55,
        form1099Qs: [
          { box1GrossDistributionCents: d(10_000), box2EarningsCents: d(5_000), box3BasisCents: d(5_000), rothRolloverCents: d(10_000) },
        ],
      });
      const expectedTaxable = oracleProratedEarnings(d(5_000), d(10_000), expectedCap);
      expect(over.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(expectedCap);
      expect(over.federal.form1099Q?.forms[0]?.taxableEarningsCents).toBe(expectedTaxable);
      expect(over.federal.otherTaxesCents).toBe(oracleTenPercentTaxCents(expectedTaxable));
    }
  });

  it("enforces 15-year account age and 5-year contribution seasoning rules", () => {
    const unseasonedAccount = calculateReturn({
      ...baseReturn(2025, "single", d(50_000)),
      form1099Qs: [
        {
          box1GrossDistributionCents: d(5_000),
          box2EarningsCents: d(2_000),
          box3BasisCents: d(3_000),
          rothRolloverCents: d(5_000),
          accountMaintainedAtLeast15Years: false,
        },
      ],
    });
    expect(unseasonedAccount.invariants).toEqual([]);
    expect(unseasonedAccount.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(0);
    expect(unseasonedAccount.federal.otherTaxesCents).toBe(d(200));
    expect(unseasonedAccount.warnings.find((w) => w.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED")?.message).toContain("15 years");

    const partial5Year = calculateReturn({
      ...baseReturn(2025, "single", d(50_000)),
      form1099Qs: [
        {
          box1GrossDistributionCents: d(6_000),
          box2EarningsCents: d(3_000),
          box3BasisCents: d(3_000),
          rothRolloverCents: d(6_000),
          unseasonedRolloverCents: d(2_000),
        },
      ],
    });
    expect(partial5Year.invariants).toEqual([]);
    expect(partial5Year.federal.form1099Q?.forms[0]?.eligibleRothRolloverCents).toBe(d(4_000));
    expect(partial5Year.federal.form1099Q?.forms[0]?.taxableEarningsCents).toBe(d(1_000));
    expect(partial5Year.federal.otherTaxesCents).toBe(d(100));
    expect(partial5Year.warnings.find((w) => w.code === "FORM_1099Q_ROTH_ROLLOVER_CAPPED")?.message).toContain("5 years");
  });

  it("property: compensation, age 50+ catch-up, and seasoning match independent statutory oracle", () => {
    runProperty({
      name: "form-1099q-comp-catchup-seasoning",
      runs: 120,
      baseSeed: 0x1099_529e,
      generate: (rng) => {
        const taxYear = rng.pick([2024, 2025, 2026] as const);
        const wages = rng.int(0, 15_000) * 100;
        const age = rng.int(20, 70);
        const gross = rng.int(1_000, 15_000) * 100;
        const earnings = rng.int(0, gross / 100) * 100;
        const rollover = rng.int(0, gross / 100) * 100;
        const iraContrib = rng.int(0, 9_000) * 100;
        const seasoned15 = rng.bool();
        const unseasoned = rng.int(0, rollover / 100) * 100;
        return { taxYear, wages, age, gross, earnings, rollover, iraContrib, seasoned15, unseasoned };
      },
      check: (c) => {
        const result = calculateReturn({
          ...baseReturn(c.taxYear, "single", c.wages),
          primaryAge: c.age,
          form1099Qs: [
            {
              box1GrossDistributionCents: c.gross,
              box2EarningsCents: c.earnings,
              box3BasisCents: c.gross - c.earnings,
              rothRolloverCents: c.rollover,
              beneficiaryIraContributionsCents: c.iraContrib,
              accountMaintainedAtLeast15Years: c.seasoned15,
              unseasonedRolloverCents: c.unseasoned,
            },
          ],
        });
        expect(result.invariants).toEqual([]);
        const statutoryCap = BASE_IRA_LIMIT_CENTS[c.taxYear] + (c.age >= 50 ? CATCH_UP_IRA_LIMIT_CENTS[c.taxYear] : 0);
        const availableAnnual = Math.max(0, Math.min(statutoryCap, c.wages) - c.iraContrib);
        const seasonedReq = c.seasoned15 ? Math.max(0, c.rollover - c.unseasoned) : 0;
        const eligible = Math.min(seasonedReq, availableAnnual, LIFETIME_LIMIT_CENTS);
        const taxable = oracleProratedEarnings(c.earnings, c.gross, Math.min(c.gross, eligible));
        const penalty = oracleTenPercentTaxCents(taxable);
        const form = result.federal.form1099Q?.forms[0];
        expect(form?.eligibleRothRolloverCents).toBe(eligible);
        expect(form?.excessRothRolloverCents).toBe(c.rollover - eligible);
        expect(form?.taxableEarningsCents).toBe(taxable);
        expect(form?.additionalTaxCents).toBe(penalty);
        expect(result.federal.otherTaxesCents).toBe(penalty);
      },
    });
  });
});
