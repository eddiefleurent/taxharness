import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsFormKey, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { FORM_5329_FIELDS } from "../../src/export/federal/f5329-fields.js";
import { generateValidatedFilingPacket, packetReadiness } from "../../src/export/filing-pack.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { individualBreaksParamsFor } from "../../src/tax/core/individual-breaks-params.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const ALL_STATUSES: readonly FilingStatus[] = ["single", "hoh", "mfj", "mfs"];

const ROTH_PHASEOUT_ORACLE: Record<
  TaxYear,
  { limit: number; catchUp: number; single: [number, number]; mfj: [number, number]; mfs: [number, number] }
> = {
  2022: { limit: 600_000, catchUp: 100_000, single: [12_900_000, 14_400_000], mfj: [20_400_000, 21_400_000], mfs: [0, 1_000_000] },
  2023: { limit: 650_000, catchUp: 100_000, single: [13_800_000, 15_300_000], mfj: [21_800_000, 22_800_000], mfs: [0, 1_000_000] },
  2024: { limit: 700_000, catchUp: 100_000, single: [14_600_000, 16_100_000], mfj: [23_000_000, 24_000_000], mfs: [0, 1_000_000] },
  2025: { limit: 700_000, catchUp: 100_000, single: [15_000_000, 16_500_000], mfj: [23_600_000, 24_600_000], mfs: [0, 1_000_000] },
  2026: { limit: 750_000, catchUp: 110_000, single: [15_300_000, 16_800_000], mfj: [24_200_000, 25_200_000], mfs: [0, 1_000_000] },
};

function pub590AWorksheet22LimitCents(
  year: TaxYear,
  filingStatus: FilingStatus,
  mfsLivedApartAllYear: boolean,
  age50OrOlder: boolean,
  rothMagiCents: number,
): number {
  const row = ROTH_PHASEOUT_ORACLE[year];
  const maxLimit = row.limit + (age50OrOlder ? row.catchUp : 0);
  const [start, end] = filingStatus === "mfj" ? row.mfj : filingStatus === "mfs" && !mfsLivedApartAllYear ? row.mfs : row.single;
  if (rothMagiCents <= start) return maxLimit;
  if (rothMagiCents >= end) return 0;
  const span = BigInt(end - start);
  const remaining = BigInt(end - rothMagiCents);
  const rawCents = (BigInt(maxLimit) * remaining) / span;
  const roundedUpTenDollars = Number(((rawCents + 999n) / 1000n) * 1000n);
  return Math.min(maxLimit, Math.max(20_000, roundedUpTenDollars));
}

function oracleExcise6PctCents(baseCents: number, roundingMode: "cents" | "wholeDollar"): number {
  const base = BigInt(Math.max(0, baseCents));
  if (roundingMode === "wholeDollar") {
    const dollars = (base * 3n + 2500n) / 5000n;
    return Number(dollars * 100n);
  }
  return Number((base * 3n + 25n) / 50n);
}

function w2(id: string, owner: "primary" | "spouse", wagesCents: number) {
  return { id, owner, employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
}

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { taxYear: 2026, filingStatus: "single", roundingMode: "cents", state: "none", ...overrides };
}

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const REQUIRED_KEYS: readonly OfficialIrsFormKey[] = [
  "f1040",
  "f1040sb",
  "f1040sd",
  "f8949",
  "f1040s1",
  "f1040s2",
  "f1040s3",
  "f1116",
  "f2210",
  "f5329",
  "f8582",
  "f8889",
  "f8959",
  "f8960",
];
const HAS_TEMPLATES = REQUIRED_KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));

function loadTemplates(): OfficialIrsTemplates {
  return Object.fromEntries(REQUIRED_KEYS.map((key) => [key, new Uint8Array(readFileSync(resolve(FORMS_DIR, `${key}.pdf`)))]));
}

function parseCents(text: string | undefined): bigint {
  if (!text) return 0n;
  const neg = text.startsWith("-") || text.startsWith("(");
  const [whole = "0", frac = ""] = text.replace(/[-(),]/g, "").split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt(`${frac}00`.slice(0, 2));
  return neg ? -cents : cents;
}

describe("Roth IRA MAGI phaseout parameter tables (2022-2026)", () => {
  it("matches published IRS Pub 590-A / IRS Notice phaseout ranges across all years and filing statuses", () => {
    for (const year of ALL_YEARS) {
      const p = individualBreaksParamsFor(year).ira;
      const oracle = ROTH_PHASEOUT_ORACLE[year];
      expect(p.contributionLimitCents).toBe(oracle.limit);
      expect(p.catchUpLimitCents).toBe(oracle.catchUp);
      expect(p.byStatus.single.rothPhaseout).toEqual({ startCents: oracle.single[0], endCents: oracle.single[1] });
      expect(p.byStatus.hoh.rothPhaseout).toEqual({ startCents: oracle.single[0], endCents: oracle.single[1] });
      expect(p.byStatus.mfj.rothPhaseout).toEqual({ startCents: oracle.mfj[0], endCents: oracle.mfj[1] });
      expect(p.byStatus.mfs.rothPhaseout).toEqual({ startCents: oracle.mfs[0], endCents: oracle.mfs[1] });
    }
  });
});

describe("acceptance criteria: Roth MAGI phaseout and Form 5329 Parts III & IV", () => {
  it("absorbs a prior Roth excess without requiring a current contribution entry", () => {
    const result = calculateReturn(
      baseReturn({ w2s: [w2("w1", "primary", 5_000_000)], form5329: { primaryRothIraExcess: { priorYearExcessCents: 800_000 } } }),
    );
    expect(result.federal.form5329?.primary.partFour.line25AdditionalTaxCents).toBe(3_000);
  });
  it.each([
    [999_900, 20_000],
    [500_000, 250_000],
    [1_000_000, 0],
  ])("applies MFS phaseout at %i cents", (wages, limit) => {
    const result = calculateReturn(
      baseReturn({
        filingStatus: "mfs",
        mfsLivedApartAllYear: false,
        w2s: [w2("w1", "primary", wages)],
        iraDeduction: { primary: { rothContributionCents: 100_000 } },
      }),
    );
    expect(result.federal.individualBreaks?.iraDeduction?.primary.rothContributionLimitCents).toBe(limit);
  });
  it("2026 Single ($300k AGI, $7,500 Roth) detects full excess and adds $450 to Part IV, Schedule 2 Line 8, and totalTaxCents", () => {
    const base = calculateReturn(baseReturn({ taxYear: 2026, filingStatus: "single", w2s: [w2("w1", "primary", 300_000_00)] }));
    const withRothInput = TaxReturnInputSchema.parse(
      baseReturn({
        taxYear: 2026,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 300_000_00)],
        iraDeduction: { primary: { rothContributionCents: 7_500_00 } },
      }),
    );
    const withRoth = calculateReturn(withRothInput);
    expect(withRoth.invariants).toEqual([]);
    const ira = withRoth.federal.individualBreaks?.iraDeduction;
    if (!ira) throw new Error("Missing IRA result");
    expect(ira.primary.rothContributionLimitCents).toBe(0);
    expect(ira.primary.rothExcessContributionCents).toBe(7_500_00);
    expect(ira.excessContributionCents).toBe(7_500_00);
    expect(withRoth.federal.form5329?.primary.partFour.line23CurrentYearExcessCents).toBe(7_500_00);
    expect(withRoth.federal.form5329?.primary.partFour.line24TotalExcessCents).toBe(7_500_00);
    expect(withRoth.federal.form5329?.primary.partFour.line25AdditionalTaxCents).toBe(450_00);
    expect(withRoth.federal.form5329?.totalPartFourTaxCents).toBe(450_00);
    expect(withRoth.federal.totalTaxCents - base.federal.totalTaxCents).toBe(450_00);
    expect(mapSchedule2Fields(withRothInput, withRoth).text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]).toBe("450.00");
    const warning = withRoth.warnings.find((w) => w.code === "IRA_EXCESS_CONTRIBUTION");
    expect(warning?.message).toContain("Roth IRA MAGI phaseout");
    expect(warning?.message).toContain("$450.00");
  });

  it("2026 MFJ age 55/55 ($350k AGI, $17,200 Roth) detects full excess and adds $1,032 to Part IV, Schedule 2 Line 8, and totalTaxCents", () => {
    const base = calculateReturn(
      baseReturn({
        taxYear: 2026,
        filingStatus: "mfj",
        primaryAge: 55,
        spouseAge: 55,
        w2s: [w2("w1", "primary", 200_000_00), w2("w2", "spouse", 150_000_00)],
      }),
    );
    const withRothInput = TaxReturnInputSchema.parse(
      baseReturn({
        taxYear: 2026,
        filingStatus: "mfj",
        primaryAge: 55,
        spouseAge: 55,
        w2s: [w2("w1", "primary", 200_000_00), w2("w2", "spouse", 150_000_00)],
        iraDeduction: {
          primary: { rothContributionCents: 8_600_00, age50OrOlder: true },
          spouse: { rothContributionCents: 8_600_00, age50OrOlder: true },
        },
      }),
    );
    const withRoth = calculateReturn(withRothInput);
    expect(withRoth.invariants).toEqual([]);
    expect(withRoth.federal.form5329?.primary.partFour.line25AdditionalTaxCents).toBe(516_00);
    expect(withRoth.federal.form5329?.spouse?.partFour.line25AdditionalTaxCents).toBe(516_00);
    expect(withRoth.federal.form5329?.totalPartFourTaxCents).toBe(1_032_00);
    expect(withRoth.federal.totalTaxCents - base.federal.totalTaxCents).toBe(1_032_00);
    expect(mapSchedule2Fields(withRothInput, withRoth).text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]).toBe("1,032.00");
  });

  it("2025 Single ($200k AGI, $7,000 Roth) detects full excess and adds $420 to Part IV, Schedule 2 Line 8, and totalTaxCents", () => {
    const base = calculateReturn(baseReturn({ taxYear: 2025, filingStatus: "single", w2s: [w2("w1", "primary", 200_000_00)] }));
    const withRothInput = TaxReturnInputSchema.parse(
      baseReturn({
        taxYear: 2025,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 200_000_00)],
        iraDeduction: { primary: { rothContributionCents: 7_000_00 } },
      }),
    );
    const withRoth = calculateReturn(withRothInput);
    expect(withRoth.invariants).toEqual([]);
    expect(withRoth.federal.form5329?.totalPartFourTaxCents).toBe(420_00);
    expect(withRoth.federal.totalTaxCents - base.federal.totalTaxCents).toBe(420_00);
    expect(mapSchedule2Fields(withRothInput, withRoth).text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]).toBe("420.00");
  });

  it("2026 Single ($100k wages, $10,000 Traditional IRA) detects $2,500 excess and adds $150 to Part III, Schedule 2 Line 8, and totalTaxCents", () => {
    const base = calculateReturn(
      baseReturn({
        taxYear: 2026,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 100_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 7_500_00 } },
      }),
    );
    const excessInput = TaxReturnInputSchema.parse(
      baseReturn({
        taxYear: 2026,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 100_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 10_000_00 } },
      }),
    );
    const excess = calculateReturn(excessInput);
    expect(excess.invariants).toEqual([]);
    const ira = excess.federal.individualBreaks?.iraDeduction;
    if (!ira) throw new Error("Missing IRA result");
    expect(ira.primary.traditionalExcessContributionCents).toBe(2_500_00);
    expect(excess.federal.form5329?.primary.partThree.line15CurrentYearExcessCents).toBe(2_500_00);
    expect(excess.federal.form5329?.primary.partThree.line16TotalExcessCents).toBe(2_500_00);
    expect(excess.federal.form5329?.primary.partThree.line17AdditionalTaxCents).toBe(150_00);
    expect(excess.federal.form5329?.totalPartThreeTaxCents).toBe(150_00);
    expect(excess.federal.totalTaxCents - base.federal.totalTaxCents).toBe(150_00);
    expect(mapSchedule2Fields(excessInput, excess).text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]).toBe("150.00");
    const warning = excess.warnings.find((w) => w.code === "IRA_EXCESS_CONTRIBUTION");
    expect(warning?.message).toContain("statutory limit");
    expect(warning?.message).toContain("$150.00");
  });
});

describe("property: independent IRS Pub 590-A Worksheet 2-2 Roth MAGI phaseout oracle", () => {
  it("matches Pub 590-A Worksheet 2-2 across 2022-2026, all filing statuses, MFS lived apart, and Roth conversion exclusion", () => {
    runProperty({
      name: "roth-magi-phaseout-oracle",
      runs: 150,
      baseSeed: 408_5329,
      generate: (rng) => {
        const taxYear = rng.pick(ALL_YEARS);
        const filingStatus = rng.pick(ALL_STATUSES);
        const mfsLivedApartAllYear = filingStatus === "mfs" && rng.bool(0.4);
        const age50OrOlder = rng.bool();
        const row = ROTH_PHASEOUT_ORACLE[taxYear];
        const [start, end] = filingStatus === "mfj" ? row.mfj : filingStatus === "mfs" && !mfsLivedApartAllYear ? row.mfs : row.single;
        const wagesCents = Math.max(20_000_00, start - 5_000_00 + rng.int(0, Math.round((end - start + 15_000_00) / 100)) * 100);
        const rothConversionCents = rng.bool(0.3) ? rng.int(5_000, 40_000) * 100 : 0;
        const tradCents = rng.bool(0.25) ? rng.int(0, 3_000) * 100 : 0;
        const rothCents = rng.int(500, 9_500) * 100;
        return { taxYear, filingStatus, mfsLivedApartAllYear, age50OrOlder, wagesCents, rothConversionCents, tradCents, rothCents };
      },
      check: (c) => {
        const res = calculateReturn(
          baseReturn({
            taxYear: c.taxYear,
            filingStatus: c.filingStatus,
            mfsLivedApartAllYear: c.mfsLivedApartAllYear,
            primaryAge: c.age50OrOlder ? 55 : 35,
            w2s: [w2("w1", "primary", c.wagesCents)],
            form1099Rs:
              c.rothConversionCents > 0
                ? [
                    {
                      id: "conv1",
                      payer: "Custodian",
                      box1GrossDistributionCents: c.rothConversionCents,
                      box2aTaxableAmountCents: c.rothConversionCents,
                      box7DistributionCode: "7",
                      iraSepSimple: true,
                      isRothConversion: true,
                    },
                  ]
                : [],
            iraDeduction: {
              primary: {
                traditionalContributionCents: c.tradCents,
                rothContributionCents: c.rothCents,
                coveredByWorkplacePlan: true,
                age50OrOlder: c.age50OrOlder,
              },
            },
          }),
        );
        expect(res.invariants).toEqual([]);
        const ira = res.federal.individualBreaks?.iraDeduction;
        if (!ira) throw new Error("Missing IRA result");
        expect(ira.rothMagiCents).toBe(c.wagesCents);
        const expectedRothLimit = pub590AWorksheet22LimitCents(
          c.taxYear,
          c.filingStatus,
          c.mfsLivedApartAllYear,
          c.age50OrOlder,
          c.wagesCents,
        );
        const row = ROTH_PHASEOUT_ORACLE[c.taxYear];
        const annualCap = row.limit + (c.age50OrOlder ? row.catchUp : 0);
        const expectedTradExcess = Math.max(0, c.tradCents - annualCap);
        const tradCounted = Math.min(c.tradCents, annualCap);
        const remainingAnnualCap = Math.max(0, annualCap - tradCounted);
        const effectiveRothLimit = Math.min(expectedRothLimit, remainingAnnualCap);
        const expectedRothExcess = Math.max(0, c.rothCents - effectiveRothLimit);

        expect(ira.primary.rothContributionLimitCents).toBe(effectiveRothLimit);
        expect(ira.primary.traditionalExcessContributionCents).toBe(expectedTradExcess);
        expect(ira.primary.rothExcessContributionCents).toBe(expectedRothExcess);
        expect(res.federal.form5329?.totalPartThreeTaxCents ?? 0).toBe(oracleExcise6PctCents(expectedTradExcess, "cents"));
        expect(res.federal.form5329?.totalPartFourTaxCents ?? 0).toBe(oracleExcise6PctCents(expectedRothExcess, "cents"));
      },
    });
  });
});

describe("property: Form 5329 Parts III & IV carryover, year-end value cap, timely withdrawal, and rounding", () => {
  it("matches independent Form 5329 lines 9-17 and 18-25 oracle across cents and wholeDollar modes", () => {
    runProperty({
      name: "form-5329-parts-3-4-oracle",
      runs: 80,
      baseSeed: 5329_034,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        tradContrib: rng.int(0, 10_000) * 100,
        rothContrib: rng.int(0, 10_000) * 100,
        priorTrad: rng.int(0, 4_000) * 100,
        priorRoth: rng.int(0, 4_000) * 100,
        tradDist: rng.int(0, 2_000) * 100,
        rothDist: rng.int(0, 2_000) * 100,
        timelyTrad: rng.int(0, 1_500) * 100,
        timelyRoth: rng.int(0, 1_500) * 100,
        useTradCap: rng.bool(0.5),
        tradYearEndVal: rng.int(500, 12_000) * 100,
        useRothCap: rng.bool(0.5),
        rothYearEndVal: rng.int(500, 12_000) * 100,
      }),
      check: (c) => {
        const res = calculateReturn(
          baseReturn({
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: c.roundingMode,
            w2s: [w2("w1", "primary", 200_000_00)],
            iraDeduction: { primary: { traditionalContributionCents: c.tradContrib, rothContributionCents: c.rothContrib } },
            form5329: {
              primaryTraditionalIraExcess: {
                priorYearExcessCents: c.priorTrad,
                taxableDistributionsCents: c.tradDist,
                timelyWithdrawnExcessCents: c.timelyTrad,
                ...(c.useTradCap ? { yearEndTraditionalIraValueCents: c.tradYearEndVal } : {}),
              },
              primaryRothIraExcess: {
                priorYearExcessCents: c.priorRoth,
                rothDistributionsCents: c.rothDist,
                timelyWithdrawnExcessCents: c.timelyRoth,
                ...(c.useRothCap ? { yearEndRothIraValueCents: c.rothYearEndVal } : {}),
              },
            },
          }),
        );
        expect(res.invariants).toEqual([]);
        const p3 = res.federal.form5329?.primary.partThree;
        const p4 = res.federal.form5329?.primary.partFour;
        const annualCap = 7_000_00;
        const unusedTrad = Math.max(0, annualCap - c.tradContrib - c.rothContrib);
        const l13 = unusedTrad + c.tradDist;
        const l14 = Math.max(0, c.priorTrad - l13);
        const l15 = Math.max(0, Math.max(0, c.tradContrib - annualCap) - c.timelyTrad);
        const l16 = l14 + l15;
        const tradBase = c.useTradCap ? Math.min(l16, c.tradYearEndVal) : l16;
        expect(p3?.line16TotalExcessCents ?? 0).toBe(l16);
        expect(p3?.line17AdditionalTaxCents ?? 0).toBe(oracleExcise6PctCents(tradBase, c.roundingMode));

        const l22 = Math.max(0, c.priorRoth - c.rothDist);
        const l23 = Math.max(0, c.rothContrib - c.timelyRoth);
        const l24 = l22 + l23;
        const rothBase = c.useRothCap ? Math.min(l24, c.rothYearEndVal) : l24;
        expect(p4?.line24TotalExcessCents ?? 0).toBe(l24);
        expect(p4?.line25AdditionalTaxCents ?? 0).toBe(oracleExcise6PctCents(rothBase, c.roundingMode));
      },
    });
  });
});

describe("filing readiness, receipts, provenance, and transfer sheet integration", () => {
  it("lists Form 5329 and Schedule 2 Part II in readiness when unattached and exposes excise taxes in receipts, provenance, and transfer sheet", () => {
    const parsed = TaxReturnInputSchema.parse(
      baseReturn({
        taxYear: 2026,
        filingStatus: "single",
        w2s: [w2("w1", "primary", 300_000_00)],
        iraDeduction: { primary: { traditionalContributionCents: 9_000_00, rothContributionCents: 2_000_00 } },
      }),
    );
    const result = calculateReturn(parsed);
    expect(result.federal.form5329?.totalPartThreeTaxCents).toBe(90_00);
    expect(result.federal.form5329?.totalPartFourTaxCents).toBe(120_00);

    const readiness = filingReadiness(parsed, result);
    const readinessMessages = [...readiness.reasons, ...readiness.manualSteps].map((r) => r.message).join(" ");
    expect(readinessMessages).toContain("Form 5329");
    expect(readinessMessages).toContain("Schedule 2");

    const receipts = buildCalculationReceipts(parsed, result);
    const totalTaxReceipt = receipts.receipts.find((r) => r.id === "f1040.24");
    expect(totalTaxReceipt?.inputs.some((f) => f.factId === "f5329.traditional_ira_excise" && f.amountCents === 90_00)).toBe(true);
    expect(totalTaxReceipt?.inputs.some((f) => f.factId === "f5329.roth_ira_excise" && f.amountCents === 120_00)).toBe(true);

    const prov = buildReturnProvenance(parsed, result);
    expect(prov.federal.find((l) => l.line === "23")?.amountCents).toBeGreaterThanOrEqual(210_00);

    const sheet = buildFilingTransferSheet(result);
    expect(sheet.find((l) => l.form === "Form 5329" && l.line === "17 (Sch 2 L18)")?.amountCents).toBe(90_00);
    expect(sheet.find((l) => l.form === "Form 5329" && l.line === "25 (Sch 2 L18)")?.amountCents).toBe(120_00);
  });
});

describe.skipIf(!HAS_TEMPLATES)("Form 5329 Parts III & IV official IRS AcroForm export and runtime reconciliation", () => {
  let templates: OfficialIrsTemplates;
  beforeAll(() => {
    templates = loadTemplates();
  });

  it("fills Form 5329 Parts III & IV and Schedule 2 Line 8 with zero reconciliation divergence codes", async () => {
    for (const roundingMode of ROUNDING_MODES) {
      const parsed = TaxReturnInputSchema.parse(
        baseReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          w2s: [w2("w1", "primary", 200_000_00)],
          iraDeduction: { primary: { traditionalContributionCents: 9_000_00, rothContributionCents: 7_000_00 } },
          form5329: {
            primaryTraditionalIraExcess: { priorYearExcessCents: 1_000_00 },
            primaryRothIraExcess: { priorYearExcessCents: 500_00 },
          },
        }),
      );
      const result = calculateReturn(parsed);
      expect(result.invariants).toEqual([]);
      expect(result.federal.form5329?.totalPartThreeTaxCents).toBe(180_00);
      expect(result.federal.form5329?.totalPartFourTaxCents).toBe(450_00);

      const packet = await generateValidatedFilingPacket(result, { input: parsed, officialTemplates: templates });
      expect(packet.attachedForms).toContain("f5329");
      expect(packet.attachedForms).toContain("f1040s2");
      expect(packet.readiness.reasons.filter((r) => /DIVERGENCE|MISMATCH/.test(r.code))).toEqual([]);
      expect(packet.warnings.filter((w) => /missing AcroForm|expected PDF|diverge|mismatch/i.test(w))).toEqual([]);
      const ready = packetReadiness(parsed, result, packet);
      expect(ready.manualSteps.some((s) => s.code === "SCHEDULE_2_LINE_23")).toBe(false);

      const filled = await fillOfficialIrsForms(parsed, result, templates);
      if (!filled.forms.f5329 || !filled.forms.f1040s2) throw new Error("Missing excise forms");
      const f5329 = (await PDFDocument.load(filled.forms.f5329, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line9PriorYearExcess).getText())).toBe(1_000_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line15CurrentYearExcess).getText())).toBe(2_000_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line16TotalExcess).getText())).toBe(3_000_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line17AdditionalTax).getText())).toBe(180_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line18PriorYearExcess).getText())).toBe(500_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line23CurrentYearExcess).getText())).toBe(7_000_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line24TotalExcess).getText())).toBe(7_500_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line25AdditionalTax).getText())).toBe(450_00n);

      const s2 = (await PDFDocument.load(filled.forms.f1040s2, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      expect(parseCents(s2.getTextField(SCHEDULE_2_FIELDS.line8AdditionalRetirementTax).getText())).toBe(630_00n);
    }
  }, 15_000);
});

const TRAD_PHASEOUT_ORACLE: Record<TaxYear, { single: [number, number]; mfj: [number, number]; mfs: [number, number] }> = {
  2022: { single: [6_800_000, 7_800_000], mfj: [10_900_000, 12_900_000], mfs: [0, 1_000_000] },
  2023: { single: [7_300_000, 8_300_000], mfj: [11_600_000, 13_600_000], mfs: [0, 1_000_000] },
  2024: { single: [7_700_000, 8_700_000], mfj: [12_300_000, 14_300_000], mfs: [0, 1_000_000] },
  2025: { single: [7_900_000, 8_900_000], mfj: [12_600_000, 14_600_000], mfs: [0, 1_000_000] },
  2026: { single: [8_100_000, 9_100_000], mfj: [12_900_000, 14_900_000], mfs: [0, 1_000_000] },
};

function pub590APhaseoutCents(maxLimit: number, [start, end]: [number, number], magi: number): number {
  if (magi <= start) return maxLimit;
  if (magi >= end) return 0;
  const denom = BigInt(end - start) * 1000n;
  return Math.min(maxLimit, Math.max(20_000, Number(((BigInt(maxLimit) * BigInt(end - magi) + denom - 1n) / denom) * 1000n)));
}

const pickRange = (
  row: { single: [number, number]; mfj: [number, number]; mfs: [number, number] },
  status: FilingStatus,
  livedApart: boolean,
): [number, number] => (status === "mfj" ? row.mfj : status === "mfs" && !livedApart ? row.mfs : row.single);

describe("property: IRA MAGI Form 8815 bond deduplication and cross-form adoption benefits (2022-2026)", () => {
  it("deduplicates Form 8815 bond interest, preserves standalone manual add-back, and reconciles section 137 adoption benefits", () => {
    runProperty({
      name: "ira-magi-form-8815-and-adoption",
      runs: 200,
      baseSeed: 8815_137,
      generate: (rng) => {
        const taxYear = rng.pick(ALL_YEARS);
        const filingStatus = rng.pick(ALL_STATUSES);
        const mfsLivedApartAllYear = filingStatus === "mfs" && rng.bool(0.4);
        const hasForm8815 = rng.bool(0.7);
        const ownerAge24 = rng.bool(0.7);
        const targetRoth = rng.bool(0.5);
        const [start, end] = pickRange(
          targetRoth ? ROTH_PHASEOUT_ORACLE[taxYear] : TRAD_PHASEOUT_ORACLE[taxYear],
          filingStatus,
          mfsLivedApartAllYear,
        );
        const proceeds = hasForm8815 ? rng.int(2_000, 15_000) * 100 : 0;
        const interest = hasForm8815 ? (rng.bool(0.2) ? proceeds + rng.int(500, 3_000) * 100 : rng.int(1_000, proceeds / 100) * 100) : 0;
        const redeemed = Math.min(interest, proceeds);
        const manualBond = rng.pick([0, redeemed, Math.max(0, redeemed - 1_000_00), redeemed + rng.int(500, 4_000) * 100]);
        const ad = () => rng.pick([0, rng.int(1_000, 12_000) * 100]);
        const intIncome = interest + rng.int(0, 2_000) * 100;
        const wages = Math.max(15_000_00, start - intIncome - 8_000_00 + rng.int(0, Math.round((end - start + 12_000_00) / 100)) * 100);
        const cap = ROTH_PHASEOUT_ORACLE[taxYear].limit;
        const [trad, roth] = targetRoth ? [0, cap] : [cap, 0];
        return {
          taxYear,
          filingStatus,
          mfsLivedApartAllYear,
          hasForm8815,
          ownerAge24,
          proceeds,
          interest,
          manualBond,
          iraAd: ad(),
          f8815Ad: ad(),
          f8582Ad: ad(),
          intIncome,
          wages,
          trad,
          roth,
        };
      },
      check: (c) => {
        const includeF8815 = c.hasForm8815 || c.f8815Ad > 0;
        const res = calculateReturn(
          baseReturn({
            taxYear: c.taxYear,
            filingStatus: c.filingStatus,
            mfsLivedApartAllYear: c.mfsLivedApartAllYear,
            w2s: [w2("w1", "primary", c.wages)],
            form1099Ints: [{ id: "int1", payer: "Treasury", box1InterestCents: c.intIncome }],
            ...(includeF8815 && {
              form8815: {
                totalProceedsCents: c.proceeds,
                interestRedeemedCents: c.interest,
                qualifiedHigherEducationExpensesCents: c.proceeds,
                ownerAge24BeforeIssue: c.ownerAge24,
                excludedEmployerAdoptionBenefitsCents: c.f8815Ad,
              },
            }),
            ...(c.f8582Ad > 0 && { form8582MagiAdjustments: { excludedEmployerAdoptionBenefitsCents: c.f8582Ad } }),
            iraDeduction: {
              primary: { traditionalContributionCents: c.trad, rothContributionCents: c.roth, coveredByWorkplacePlan: true },
              excludedSavingsBondInterestCents: c.manualBond,
              excludedEmployerAdoptionBenefitsCents: c.iraAd,
            },
          }),
        );
        expect(res.invariants).toEqual([]);
        const ira = res.federal.individualBreaks?.iraDeduction;
        if (!ira) throw new Error("Missing IRA result");
        const redeemed = includeF8815 ? Math.min(c.interest, c.proceeds) : 0;
        const expectedMagi = c.wages + c.intIncome + Math.max(0, c.manualBond - redeemed) + Math.max(c.iraAd, c.f8815Ad, c.f8582Ad);
        const cap = ROTH_PHASEOUT_ORACLE[c.taxYear].limit;
        const tradLim = pub590APhaseoutCents(
          cap,
          pickRange(TRAD_PHASEOUT_ORACLE[c.taxYear], c.filingStatus, c.mfsLivedApartAllYear),
          expectedMagi,
        );
        const rothLim = Math.min(
          pub590APhaseoutCents(cap, pickRange(ROTH_PHASEOUT_ORACLE[c.taxYear], c.filingStatus, c.mfsLivedApartAllYear), expectedMagi),
          Math.max(0, cap - c.trad),
        );
        expect(ira.magiCents).toBe(expectedMagi);
        expect(ira.rothMagiCents).toBe(expectedMagi);
        expect(ira.primary.deductionCents).toBe(Math.min(c.trad, tradLim));
        expect(ira.primary.rothContributionLimitCents).toBe(rothLim);
        expect(res.federal.form5329?.totalPartFourTaxCents ?? 0).toBe(oracleExcise6PctCents(Math.max(0, c.roth - rothLim), "cents"));
      },
    });
  });
});
