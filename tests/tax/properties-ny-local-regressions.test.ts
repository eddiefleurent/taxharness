import { describe, expect, it } from "vitest";
import { mapNyIt203Fields, NY_IT203_FIELDS, NY_IT203_LOCAL_FIELDS } from "../../src/export/states/ny-field-maps.js";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { buildStateLines } from "../../src/tax/provenance/line-provenance-state.js";

function w2(wagesDollars: number, extra: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {}) {
  return {
    id: "w-1",
    owner: "primary" as const,
    employer: "Synthetic NY Employer",
    state: "NY",
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box17StateWithheldCents: 0,
    ...extra,
  };
}

function runNy(overrides: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [],
    ...overrides,
  });
  const result = calculateReturn(input);
  const line = (num: string) => result.state.lines.find((row) => row.line === num)?.amountCents;
  return { input, result, line };
}

describe("NY local tax regressions", () => {
  it("property: NYC school fixed credit subtracts federally taxable IRA distributions when Box 2a is omitted", () => {
    const { result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(240_000)],
      form1099Rs: [
        {
          id: "r-1",
          payer: "IRA Custodian",
          box1GrossDistributionCents: d(30_000),
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    expect(line("69")).toBe(d(63));
  });

  it("property: Yonkers surcharge is 16.75% of post-OSTC net NYS tax for a full-year NY resident with NJ nonresident income", () => {
    const { result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(80_000, { box17StateWithheldCents: d(2_000) })],
      partYearStates: [
        { state: "NY", residency: "full_year", doubleTaxedIncomeCents: d(30_000) },
        { state: "NJ", residency: "nonresident", apportionmentRatio: 0.5, stateSourceIncomeCents: d(40_000) },
      ],
      nyLocalResidency: { yonkersFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    const nyRow = result.stateReturns?.find((row) => row.code === "NY");
    const ostcCents = nyRow?.otherStateTaxCreditCents ?? 0;
    expect(ostcCents).toBeGreaterThan(0);
    const preOstcBaseCents = Math.max(
      0,
      sumSafeCents([line("46") ?? 0, -(line("63") ?? 0), -(line("64") ?? 0), -(line("65") ?? 0), -(line("68") ?? 0)]),
    );
    const postOstcBaseCents = Math.max(0, sumSafeCents([preOstcBaseCents, -ostcCents]));
    const expectedYonkersCents = Math.floor((postOstcBaseCents * 1_675 + 500_000) / 1_000_000) * 100;
    const preOstcYonkersCents = Math.floor((preOstcBaseCents * 1_675 + 500_000) / 1_000_000) * 100;
    expect(expectedYonkersCents).toBeLessThan(preOstcYonkersCents);
    expect(line("55")).toBe(expectedYonkersCents);
    expect(line("58")).toBe(expectedYonkersCents);
    expect(result.state.refundCents - result.state.amountOwedCents).toBe((line("76") ?? 0) - result.state.totalTaxCents);
  });

  it("NYC local withholding is included in state payments provenance", () => {
    const { input, result, line } = runNy({
      filingStatus: "single",
      w2s: [w2(50_000, { box17StateWithheldCents: d(1_000), box19NycWithheldCents: d(2_000) })],
      nyLocalResidency: { nycFullYearResident: true },
    });
    expect(result.invariants).toEqual([]);
    expect(result.state.localWithholdingCents).toBe(d(2_000));
    const payments = buildStateLines(input, result).NY?.find((row) => row.line === "payments");
    expect(payments?.line).toBe("payments");
    expect(payments?.amountCents).toBe(sumSafeCents([result.state.totalTaxCents, result.state.refundCents, -result.state.amountOwedCents]));
    expect(payments?.amountCents).toBe(line("76"));
    expect(payments?.steps.at(-1)?.amountCents).toBe(payments?.amountCents);
    expect(payments?.steps.some((step) => step.id.includes("local-withholding"))).toBe(true);
  });

  it("property: Form IT-203 part-year Yonkers surcharge allocates worldwide base tax once", () => {
    const { result } = runNy({
      filingStatus: "single",
      w2s: [w2(200_000, { box16StateWagesCents: d(100_000) })],
      partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: d(100_000) }],
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
    });
    expect(result.invariants).toEqual([]);
    const ny = result.stateReturns?.find((row) => row.code === "NY");
    const line46 = ny?.lines.find((row) => row.line === "46")?.amountCents ?? 0;
    const yonkers = ny?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
    expect(line46).toBeGreaterThan(0);
    expect(yonkers).toBe(d(965));
    expect(yonkers).toBe(Math.round((line46 * 1_675) / 1_000_000) * 100);

    const override = runNy({
      filingStatus: "single",
      w2s: [w2(200_000, { box16StateWagesCents: d(100_000) })],
      partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: d(100_000) }],
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6, yonkersPartYearNetStateTaxCents: d(4_000) },
    });
    const nyOverride = override.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyOverride?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents).toBe(d(670));
  });

  it("property: part-year NY and Yonkers filer with CDCC and IT-112-R OSTC uses consistent pre-OSTC and post-OSTC base", () => {
    const baseInput: Partial<TaxReturnInputDraft> = {
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [
        w2(100_000, { id: "w-1", state: "NY", box16StateWagesCents: d(100_000) }),
        w2(100_000, { id: "w-2", state: "NJ", box16StateWagesCents: d(100_000) }),
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6, yonkersIncomePercentageBps: 2500 },
    };
    const noOstc = runNy({ ...baseInput, partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: d(120_000) }] });
    const withOstc = runNy({
      ...baseInput,
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: d(120_000) },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: d(100_000) },
      ],
    });
    expect(noOstc.result.invariants).toEqual([]);
    expect(withOstc.result.invariants).toEqual([]);
    const nyPre = noOstc.result.stateReturns?.find((row) => row.code === "NY");
    const nyPost = withOstc.result.stateReturns?.find((row) => row.code === "NY");
    const baseTax = nyPre?.lines.find((row) => row.line === "44")?.amountCents ?? 0;
    const preYonkers = nyPre?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
    const postYonkers = nyPost?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
    const ostc = nyPost?.otherStateTaxCreditCents ?? 0;
    expect(ostc).toBeGreaterThan(0);
    expect(preYonkers).toBe(Math.round((Math.round(baseTax / 4) * 1_675) / 10_000));
    expect(postYonkers).toBe(Math.round((Math.round(Math.max(0, baseTax - ostc) / 4) * 1_675) / 10_000));
    expect(nyPost?.yonkersOstcAdjustmentCents).toBe(preYonkers - postYonkers);
  });

  it("property: full-year NY resident with part-year Yonkers residency keeps month proration before and after OSTC", () => {
    const noOstc = runNy({
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(120_000)],
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
    });
    expect(noOstc.result.invariants).toEqual([]);
    const line46 = noOstc.line("46") ?? 0;
    expect(noOstc.line("55")).toBe(Math.round((Math.round((line46 * 6) / 12) * 1_675) / 10_000));

    const withOstc = runNy({
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(120_000)],
      partYearStates: [
        { state: "NY", residency: "full_year", doubleTaxedIncomeCents: d(40_000) },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: d(40_000) },
      ],
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
    });
    expect(withOstc.result.invariants).toEqual([]);
    const nyRow = withOstc.result.stateReturns?.find((row) => row.code === "NY");
    const ostc = nyRow?.otherStateTaxCreditCents ?? 0;
    expect(ostc).toBeGreaterThan(0);
    const expectedPostYonkers = Math.round((Math.round((Math.max(0, line46 - ostc) * 6) / 12) * 1_675) / 10_000);
    expect(withOstc.line("55")).toBe(expectedPostYonkers);
  });

  it("property: part-year NYC school tax prorates only fixed credit and applies rate reduction directly to part-year NYC taxable income", () => {
    const highIncome = runNy({
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(420_000)],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3, nycPartYearTaxableIncomeCents: d(400_000) },
    });
    expect(highIncome.result.invariants).toEqual([]);
    expect(highIncome.line("69")).toBeUndefined();
    const expectedRateReduction = d(21) + Math.round(((d(400_000) - d(12_000)) * 2_280) / 1_000_000);
    expect(highIncome.line("69a")).toBe(expectedRateReduction);

    const eligibleFixed = runNy({
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(200_000)],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3, nycPartYearTaxableIncomeCents: d(100_000) },
    });
    expect(eligibleFixed.result.invariants).toEqual([]);
    expect(eligibleFixed.line("69")).toBe(d(16));
    expect(eligibleFixed.line("69a")).toBe(d(21) + Math.round(((d(100_000) - d(12_000)) * 2_280) / 1_000_000));
  });

  it("property: Form IT-203 part-year NYC allocates MCTMT earnings before the $50k cliff and separates 54a/54b from 360.1-total and PDF lines 52b-52f", () => {
    const belowCliff = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(260_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.2 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3 },
    });
    expect(belowCliff.result.invariants).toEqual([]);
    const nyBelow = belowCliff.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyBelow?.formName).toBe("Form IT-203");
    expect(nyBelow?.lines.find((row) => row.line === "54a")).toBeUndefined();
    expect(nyBelow?.lines.find((row) => row.line === "54b")).toBeUndefined();
    const below3601 = nyBelow?.lines.find((row) => row.line === "360.1-total")?.amountCents ?? 0;
    const belowNyc = nyBelow?.lines.find((row) => row.line === "360.1-nyc")?.amountCents ?? 0;
    expect(below3601).toBe(belowNyc);
    expect(nyBelow?.localTaxCents).toBe(below3601);

    const halfSplit = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      scheduleCNetProfitCents: d(433_135),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6 },
    });
    expect(halfSplit.result.invariants).toEqual([]);
    const nyHalf = halfSplit.result.stateReturns?.find((row) => row.code === "NY");
    const fedNetSe = Math.round(433_135 * 0.9235) * 100;
    const allocatedNetSe = Math.round((fedNetSe * 0.5) / 100) * 100;
    const expectedMctmt = Math.round((allocatedNetSe * 0.006) / 100) * 100;
    expect(nyHalf?.lines.find((row) => row.line === "54a")?.amountCents).toBe(allocatedNetSe);
    expect(nyHalf?.lines.find((row) => row.line === "54b")?.amountCents).toBe(expectedMctmt);
    const halfNyc = nyHalf?.lines.find((row) => row.line === "360.1-nyc")?.amountCents ?? 0;
    const half3601 = nyHalf?.lines.find((row) => row.line === "360.1-total")?.amountCents ?? 0;
    const halfLine46 = nyHalf?.lines.find((row) => row.line === "46")?.amountCents ?? 0;
    expect(half3601).toBe(halfNyc);
    expect(nyHalf?.localTaxCents).toBe(sumSafeCents([half3601, expectedMctmt]));
    expect(nyHalf?.totalTaxCents).toBe(sumSafeCents([halfLine46, nyHalf?.localTaxCents ?? 0]));
    const mapped = nyHalf
      ? mapNyIt203Fields(halfSplit.input, nyHalf, halfSplit.result, { state: "NY", residency: "part_year", apportionmentRatio: 0.5 })
      : { text: {} as Record<string, string> };
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone1Base]).toBe(String(allocatedNetSe / 100));
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone1Tax]).toBe(String(expectedMctmt / 100));
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtTotal]).toBe(String(expectedMctmt / 100));
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone2Base]).toBeUndefined();
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone2Tax]).toBeUndefined();
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.nycPartYearNetTax]).toBe(String(halfNyc / 100));
    expect(mapped.text[NY_IT203_LOCAL_FIELDS.totalLocalTaxes]).toBe(String((halfNyc + expectedMctmt) / 100));
    expect(Number(mapped.text[NY_IT203_FIELDS.totalNysTax]) + Number(mapped.text[NY_IT203_LOCAL_FIELDS.totalLocalTaxes])).toBe(
      Number(mapped.text[NY_IT203_FIELDS.totalTax]),
    );
  });

  it("property: Form IT-203 enforces 2026 $150k MCTMT threshold and honors explicit MCTD net earnings overrides per spouse including zero", () => {
    const under2026 = runNy({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(250_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6 },
    });
    expect(under2026.result.invariants).toEqual([]);
    const ny2026Under = under2026.result.stateReturns?.find((row) => row.code === "NY");
    expect(ny2026Under?.lines.find((row) => row.line === "54a")).toBeUndefined();
    expect(ny2026Under?.lines.find((row) => row.line === "54b")).toBeUndefined();

    const over2026 = runNy({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(250_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6, mctdNetEarningsCents: d(160_000) },
    });
    const ny2026Over = over2026.result.stateReturns?.find((row) => row.code === "NY");
    expect(ny2026Over?.lines.find((row) => row.line === "54a")?.amountCents).toBe(d(160_000));
    expect(ny2026Over?.lines.find((row) => row.line === "54b")?.amountCents).toBe(Math.round(d(160_000) * 0.006));

    const explicitZero = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(300_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.8 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6, mctdNetEarningsCents: 0 },
    });
    const nyZero = explicitZero.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyZero?.lines.find((row) => row.line === "54a")).toBeUndefined();
    expect(nyZero?.lines.find((row) => row.line === "54b")).toBeUndefined();

    const mfjOverride = runNy({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(200_000),
      spouseScheduleCNetProfitCents: d(200_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      nyLocalResidency: {
        nycPartYearResident: true,
        nycMonthsResident: 6,
        mctdNetEarningsCents: d(45_000),
        spouseMctdNetEarningsCents: d(80_000),
      },
    });
    const nyMfj = mfjOverride.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyMfj?.lines.find((row) => row.line === "54a")?.amountCents).toBe(d(80_000));
    expect(nyMfj?.lines.find((row) => row.line === "54b")?.amountCents).toBe(Math.round(d(80_000) * 0.006));
  });

  it("property: Form IT-203 supports explicit mctmtZone without city residency, exports Zone 2 PDF lines, caps ratio at 1, and aligns zone review warning", () => {
    const nonresidentMctmt = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(200_000),
      partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.4 }],
      nyLocalResidency: { mctmtZone: "zone2" },
    });
    expect(nonresidentMctmt.result.invariants).toEqual([]);
    const nyNr = nonresidentMctmt.result.stateReturns?.find((row) => row.code === "NY");
    const nrBase = Math.round(Math.round(d(200_000) * 0.9235) * 0.4);
    const nrTax = Math.round(nrBase * 0.0034);
    expect(nyNr?.lines.find((row) => row.line === "360.1-total")).toBeUndefined();
    expect(nyNr?.lines.find((row) => row.line === "54a")?.amountCents).toBe(nrBase);
    expect(nyNr?.lines.find((row) => row.line === "54b")?.amountCents).toBe(nrTax);
    expect(nyNr?.localTaxCents).toBe(nrTax);
    expect(nyNr?.totalTaxCents).toBe(sumSafeCents([nyNr?.lines.find((row) => row.line === "46")?.amountCents ?? 0, nrTax]));
    const nrMapped = nyNr
      ? mapNyIt203Fields(nonresidentMctmt.input, nyNr, nonresidentMctmt.result, {
          state: "NY",
          residency: "nonresident",
          apportionmentRatio: 0.4,
        })
      : { text: {} as Record<string, string> };
    expect(nrMapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone1Base]).toBeUndefined();
    expect(nrMapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone2Base]).toBe(String(Math.round(nrBase / 100)));
    expect(nrMapped.text[NY_IT203_LOCAL_FIELDS.mctmtZone2Tax]).toBe(String(Math.round(nrTax / 100)));
    expect(nrMapped.text[NY_IT203_LOCAL_FIELDS.mctmtTotal]).toBe(String(Math.round(nrTax / 100)));
    expect(nrMapped.text[NY_IT203_LOCAL_FIELDS.totalLocalTaxes]).toBe(String(Math.round(nrTax / 100)));

    const aboveOneRatio = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(100_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 1.25 }],
      nyLocalResidency: { mctmtZone: "zone1" },
    });
    const nyCapped = aboveOneRatio.result.stateReturns?.find((row) => row.code === "NY");
    const fullNetSe = Math.round(d(100_000) * 0.9235);
    expect(nyCapped?.lines.find((row) => row.line === "54a")?.amountCents).toBe(fullNetSe);
    expect(nyCapped?.lines.find((row) => row.line === "54b")?.amountCents).toBe(Math.round(fullNetSe * 0.006));

    const belowWithoutZone = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(100_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.4 }],
    });
    const nyNoWarn = belowWithoutZone.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyNoWarn?.warnings.some((warning) => warning.code === "NY_MCTMT_ZONE_REVIEW")).toBe(false);
    expect(belowWithoutZone.result.warnings.some((warning) => warning.code === "NY_MCTMT_ZONE_REVIEW")).toBe(false);

    const aboveWithoutZone = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(200_000),
      partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    const nyWarn = aboveWithoutZone.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyWarn?.warnings.some((warning) => warning.code === "NY_MCTMT_ZONE_REVIEW")).toBe(true);
    expect(aboveWithoutZone.result.warnings.some((warning) => warning.code === "NY_MCTMT_ZONE_REVIEW")).toBe(true);
  });

  it("property: full-year NY with part-year NYC or Yonkers prorates matching zone without bleeding across zones", () => {
    const pyNyc = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(100_000),
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3 },
    });
    expect(pyNyc.result.invariants).toEqual([]);
    expect(pyNyc.line("54a")).toBeUndefined();
    expect(pyNyc.line("54b")).toBeUndefined();

    const pyYonkers = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(200_000),
      nyLocalResidency: { yonkersPartYearResident: true, yonkersIncomePercentageBps: 5_000 },
    });
    expect(pyYonkers.result.invariants).toEqual([]);
    const expectedBase = Math.round(Math.round(d(200_000) * 0.9235) * 0.5);
    expect(pyYonkers.line("54a")).toBe(expectedBase);
    expect(pyYonkers.line("54b")).toBe(Math.round(expectedBase * 0.0034));

    const pyNycExplicitZone2 = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(100_000),
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3, mctmtZone: "zone2" },
    });
    expect(pyNycExplicitZone2.result.invariants).toEqual([]);
    const fullNetSe = Math.round(d(100_000) * 0.9235);
    expect(pyNycExplicitZone2.line("54a")).toBe(fullNetSe);
    expect(pyNycExplicitZone2.line("54b")).toBe(Math.round(fullNetSe * 0.0034));

    const pyYonkersExplicitZone1 = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(100_000),
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 3, mctmtZone: "zone1" },
    });
    expect(pyYonkersExplicitZone1.result.invariants).toEqual([]);
    expect(pyYonkersExplicitZone1.line("54a")).toBe(fullNetSe);
    expect(pyYonkersExplicitZone1.line("54b")).toBe(Math.round(fullNetSe * 0.006));
  });

  it("property: Form IT-203 post-OSTC Yonkers adjustment reduces 360.1-yonkers, 360.1-total, and localTaxCents without altering MCTMT", () => {
    const shared: Partial<TaxReturnInputDraft> = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(250_000),
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
    };
    const withoutOstc = runNy({ ...shared, partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: d(150_000) }] });
    const withOstc = runNy({
      ...shared,
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: d(150_000) },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: d(100_000) },
      ],
    });
    expect(withoutOstc.result.invariants).toEqual([]);
    expect(withOstc.result.invariants).toEqual([]);
    const nyPre = withoutOstc.result.stateReturns?.find((row) => row.code === "NY");
    const nyPost = withOstc.result.stateReturns?.find((row) => row.code === "NY");
    const preYonkers = nyPre?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
    const postYonkers = nyPost?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
    const preMctmt = nyPre?.lines.find((row) => row.line === "54b")?.amountCents ?? 0;
    const postMctmt = nyPost?.lines.find((row) => row.line === "54b")?.amountCents ?? 0;
    const delta = nyPost?.yonkersOstcAdjustmentCents ?? 0;
    expect(preMctmt).toBeGreaterThan(0);
    expect(delta).toBeGreaterThan(0);
    expect(postMctmt).toBe(preMctmt);
    expect(nyPost?.lines.find((row) => row.line === "54a")?.amountCents).toBe(nyPre?.lines.find((row) => row.line === "54a")?.amountCents);
    expect(postYonkers).toBe(preYonkers - delta);
    expect(nyPre?.lines.find((row) => row.line === "360.1-total")?.amountCents).toBe(preYonkers);
    expect(nyPost?.lines.find((row) => row.line === "360.1-total")?.amountCents).toBe(postYonkers);
    expect(nyPre?.localTaxCents).toBe(sumSafeCents([preYonkers, preMctmt]));
    expect(nyPost?.localTaxCents).toBe(sumSafeCents([postYonkers, postMctmt]));
  });

  it("property: Form IT-203 emits NY_MCTMT_ALLOCATION_ESTIMATE when ratio proration reduces SE earnings below threshold, and clears on explicit override or mctmtZone none", () => {
    const diluted = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(100_000, { state: "NJ", box16StateWagesCents: d(100_000) })],
      scheduleCNetProfitCents: d(100_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6 },
    });
    expect(diluted.result.invariants).toEqual([]);
    const nyDiluted = diluted.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyDiluted?.lines.find((row) => row.line === "54b")).toBeUndefined();
    const allocWarn = nyDiluted?.warnings.find((warning) => warning.code === "NY_MCTMT_ALLOCATION_ESTIMATE");
    expect(allocWarn?.message).toContain("Form IT-203");
    expect(allocWarn?.message).toContain("mctdNetEarningsCents");
    expect(diluted.result.warnings.some((warning) => warning.code === "NY_MCTMT_ALLOCATION_ESTIMATE")).toBe(true);
    expect(filingReadiness(diluted.input, diluted.result).reasons.some((r) => r.code === "NY_MCTMT_ALLOCATION_ESTIMATE")).toBe(false);

    const explicitOverride = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(100_000, { state: "NJ", box16StateWagesCents: d(100_000) })],
      scheduleCNetProfitCents: d(100_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6, mctdNetEarningsCents: d(92_350) },
    });
    const nyOverride = explicitOverride.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyOverride?.lines.find((row) => row.line === "54a")?.amountCents).toBe(d(92_350));
    expect(nyOverride?.lines.find((row) => row.line === "54b")?.amountCents).toBe(55_410);
    expect(nyOverride?.warnings.some((warning) => warning.code === "NY_MCTMT_ALLOCATION_ESTIMATE")).toBe(false);

    const explicitNone = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2(100_000, { state: "NJ", box16StateWagesCents: d(100_000) })],
      scheduleCNetProfitCents: d(100_000),
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6, mctmtZone: "none" },
    });
    const nyNone = explicitNone.result.stateReturns?.find((row) => row.code === "NY");
    expect(nyNone?.warnings.some((warning) => warning.code === "NY_MCTMT_ALLOCATION_ESTIMATE")).toBe(false);
  });

  it("property: NY_MCTMT_ZONE_REVIEW cites Form IT-203 lines 52b-52f on IT-203 returns and Form IT-201 lines 54a-54b on IT-201 returns", () => {
    const nonresidentExplicit = runNy({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: d(20_000),
      partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.5 }],
      nyLocalResidency: { mctdNetEarningsCents: d(80_000) },
    });
    expect(nonresidentExplicit.result.invariants).toEqual([]);
    const nyNr = nonresidentExplicit.result.stateReturns?.find((row) => row.code === "NY");
    const nrWarn = nyNr?.warnings.find((warning) => warning.code === "NY_MCTMT_ZONE_REVIEW");
    expect(nrWarn?.message).toContain("Form IT-203 (lines 52b-52f)");
    expect(nrWarn?.message).not.toContain("Form IT-201");
    const nrReadiness = filingReadiness(nonresidentExplicit.input, nonresidentExplicit.result);
    expect(nrReadiness.status).toBe("draft");
    const nrReason = nrReadiness.reasons.find((r) => r.code === "NY_MCTMT_ZONE_REVIEW");
    const nrStep = nrReadiness.manualSteps.find((s) => s.code === "NY_MCTMT_ZONE_REVIEW");
    expect(nrReason?.message).toContain("Form IT-203 (lines 52b-52f)");
    expect(nrReason?.message).toContain("mctmtZone");
    expect(nrStep?.message).toContain("Form IT-203 lines 52b-52f");
    expect(nrStep?.message).not.toContain("Form IT-201");

    const resident = runNy({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", scheduleCNetProfitCents: d(100_000) });
    const resWarn = resident.result.state.warnings.find((warning) => warning.code === "NY_MCTMT_ZONE_REVIEW");
    expect(resWarn?.message).toContain("Form IT-201 (lines 54a-54b)");
    const resReadiness = filingReadiness(resident.input, resident.result);
    expect(resReadiness.status).toBe("draft");
    const resStep = resReadiness.manualSteps.find((s) => s.code === "NY_MCTMT_ZONE_REVIEW");
    expect(resStep?.message).toContain("Form IT-201 lines 54a-54b");
  });
});
