import { describe, expect, it } from "vitest";
import { LA_IT540B_FIELDS } from "../../src/export/states/pynr-al-la-ok-field-maps.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { reconcileStateReadback } from "../../src/export/states/state-reconcile.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

type FlatRateYear = 2025 | 2026;

const LA_STD_SINGLE_CENTS: Record<FlatRateYear, number> = { 2025: 1_250_000, 2026: 1_283_800 };
const LA_RETIREMENT_CAP_CENTS: Record<FlatRateYear, number> = { 2025: 1_200_000, 2026: 1_232_400 };
const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const FLAT_YEARS: readonly FlatRateYear[] = [2025, 2026];

function roundHalfUp(num: bigint, den: bigint): number {
  return Number((num * 2n + den) / (2n * den));
}

function oracleStdDedCents(year: FlatRateYear, status: FilingStatus): number {
  const mult = status === "mfj" || status === "hoh" ? 2 : 1;
  return LA_STD_SINGLE_CENTS[year] * mult;
}

function oracleProrate(amountCents: number, numCents: number, denCents: number): number {
  if (amountCents <= 0 || numCents <= 0 || denCents <= 0) return 0;
  if (numCents >= denCents) return amountCents;
  return roundHalfUp(BigInt(amountCents) * BigInt(numCents), BigInt(denCents));
}

function oracleFlatTax(taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  return roundHalfUp(BigInt(taxableCents) * 3n, 100n);
}

function lineAmount(lines: readonly { line: string; amountCents: number }[], line: string): number | undefined {
  return lines.find((row) => row.line === line)?.amountCents;
}

function makeLaW2(employer: string, wagesCents: number): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id: "w-la",
    owner: "primary",
    employer,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    state: "LA",
    box16StateWagesCents: wagesCents,
    box17StateWithheldCents: 0,
  };
}

function make1099R(
  id: string,
  owner: "primary" | "spouse",
  taxableCents: number,
  state?: "LA" | "TX",
): NonNullable<TaxReturnInputDraft["form1099Rs"]>[number] {
  return {
    id,
    owner,
    payer: "Retirement Trust",
    box1GrossDistributionCents: taxableCents,
    box2aTaxableAmountCents: taxableCents,
    box4FedWithheldCents: 0,
    box7DistributionCode: "7",
    iraSepSimple: false,
    ...(state ? { state } : {}),
  };
}

describe("LA Form IT-540B unbundled age-65 retirement exemption (4 U.S.C. 114, La. R.S. 47:44.1, 47:294)", () => {
  it("grants $0 retirement exemption to age-65+ nonresidents and prorates only the standard deduction across TY2025-2026 and all filing statuses", () => {
    runProperty({
      name: "LA_IT540B_NONRESIDENT_NO_RETIREMENT_EXEMPTION",
      runs: 48,
      baseSeed: 0x4c41_6501,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(FLAT_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const laWagesCents = rng.int(25_000, 120_000) * 100;
        const primaryPensionCents = rng.int(10_000, 50_000) * 100;
        const spousePensionCents = filingStatus === "mfj" ? rng.int(10_000, 40_000) * 100 : 0;
        const taggedOutOfState = rng.bool(0.5);
        return { taxYear, filingStatus, laWagesCents, primaryPensionCents, spousePensionCents, taggedOutOfState };
      },
      check: ({ taxYear, filingStatus, laWagesCents, primaryPensionCents, spousePensionCents, taggedOutOfState }) => {
        const form1099Rs = [
          make1099R("r-p", "primary", primaryPensionCents, taggedOutOfState ? "TX" : undefined),
          ...(spousePensionCents > 0 ? [make1099R("r-s", "spouse", spousePensionCents, taggedOutOfState ? "TX" : undefined)] : []),
        ];
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "TX",
          roundingMode: "cents",
          primaryAge: 67,
          ...(filingStatus === "mfj" ? { spouseAge: 66 } : {}),
          w2s: [
            {
              id: "w-la",
              owner: "primary",
              employer: "Bayou Employer",
              box1WagesCents: laWagesCents,
              box2FedWithheldCents: 0,
              state: "LA",
              box16StateWagesCents: laWagesCents,
              box17StateWithheldCents: 0,
            },
          ],
          form1099Rs,
          partYearStates: [
            { state: "TX", residency: "full_year" },
            { state: "LA", residency: "nonresident", stateSourceIncomeCents: laWagesCents },
          ],
        };
        const result = calculateReturn(draft);
        const laRow = result.stateReturns?.find((r) => r.code === "LA");
        expect(laRow?.formName).toBe("Form IT-540B");
        if (!laRow) return;

        const worldwideAgiCents = laWagesCents + primaryPensionCents + spousePensionCents;
        const expectedProratedStdCents = oracleProrate(oracleStdDedCents(taxYear, filingStatus), laWagesCents, worldwideAgiCents);
        const expectedTaxableCents = Math.max(0, laWagesCents - expectedProratedStdCents);
        const expectedTaxCents = oracleFlatTax(expectedTaxableCents);

        expect(lineAmount(laRow.lines, "1")).toBe(laWagesCents);
        expect(lineAmount(laRow.lines, "3")).toBe(expectedProratedStdCents);
        expect(laRow.taxableIncomeCents).toBe(expectedTaxableCents);
        expect(laRow.totalTaxCents).toBe(expectedTaxCents);
        expect(laRow.warnings.some((w) => w.code === "LA_PUBLIC_PENSION_REVIEW")).toBe(false);
        expect(laRow.warnings.some((w) => w.code === "LA_PART_YEAR_RETIREMENT_EXEMPTION_REVIEW")).toBe(false);
      },
    });
  });

  it("applies unprorated age-65 retirement exemption only to LA-tagged 1099-Rs for part-year residents across TY2025-2026 and all filing statuses", () => {
    runProperty({
      name: "LA_IT540B_PART_YEAR_UNPRORATED_RETIREMENT_EXEMPTION",
      runs: 48,
      baseSeed: 0x4c41_6502,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(FLAT_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const laWagesCents = rng.int(20_000, 90_000) * 100;
        const primaryLaPensionCents = rng.int(4_000, 25_000) * 100;
        const primaryTxPensionCents = rng.int(5_000, 30_000) * 100;
        const spouseLaPensionCents = filingStatus === "mfj" ? rng.int(0, 20_000) * 100 : 0;
        const spouseTxPensionCents = filingStatus === "mfj" ? rng.int(5_000, 20_000) * 100 : 0;
        return {
          taxYear,
          filingStatus,
          laWagesCents,
          primaryLaPensionCents,
          primaryTxPensionCents,
          spouseLaPensionCents,
          spouseTxPensionCents,
        };
      },
      check: ({
        taxYear,
        filingStatus,
        laWagesCents,
        primaryLaPensionCents,
        primaryTxPensionCents,
        spouseLaPensionCents,
        spouseTxPensionCents,
      }) => {
        const rawLaSourceCents = laWagesCents + primaryLaPensionCents + spouseLaPensionCents;
        const form1099Rs = [
          make1099R("r-p-la", "primary", primaryLaPensionCents, "LA"),
          make1099R("r-p-tx", "primary", primaryTxPensionCents, "TX"),
          ...(spouseLaPensionCents > 0 ? [make1099R("r-s-la", "spouse", spouseLaPensionCents, "LA")] : []),
          ...(spouseTxPensionCents > 0 ? [make1099R("r-s-tx", "spouse", spouseTxPensionCents, "TX")] : []),
        ];
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "LA",
          roundingMode: "cents",
          primaryAge: 68,
          ...(filingStatus === "mfj" ? { spouseAge: 66 } : {}),
          w2s: [
            {
              id: "w-la",
              owner: "primary",
              employer: "Pelican Corp",
              box1WagesCents: laWagesCents,
              box2FedWithheldCents: 0,
              state: "LA",
              box16StateWagesCents: laWagesCents,
              box17StateWithheldCents: 0,
            },
          ],
          form1099Rs,
          partYearStates: [
            { state: "LA", residency: "part_year", stateSourceIncomeCents: rawLaSourceCents },
            { state: "TX", residency: "part_year", stateSourceIncomeCents: primaryTxPensionCents + spouseTxPensionCents },
          ],
        };
        const result = calculateReturn(draft);
        const laRow = result.stateReturns?.find((r) => r.code === "LA");
        expect(laRow?.formName).toBe("Form IT-540B");
        if (!laRow) return;

        const capCents = LA_RETIREMENT_CAP_CENTS[taxYear];
        const expectedExemptionCents = Math.min(
          rawLaSourceCents,
          Math.min(primaryLaPensionCents, capCents) + (filingStatus === "mfj" ? Math.min(spouseLaPensionCents, capCents) : 0),
        );
        const expectedAdjustedLaAgiCents = Math.max(0, rawLaSourceCents - expectedExemptionCents);
        const worldwideAgiCents = rawLaSourceCents + primaryTxPensionCents + spouseTxPensionCents;
        const expectedProratedStdCents = oracleProrate(
          oracleStdDedCents(taxYear, filingStatus),
          expectedAdjustedLaAgiCents,
          worldwideAgiCents,
        );
        const expectedTaxableCents = Math.max(0, expectedAdjustedLaAgiCents - expectedProratedStdCents);
        const expectedTaxCents = oracleFlatTax(expectedTaxableCents);
        const expectedHitCap = primaryLaPensionCents > capCents || (filingStatus === "mfj" && spouseLaPensionCents > capCents);

        expect(lineAmount(laRow.lines, "1")).toBe(expectedAdjustedLaAgiCents);
        expect(lineAmount(laRow.lines, "3")).toBe(expectedProratedStdCents);
        expect(laRow.taxableIncomeCents).toBe(expectedTaxableCents);
        expect(laRow.totalTaxCents).toBe(expectedTaxCents);
        expect(laRow.warnings.some((w) => w.code === "LA_PART_YEAR_RETIREMENT_EXEMPTION_REVIEW")).toBe(false);
        expect(laRow.warnings.some((w) => w.code === "LA_PUBLIC_PENSION_REVIEW")).toBe(expectedHitCap && expectedExemptionCents > 0);
      },
    });
  });

  it("caps mixed-age MFJ part-year retirement exemption to only the age-65+ spouse", () => {
    for (const taxYear of FLAT_YEARS) {
      const capCents = LA_RETIREMENT_CAP_CENTS[taxYear];
      for (const [primaryAge, spouseAge] of [
        [67, 60],
        [60, 67],
      ] as const) {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "mfj",
          state: "LA",
          roundingMode: "cents",
          primaryAge,
          spouseAge,
          w2s: [
            {
              id: "w-la",
              owner: "primary",
              employer: "Delta Co",
              box1WagesCents: 6_000_000,
              box2FedWithheldCents: 0,
              state: "LA",
              box16StateWagesCents: 6_000_000,
              box17StateWithheldCents: 0,
            },
          ],
          form1099Rs: [make1099R("r-p", "primary", 2_000_000, "LA"), make1099R("r-s", "spouse", 2_000_000, "LA")],
          partYearStates: [
            { state: "LA", residency: "part_year", stateSourceIncomeCents: 10_000_000 },
            { state: "TX", residency: "part_year", stateSourceIncomeCents: 0 },
          ],
        };
        const result = calculateReturn(draft);
        const laRow = result.stateReturns?.find((r) => r.code === "LA");
        if (!laRow) throw new Error("Missing LA row");

        const expectedAdjustedLaAgi = 10_000_000 - capCents;
        const expectedProratedStd = oracleProrate(oracleStdDedCents(taxYear, "mfj"), expectedAdjustedLaAgi, 10_000_000);
        const expectedTaxable = Math.max(0, expectedAdjustedLaAgi - expectedProratedStd);
        expect(lineAmount(laRow.lines, "1")).toBe(expectedAdjustedLaAgi);
        expect(lineAmount(laRow.lines, "3")).toBe(expectedProratedStd);
        expect(laRow.taxableIncomeCents).toBe(expectedTaxable);
        expect(laRow.totalTaxCents).toBe(oracleFlatTax(expectedTaxable));
      }
    }
  });

  it("clamps adjusted LA AGI, deduction, and taxable income at zero when LA-tagged retirement exceeds raw LA-source income", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "LA",
      roundingMode: "cents",
      primaryAge: 68,
      w2s: [
        {
          id: "w-tx",
          owner: "primary",
          employer: "Lone Star",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 0,
          state: "TX",
          box16StateWagesCents: 5_000_000,
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [make1099R("r-la", "primary", 1_500_000, "LA")],
      partYearStates: [
        { state: "LA", residency: "part_year", stateSourceIncomeCents: 800_000 },
        { state: "TX", residency: "part_year", stateSourceIncomeCents: 5_700_000 },
      ],
    };
    const result = calculateReturn(draft);
    const laRow = result.stateReturns?.find((r) => r.code === "LA");
    if (!laRow) throw new Error("Missing LA row");

    expect(lineAmount(laRow.lines, "1")).toBe(0);
    expect(lineAmount(laRow.lines, "3")).toBe(0);
    expect(laRow.taxableIncomeCents).toBe(0);
    expect(laRow.totalTaxCents).toBe(0);
  });

  it("preserves explicit apportionmentRatio without stateSourceIncomeCents, keeps retirement out of LASTDED, and emits advisory warning for untagged 1099-Rs", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "LA",
      roundingMode: "cents",
      primaryAge: 68,
      w2s: [
        {
          id: "w-1",
          owner: "primary",
          employer: "Gulf Co",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 0,
          state: "LA",
          box16StateWagesCents: 4_000_000,
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [make1099R("r-untagged", "primary", 2_000_000)],
      partYearStates: [
        { state: "LA", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      ],
    };
    const result = calculateReturn(draft);
    const laRow = result.stateReturns?.find((r) => r.code === "LA");
    if (!laRow) throw new Error("Missing LA row");

    expect(lineAmount(laRow.lines, "1")).toBe(5_000_000);
    expect(lineAmount(laRow.lines, "3")).toBe(625_000);
    expect(laRow.taxableIncomeCents).toBe(4_375_000);
    expect(laRow.totalTaxCents).toBe(131_250);
    expect(laRow.warnings.some((w) => w.code === "LA_PART_YEAR_RETIREMENT_EXEMPTION_REVIEW")).toBe(true);
    expect(laRow.warnings.some((w) => w.code === "LA_PUBLIC_PENSION_REVIEW")).toBe(false);

    const plan = planStatePdfExports(draft, result).find((p) => p.code === "LA");
    if (!plan?.specs[0]) throw new Error("Missing LA export plan");
    const mapped = plan.specs[0].mapFields(draft, plan.stateReturn, result, plan.residency);
    expect(mapped.text[LA_IT540B_FIELDS.laAgi]).toBe("50000");
    expect(mapped.text[LA_IT540B_FIELDS.standardDeduction]).toBe("6250");
    expect(mapped.text[LA_IT540B_FIELDS.taxableIncome]).toBe("43750");
    reconcileStateReadback(plan.specs[0], mapped, draft, plan.stateReturn, result, plan.residency);
  });

  it("exports TY2025-2026 age-65+ nonresident and part-year LA IT-540B LASTDED without retirement exemption and reconciles LAAGI - LASTDED = LANETINC", () => {
    for (const taxYear of FLAT_YEARS) {
      for (const residency of ["nonresident", "part_year"] as const) {
        const laWages = 5_000_000;
        const laRet = residency === "part_year" ? 2_000_000 : 0;
        const txRet = residency === "part_year" ? 3_000_000 : 5_000_000;
        const rawSource = laWages + laRet;
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: residency === "part_year" ? "LA" : "TX",
          roundingMode: "cents",
          primaryAge: 67,
          w2s: [
            {
              id: "w-la",
              owner: "primary",
              employer: "Pelican Corp",
              box1WagesCents: laWages,
              box2FedWithheldCents: 0,
              state: "LA",
              box16StateWagesCents: laWages,
              box17StateWithheldCents: 0,
            },
          ],
          form1099Rs: [...(laRet > 0 ? [make1099R("r-la", "primary", laRet, "LA")] : []), make1099R("r-tx", "primary", txRet, "TX")],
          partYearStates: [
            { state: "LA", residency, stateSourceIncomeCents: rawSource },
            {
              state: "TX",
              residency: residency === "part_year" ? "part_year" : "full_year",
              ...(residency === "part_year" ? { stateSourceIncomeCents: txRet } : {}),
            },
          ],
        };
        const res = calculateReturn(draft);
        const plan = planStatePdfExports(draft, res).find((p) => p.code === "LA");
        if (!plan?.specs[0]) throw new Error("Missing LA IT-540B plan");
        const mapped = plan.specs[0].mapFields(draft, plan.stateReturn, res, plan.residency);
        const adjLaAgi = rawSource - (residency === "part_year" ? Math.min(laRet, LA_RETIREMENT_CAP_CENTS[taxYear]) : 0);
        const expectedStd = oracleProrate(oracleStdDedCents(taxYear, "single"), adjLaAgi, laWages + laRet + txRet);
        const laAgiField = Number.parseInt(mapped.text[LA_IT540B_FIELDS.laAgi] ?? "NaN", 10);
        const stdField = Number.parseInt(mapped.text[LA_IT540B_FIELDS.standardDeduction] ?? "NaN", 10);
        const netField = Number.parseInt(mapped.text[LA_IT540B_FIELDS.taxableIncome] ?? "NaN", 10);
        expect(laAgiField).toBe(Math.round(adjLaAgi / 100));
        expect(stdField).toBe(Math.round(expectedStd / 100));
        expect(Math.abs(laAgiField - stdField - netField)).toBeLessThanOrEqual(1);
        reconcileStateReadback(plan.specs[0], mapped, draft, plan.stateReturn, res, plan.residency);
      }
    }
  });

  it("keeps full-year resident Form IT-540 age-65 retirement exemption unchanged for TY2025-2026", () => {
    for (const taxYear of FLAT_YEARS) {
      for (const filingStatus of ["single", "mfj"] as const) {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "LA",
          roundingMode: "cents",
          primaryAge: 68,
          ...(filingStatus === "mfj" ? { spouseAge: 66 } : {}),
          w2s: [
            {
              id: "w-la",
              owner: "primary",
              employer: "Cajun Co",
              box1WagesCents: 6_000_000,
              box2FedWithheldCents: 0,
              state: "LA",
              box16StateWagesCents: 6_000_000,
              box17StateWithheldCents: 0,
            },
          ],
          form1099Rs: [
            make1099R("r-p", "primary", 2_000_000, "LA"),
            ...(filingStatus === "mfj" ? [make1099R("r-s", "spouse", 2_000_000, "LA")] : []),
          ],
        };
        const result = calculateReturn(draft);
        const totalIncome = 6_000_000 + (filingStatus === "mfj" ? 4_000_000 : 2_000_000);
        const expectedRetExemption = LA_RETIREMENT_CAP_CENTS[taxYear] * (filingStatus === "mfj" ? 2 : 1);
        const expectedLine3 = oracleStdDedCents(taxYear, filingStatus) + expectedRetExemption;
        const expectedTaxable = Math.max(0, totalIncome - expectedLine3);

        expect(result.state.formName).toBe("Louisiana IT-540");
        expect(lineAmount(result.state.lines, "3")).toBe(expectedLine3);
        expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(result.state.totalTaxCents).toBe(oracleFlatTax(expectedTaxable));
        expect(result.state.warnings.some((w) => w.code === "LA_PUBLIC_PENSION_REVIEW")).toBe(true);
      }
    }
  });

  it("excludes LA-tagged taxable Roth conversions from the part-year IT-540B age-65 retirement exemption", () => {
    const laWages = 5_000_000;
    const rothConversion = 2_000_000;
    const rawSource = laWages + rothConversion;
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "LA",
      roundingMode: "cents",
      primaryAge: 68,
      w2s: [makeLaW2("Pelican Corp", laWages)],
      form1099Rs: [{ ...make1099R("r-roth", "primary", rothConversion, "LA"), iraSepSimple: true, isRothConversion: true }],
      partYearStates: [
        { state: "LA", residency: "part_year", stateSourceIncomeCents: rawSource },
        { state: "TX", residency: "part_year", stateSourceIncomeCents: 0 },
      ],
    };
    const result = calculateReturn(draft);
    const laRow = result.stateReturns?.find((r) => r.code === "LA");
    if (!laRow) throw new Error("Missing LA row");
    const expectedStd = oracleStdDedCents(2025, "single");
    const expectedTaxable = rawSource - expectedStd;
    expect(lineAmount(laRow.lines, "1")).toBe(rawSource);
    expect(lineAmount(laRow.lines, "3")).toBe(expectedStd);
    expect(laRow.taxableIncomeCents).toBe(expectedTaxable);
    expect(laRow.totalTaxCents).toBe(oracleFlatTax(expectedTaxable));
    expect(laRow.warnings.some((w) => w.code === "LA_PUBLIC_PENSION_REVIEW")).toBe(false);
    expect(laRow.warnings.some((w) => w.code === "LA_PART_YEAR_RETIREMENT_EXEMPTION_REVIEW")).toBe(false);
  });

  it("includes LA retirement income from additionalStates and warns when LA secondary allocation lacks incomeCents", () => {
    const laWages = 5_000_000;
    const txPension = 1_000_000;
    const laSecondaryPension = 2_000_000;
    const allocatedDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "LA",
      roundingMode: "cents",
      primaryAge: 68,
      w2s: [makeLaW2("Pelican Corp", laWages)],
      form1099Rs: [
        {
          ...make1099R("r-multi", "primary", txPension + laSecondaryPension, "TX"),
          additionalStates: [{ state: "LA", withheldCents: 0, incomeCents: laSecondaryPension }],
        },
      ],
      partYearStates: [
        { state: "LA", residency: "part_year", stateSourceIncomeCents: laWages + laSecondaryPension },
        { state: "TX", residency: "part_year", stateSourceIncomeCents: txPension },
      ],
    };
    const allocatedLa = calculateReturn(allocatedDraft).stateReturns?.find((r) => r.code === "LA");
    if (!allocatedLa) throw new Error("Missing LA row");
    const adjustedLaAgi = laWages + laSecondaryPension - LA_RETIREMENT_CAP_CENTS[2025];
    const expectedStd = oracleProrate(oracleStdDedCents(2025, "single"), adjustedLaAgi, laWages + txPension + laSecondaryPension);
    const expectedTaxable = adjustedLaAgi - expectedStd;
    expect(lineAmount(allocatedLa.lines, "1")).toBe(adjustedLaAgi);
    expect(lineAmount(allocatedLa.lines, "3")).toBe(expectedStd);
    expect(allocatedLa.taxableIncomeCents).toBe(expectedTaxable);
    expect(allocatedLa.totalTaxCents).toBe(oracleFlatTax(expectedTaxable));
    expect(allocatedLa.warnings.some((w) => w.code === "LA_PUBLIC_PENSION_REVIEW")).toBe(true);
    expect(allocatedLa.warnings.some((w) => w.code === "LA_PART_YEAR_RETIREMENT_EXEMPTION_REVIEW")).toBe(false);

    const unallocatedDraft: TaxReturnInputDraft = {
      ...allocatedDraft,
      form1099Rs: [
        { ...make1099R("r-multi", "primary", txPension + laSecondaryPension, "TX"), additionalStates: [{ state: "LA", withheldCents: 0 }] },
      ],
    };
    const unallocatedLa = calculateReturn(unallocatedDraft).stateReturns?.find((r) => r.code === "LA");
    if (!unallocatedLa) throw new Error("Missing LA row");
    expect(lineAmount(unallocatedLa.lines, "1")).toBe(laWages + laSecondaryPension);
    expect(unallocatedLa.warnings.some((w) => w.code === "LA_PART_YEAR_RETIREMENT_EXEMPTION_REVIEW")).toBe(true);
    expect(unallocatedLa.warnings.some((w) => w.code === "LA_PUBLIC_PENSION_REVIEW")).toBe(false);
  });

  it("produces identical tax and Form IT-540B line 3 ratio for equivalent stateSourceIncomeCents and apportionmentRatio override", () => {
    const build = (laEntry: { stateSourceIncomeCents: number } | { apportionmentRatio: number }): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "LA",
      roundingMode: "cents",
      primaryAge: 68,
      w2s: [makeLaW2("Gulf Co", 3_000_000)],
      form1099Rs: [make1099R("r-la", "primary", 2_000_000, "LA"), make1099R("r-tx", "primary", 5_000_000, "TX")],
      partYearStates: [
        { state: "LA", residency: "part_year", ...laEntry },
        { state: "TX", residency: "part_year", stateSourceIncomeCents: 5_000_000 },
      ],
    });
    const byAmountRes = calculateReturn(build({ stateSourceIncomeCents: 5_000_000 }));
    const byRatioDraft = build({ apportionmentRatio: 0.5 });
    const byRatioRes = calculateReturn(byRatioDraft);
    const byAmountLa = byAmountRes.stateReturns?.find((r) => r.code === "LA");
    const byRatioLa = byRatioRes.stateReturns?.find((r) => r.code === "LA");
    if (!byAmountLa || !byRatioLa) throw new Error("Missing LA row");
    expect(lineAmount(byAmountLa.lines, "1")).toBe(3_800_000);
    expect(lineAmount(byAmountLa.lines, "3")).toBe(475_000);
    expect(byAmountLa.taxableIncomeCents).toBe(3_325_000);
    expect(byAmountLa.totalTaxCents).toBe(99_750);
    expect(lineAmount(byRatioLa.lines, "1")).toBe(lineAmount(byAmountLa.lines, "1"));
    expect(lineAmount(byRatioLa.lines, "3")).toBe(lineAmount(byAmountLa.lines, "3"));
    expect(byRatioLa.taxableIncomeCents).toBe(byAmountLa.taxableIncomeCents);
    expect(byRatioLa.totalTaxCents).toBe(byAmountLa.totalTaxCents);
    const byRatioPlan = planStatePdfExports(byRatioDraft, byRatioRes).find((p) => p.code === "LA");
    if (!byRatioPlan?.specs[0]) throw new Error("Missing LA export plan");
    const mapped = byRatioPlan.specs[0].mapFields(byRatioDraft, byRatioPlan.stateReturn, byRatioRes, byRatioPlan.residency);
    expect(mapped.text[LA_IT540B_FIELDS.ratioWhole]).toBe("38");
    expect(mapped.text[LA_IT540B_FIELDS.ratioDecimal]).toBe("00");
    reconcileStateReadback(byRatioPlan.specs[0], mapped, byRatioDraft, byRatioPlan.stateReturn, byRatioRes, byRatioPlan.residency);
  });
});
