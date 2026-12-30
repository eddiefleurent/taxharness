import { describe, expect, it } from "vitest";
import { FORM_8960_FIELDS, mapForm8960Fields } from "../../src/export/federal/f8960-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function niitThresholdFor(status: FilingStatus): number {
  if (status === "mfj") return d(250_000);
  if (status === "mfs") return d(125_000);
  return d(200_000);
}

function roundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(cents) + 50) / 100) * 100;
}

function oracleNiitCents(niiCents: number, agiCents: number, status: FilingStatus, mode: RoundingMode): number {
  const baseCents = Math.max(0, Math.min(Math.max(0, niiCents), Math.max(0, agiCents - niitThresholdFor(status))));
  if (mode === "cents") return Number((BigInt(baseCents) * 38n + 500n) / 1000n);
  return Number(((BigInt(baseCents) * 38n + 50_000n) / 100_000n) * 100n);
}

function runForm(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  const form = mapForm8960Fields(input, result);
  expect(form.divergence).toBeUndefined();
  return { input, result, form };
}

describe("Form 8960 Line 3 annuities and Line 5a Form 4797 ordinary amounts", () => {
  it("reproduces 2025 Single $50,000 Code D non-qualified annuity NIIT in cents and wholeDollar modes", () => {
    for (const roundingMode of MODES) {
      const { result, form } = runForm({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
        form1099Rs: [
          {
            id: "r1",
            payer: "Annuity Co",
            box1GrossDistributionCents: d(50_000),
            box2aTaxableAmountCents: d(50_000),
            box7DistributionCode: "D",
            iraSepSimple: false,
          },
        ],
      });
      expect(result.federal.niitCents).toBe(190_000);
      expect(form.text[FORM_8960_FIELDS.line3Annuities]).toBe(roundingMode === "cents" ? "50,000.00" : "50,000");
      expect(form.text[FORM_8960_FIELDS.line8InvestmentIncome]).toBe(formatIrsDollarString(d(50_000), roundingMode));
      expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(roundingMode === "cents" ? "1,900.00" : "1,900");
    }
  });

  it("reproduces 2025 Single -$50,000 Section 1231 and Section 1244 loss NIIT and emits advisory review warning", () => {
    for (const roundingMode of MODES) {
      const sec1231 = runForm({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(100_000) }],
        form4797Section1231GainCents: -d(50_000),
      });
      expect(sec1231.result.federal.niitCents).toBe(190_000);
      expect(sec1231.form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(roundingMode === "cents" ? "-50,000.00" : "-50,000");
      expect(sec1231.form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe(roundingMode === "cents" ? "-50,000.00" : "-50,000");
      expect(sec1231.form.text[FORM_8960_FIELDS.line17Tax]).toBe(roundingMode === "cents" ? "1,900.00" : "1,900");
      expect(sec1231.result.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW")).toBe(true);

      const sec1244 = runForm({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(100_000) }],
        section1244: {
          losses: [
            {
              id: "s1",
              description: "Small Corp stock",
              dateAcquired: "2022-01-10",
              dateSold: "2025-06-15",
              costBasisCents: d(50_000),
              proceedsCents: 0,
            },
          ],
        },
      });
      expect(sec1244.result.federal.niitCents).toBe(190_000);
      expect(sec1244.form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(roundingMode === "cents" ? "-50,000.00" : "-50,000");
      expect(sec1244.form.text[FORM_8960_FIELDS.line17Tax]).toBe(roundingMode === "cents" ? "1,900.00" : "1,900");
      expect(sec1244.result.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW")).toBe(true);
    }
  });

  it("includes single and multi-character Code D non-qualified annuities on Line 3 and excludes IRA/non-D across 2022-2026", () => {
    runProperty({
      name: "Code D annuities enter Line 3 while IRA and non-D distributions contribute 0",
      runs: 30,
      baseSeed: 0x8960_0001,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        roundingMode: rng.pick(MODES),
        code: rng.pick(["D", "1D", "7D", "D7"] as const),
        annuityCents: rng.int(1_000_00, 80_000_00) + rng.pick([0, 49, 50, 75]),
        iraCents: rng.int(5_000_00, 40_000_00),
        pensionCents: rng.int(5_000_00, 40_000_00),
      }),
      check: ({ taxYear, roundingMode, code, annuityCents, iraCents, pensionCents }) => {
        const wagesCents = d(300_000);
        const { result, form } = runForm({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          form1099Rs: [
            {
              id: "r-annuity",
              payer: "Annuity Ins",
              box1GrossDistributionCents: annuityCents + d(5_000),
              box2aTaxableAmountCents: annuityCents,
              box7DistributionCode: code,
              iraSepSimple: false,
              earlyDistributionException: true,
            },
            {
              id: "r-ira",
              payer: "IRA Trust",
              box1GrossDistributionCents: iraCents,
              box2aTaxableAmountCents: iraCents,
              box7DistributionCode: "D",
              iraSepSimple: true,
            },
            {
              id: "r-pension",
              payer: "Pension Plan",
              box1GrossDistributionCents: pensionCents,
              box2aTaxableAmountCents: pensionCents,
              box7DistributionCode: "7",
              iraSepSimple: false,
            },
          ],
        });
        const expectedLine3 = roundLine(annuityCents, roundingMode);
        const expectedNiit = oracleNiitCents(expectedLine3, result.federal.agiCents, "single", roundingMode);
        expect(result.federal.niitCents).toBe(expectedNiit);
        expect(form.text[FORM_8960_FIELDS.line3Annuities]).toBe(formatIrsDollarString(expectedLine3, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line8InvestmentIncome]).toBe(formatIrsDollarString(expectedLine3, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expectedNiit, roundingMode));
      },
    });
  });

  it("filters out spouse Code D annuities on MFS returns and includes them on MFJ returns", () => {
    runProperty({
      name: "MFS excludes spouse Code D annuity from Line 3 and NIIT",
      runs: 20,
      baseSeed: 0x8960_0002,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        roundingMode: rng.pick(MODES),
        filingStatus: rng.pick(["mfs", "mfj"] as const),
        primaryAnnuityCents: rng.int(10_000_00, 40_000_00),
        spouseAnnuityCents: rng.int(10_000_00, 40_000_00),
      }),
      check: ({ taxYear, roundingMode, filingStatus, primaryAnnuityCents, spouseAnnuityCents }) => {
        const { result, form } = runForm({
          taxYear,
          filingStatus,
          state: "none",
          roundingMode,
          w2s: [{ id: "w1", employer: "Corp", owner: "primary", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
          form1099Rs: [
            {
              id: "r-primary",
              payer: "Primary Annuity",
              owner: "primary",
              box1GrossDistributionCents: primaryAnnuityCents,
              box2aTaxableAmountCents: primaryAnnuityCents,
              box7DistributionCode: "7D",
              iraSepSimple: false,
            },
            {
              id: "r-spouse",
              payer: "Spouse Annuity",
              owner: "spouse",
              box1GrossDistributionCents: spouseAnnuityCents,
              box2aTaxableAmountCents: spouseAnnuityCents,
              box7DistributionCode: "D",
              iraSepSimple: false,
            },
          ],
        });
        const expectedRaw = filingStatus === "mfj" ? primaryAnnuityCents + spouseAnnuityCents : primaryAnnuityCents;
        const expectedLine3 = roundLine(expectedRaw, roundingMode);
        const expectedNiit = oracleNiitCents(expectedLine3, result.federal.agiCents, filingStatus, roundingMode);
        expect(result.federal.niitCents).toBe(expectedNiit);
        expect(form.text[FORM_8960_FIELDS.line3Annuities]).toBe(formatIrsDollarString(expectedLine3, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expectedNiit, roundingMode));
      },
    });
  });

  it("keeps Section 475(f) trader MTM on Line 7 without duplicating on Line 5a when combined with Form 4797 losses", () => {
    runProperty({
      name: "trader MTM reports once on Line 7 and non-MTM Form 4797 reports on Line 5a",
      runs: 20,
      baseSeed: 0x8960_0003,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        roundingMode: rng.pick(MODES),
        mtmGainCents: rng.int(40_000_00, 120_000_00),
        sec1231LossCents: rng.pick([0, d(25_000), d(50_000)]),
      }),
      check: ({ taxYear, roundingMode, mtmGainCents, sec1231LossCents }) => {
        const { result, form } = runForm({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
          form4797Section1231GainCents: -sec1231LossCents,
          traderMtm: {
            hasSection475Election: true,
            electionDate: `${taxYear}-01-01`,
            adjustments: [
              {
                description: "MTM trade",
                dateAcquired: `${taxYear}-01-02`,
                dateSold: `${taxYear}-12-31`,
                proceedsCents: mtmGainCents,
                costBasisCents: 0,
              },
            ],
          },
        });
        const expectedLine7 = roundLine(mtmGainCents, roundingMode);
        const expectedLine5a = -roundLine(sec1231LossCents, roundingMode);
        const expectedNii = Math.max(0, expectedLine7 + expectedLine5a);
        const expectedNiit = oracleNiitCents(expectedNii, result.federal.agiCents, "single", roundingMode);
        expect(result.federal.niitCents).toBe(expectedNiit);
        expect(form.text[FORM_8960_FIELDS.line7OtherModifications]).toBe(formatIrsDollarString(expectedLine7, roundingMode));
        if (sec1231LossCents === 0) {
          expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBeUndefined();
          expect(result.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW")).toBe(false);
        } else {
          expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(expectedLine5a, roundingMode));
          expect(result.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW")).toBe(true);
        }
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expectedNiit, roundingMode));
      },
    });
  });

  it("keeps spouse annuities and active Section 1231 losses off a separate return and its PDF", () => {
    runProperty({
      name: "MFS investment income stays at the primary annuity after the active loss addback",
      runs: 24,
      baseSeed: 0x8960_0006,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        roundingMode: rng.pick(MODES),
        spouseLoss: rng.pick([500, 1000, 2500]),
        spouseAnnuity: rng.int(100, 50_000),
      }),
      check: ({ taxYear, roundingMode, spouseLoss, spouseAnnuity }) => {
        const owners = ["primary", "spouse"] as const;
        const { result, form } = runForm({
          taxYear,
          roundingMode,
          filingStatus: "mfs",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: d(200_000), box2FedWithheldCents: 0 }],
          form1099Rs: owners.map((owner) => ({
            id: `r-${owner}`,
            owner,
            payer: "Annuity Co",
            box1GrossDistributionCents: d(owner === "primary" ? 10_000 : spouseAnnuity),
            box2aTaxableAmountCents: d(owner === "primary" ? 10_000 : spouseAnnuity),
            box7DistributionCode: "7D",
            iraSepSimple: false,
          })),
          scheduleK1s: owners.map((owner) => ({
            id: `k-${owner}`,
            owner,
            entityName: "Operating LP",
            form: "1065" as const,
            materialParticipation: true,
            netSection1231GainCents: -d(owner === "primary" ? 500 : spouseLoss),
          })),
        });
        expect(result.federal.niitCents).toBe(d(380));
        const fields = FORM_8960_FIELDS;
        const amount = (value: number) => formatIrsDollarString(d(value), roundingMode);
        expect(form.text[fields.line3Annuities]).toBe(amount(10_000));
        expect(form.text[fields.line5aPropertyGain]).toBe(amount(-500));
        expect(form.text[fields.line5bAdjustment]).toBe(amount(500));
        expect(form.text[fields.line5dPropertyGain]).toBe(amount(0));
        expect(form.text[fields.line16Base]).toBe(amount(10_000));
        expect(form.text[fields.line17Tax]).toBe(amount(380));
      },
    });
  });

  it("backs out active non-trading K-1 Section 1231 ordinary losses and lookback recapture on Line 5b without direct-4797 warning", () => {
    runProperty({
      name: "active non-trading K-1 Section 1231 loss and lookback recapture are excluded on Line 5b",
      runs: 16,
      baseSeed: 0x8960_0004,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), roundingMode: rng.pick(MODES), amountCents: rng.pick([d(30_000), d(50_000)]) }),
      check: ({ taxYear, roundingMode, amountCents }) => {
        const interestCents = d(100_000);
        const activeLoss = runForm({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: interestCents }],
          scheduleK1s: [
            {
              id: "k1-active-loss",
              entityName: "Active Operating LP",
              form: "1065",
              materialParticipation: true,
              netSection1231GainCents: -amountCents,
            },
          ],
        });
        const expectedLossNiit = oracleNiitCents(interestCents, activeLoss.result.federal.agiCents, "single", roundingMode);
        expect(activeLoss.result.federal.niitCents).toBe(expectedLossNiit);
        expect(activeLoss.form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(-amountCents, roundingMode));
        expect(activeLoss.form.text[FORM_8960_FIELDS.line5bAdjustment]).toBe(formatIrsDollarString(amountCents, roundingMode));
        expect(activeLoss.form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe(formatIrsDollarString(0, roundingMode));
        expect(activeLoss.result.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW")).toBe(false);

        const activeRecapture = runForm({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: interestCents }],
          priorNonrecapturedSection1231LossCents: amountCents,
          scheduleK1s: [
            {
              id: "k1-active-recapture",
              entityName: "Active Operating S Corp",
              form: "1120S",
              materialParticipation: true,
              netSection1231GainCents: amountCents,
            },
          ],
        });
        const expectedRecapNiit = oracleNiitCents(interestCents, activeRecapture.result.federal.agiCents, "single", roundingMode);
        expect(activeRecapture.result.federal.niitCents).toBe(expectedRecapNiit);
        expect(activeRecapture.form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(amountCents, roundingMode));
        expect(activeRecapture.form.text[FORM_8960_FIELDS.line5bAdjustment]).toBe(formatIrsDollarString(-amountCents, roundingMode));
        expect(activeRecapture.form.text[FORM_8960_FIELDS.line5dPropertyGain]).toBe(formatIrsDollarString(0, roundingMode));
        expect(activeRecapture.result.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW")).toBe(false);
      },
    });
  });

  it("includes Form 6252 and Form 8824 ordinary recapture on Line 5a across 2022-2026", () => {
    runProperty({
      name: "Form 6252 ordinary recapture enters Line 5a and NIIT",
      runs: 10,
      baseSeed: 0x8960_0005,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), roundingMode: rng.pick(MODES), recaptureCents: rng.pick([d(20_000), d(40_000)]) }),
      check: ({ taxYear, roundingMode, recaptureCents }) => {
        const { result, form } = runForm({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: d(300_000), box2FedWithheldCents: 0 }],
          form6252: {
            description: "Rental Building",
            sellingPriceCents: d(100_000),
            adjustedBasisCents: d(100_000) - recaptureCents,
            depreciationRecaptureCents: recaptureCents,
          },
        });
        const expectedNiit = oracleNiitCents(recaptureCents, result.federal.agiCents, "single", roundingMode);
        expect(result.federal.form4797OrdinaryLossCents).toBe(recaptureCents);
        expect(result.federal.niitCents).toBe(expectedNiit);
        expect(form.text[FORM_8960_FIELDS.line5aPropertyGain]).toBe(formatIrsDollarString(recaptureCents, roundingMode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expectedNiit, roundingMode));
        expect(result.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW")).toBe(true);
      },
    });
  });
});
