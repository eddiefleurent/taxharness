import { describe, expect, it } from "vitest";
import { mapNe1040nFields, NE_1040N_FIELDS } from "../../../src/export/states/ne-ky-in-field-maps.js";
import { d } from "../../../src/tax/core/params-years.js";
import { FILING_STATUSES, type RoundingMode, type TaxReturnInputDraft, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../../src/tax/receipts.js";
import { runProperty, TAX_YEARS } from "../../helpers/property-harness.js";

const w2 = (id: string, owner: "primary" | "spouse", cents: number) => ({
  id,
  owner,
  employer: "Employer",
  state: "NE" as const,
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
  box3SsWagesCents: cents,
  box5MedicareWagesCents: cents,
});

const child8 = () => ({ age: 8, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });

function neDraft(taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { state: "NE", taxYear, filingStatus: "single", roundingMode: "cents", primaryAge: 42, ...overrides };
}

function netStateTaxCents(result: ReturnType<typeof calculateReturn>): number {
  return result.state.totalTaxCents - (result.state.refundableCreditsCents ?? 0);
}

function stateLine(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

describe("NE Form 1040N Line 35 Federal Tax Liability Worksheet (Neb. Rev. Stat. 77-2715(1))", () => {
  it("caps 2025 resident tax at zero federal tax before credits while preserving refundable NE EITC", () => {
    const single21k = calculateReturn(
      neDraft(2025, {
        filingStatus: "single",
        w2s: [w2("p", "primary", d(38_000))],
        scheduleA: { stateAndLocalTaxesCents: d(21_000), mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [child8()] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      }),
    );
    expect(single21k.federal.taxableIncomeCents).toBe(0);
    expect(single21k.federal.incomeTaxCents).toBe(0);
    expect(single21k.state.taxableIncomeCents).toBe(d(14_000));
    expect(stateLine(single21k, "8f")).toBe(10_709);
    expect(single21k.state.totalTaxCents).toBe(0);
    expect(single21k.state.refundableCreditsCents).toBe(19_869);
    expect(netStateTaxCents(single21k)).toBe(-19_869);

    const mfs21k = calculateReturn(
      neDraft(2025, {
        filingStatus: "mfs",
        w2s: [w2("p", "primary", d(38_000))],
        scheduleA: { stateAndLocalTaxesCents: d(21_000), mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [child8()] },
      }),
    );
    expect(mfs21k.federal.taxableIncomeCents).toBe(0);
    expect(mfs21k.state.totalTaxCents).toBe(0);

    const mfj45k = calculateReturn(
      neDraft(2025, {
        filingStatus: "mfj",
        spouseAge: 40,
        w2s: [w2("p", "primary", d(38_000))],
        scheduleA: { stateAndLocalTaxesCents: d(45_000), mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
        federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [child8()] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      }),
    );
    expect(mfj45k.federal.taxableIncomeCents).toBe(0);
    expect(mfj45k.state.totalTaxCents).toBe(0);
    expect(mfj45k.state.refundableCreditsCents).toBe(31_247);
    expect(netStateTaxCents(mfj45k)).toBe(-31_247);
  });

  it("uses federal tax before credits, not federal tax after CTC", () => {
    const mfsWithCtc = calculateReturn(
      neDraft(2025, {
        filingStatus: "mfs",
        w2s: [w2("p", "primary", d(38_000))],
        scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [child8()] },
      }),
    );
    expect(mfsWithCtc.federal.taxableIncomeCents).toBe(d(14_000));
    expect(mfsWithCtc.federal.incomeTaxCents).toBe(144_150);
    expect(mfsWithCtc.federal.totalTaxCents).toBe(0);
    expect(stateLine(mfsWithCtc, "8f")).toBe(0);
    expect(mfsWithCtc.state.totalTaxCents).toBe(10_709);
  });

  it("caps Nebraska tax at low federal tax in both cents and wholeDollar modes and on 0% qualified dividends", () => {
    const zeroFedStandard = calculateReturn(neDraft(2025, { w2s: [w2("p", "primary", d(15_700))] }));
    expect(zeroFedStandard.federal.incomeTaxCents).toBe(0);
    expect(zeroFedStandard.state.totalTaxCents).toBe(0);

    const partialCents = calculateReturn(neDraft(2025, { roundingMode: "cents", w2s: [w2("p", "primary", d(16_000))] }));
    expect(partialCents.federal.incomeTaxCents).toBe(d(25));
    expect(partialCents.state.totalTaxCents).toBe(d(25));

    const partialWholeDollar = calculateReturn(neDraft(2025, { roundingMode: "wholeDollar", w2s: [w2("p", "primary", d(16_000))] }));
    expect(partialWholeDollar.federal.incomeTaxCents).toBe(d(26));
    expect(partialWholeDollar.state.totalTaxCents).toBe(d(26));

    const zeroPctQualDiv = calculateReturn(
      neDraft(2025, {
        form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: d(25_000), box1bQualifiedDividendsCents: d(25_000) }],
      }),
    );
    expect(zeroPctQualDiv.federal.taxableIncomeCents).toBe(d(9_250));
    expect(zeroPctQualDiv.federal.incomeTaxCents).toBe(0);
    expect(zeroPctQualDiv.state.totalTaxCents).toBe(0);
  });

  it("enforces the $5,000 net adjustments cliff on Worksheet Line 1", () => {
    const withMuniAndTreasury = (muniDollars: number, treasuryDollars: number) =>
      calculateReturn(
        neDraft(2025, {
          w2s: [w2("p", "primary", d(15_000 - treasuryDollars))],
          form1099Ints: [
            {
              id: "i1",
              payer: "Bond",
              state: "CA",
              box1InterestCents: 0,
              box3UsTreasuryInterestCents: d(treasuryDollars),
              box8TaxExemptInterestCents: d(muniDollars),
            },
          ],
        }),
      );

    const below = withMuniAndTreasury(4_999, 0);
    expect(below.federal.incomeTaxCents).toBe(0);
    expect(below.state.totalTaxCents).toBe(0);

    const atCliff = withMuniAndTreasury(5_000, 0);
    expect(atCliff.federal.incomeTaxCents).toBe(0);
    expect(atCliff.state.totalTaxCents).toBeGreaterThan(d(150));

    const offsetBelow = withMuniAndTreasury(6_000, 1_500);
    expect(offsetBelow.federal.incomeTaxCents).toBe(0);
    expect(offsetBelow.state.totalTaxCents).toBe(0);
  });

  it("includes Schedule 2 Line 8 early distribution tax in Worksheet Line 3", () => {
    const earlyDist = calculateReturn(
      neDraft(2025, {
        primaryAge: 45,
        w2s: [w2("p", "primary", d(14_700))],
        form1099Rs: [
          {
            id: "r1",
            payer: "IRA",
            owner: "primary",
            box1GrossDistributionCents: d(1_000),
            box2aTaxableAmountCents: d(1_000),
            box7DistributionCode: "1",
            iraSepSimple: true,
          },
        ],
      }),
    );
    expect(earlyDist.federal.incomeTaxCents).toBe(0);
    expect(earlyDist.federal.earlyDistributionPenaltyCents).toBe(d(100));
    const uncappedNeTax = stateLine(earlyDist, "7") - stateLine(earlyDist, "8");
    expect(uncappedNeTax).toBeLessThan(d(100));
    expect(earlyDist.state.totalTaxCents).toBe(uncappedNeTax);

    const bindingEarlyDist = calculateReturn(
      neDraft(2025, {
        primaryAge: 45,
        w2s: [w2("p", "primary", d(15_400))],
        form1099Rs: [
          {
            id: "r1",
            payer: "IRA",
            owner: "primary",
            box1GrossDistributionCents: d(300),
            box2aTaxableAmountCents: d(300),
            box7DistributionCode: "1",
            iraSepSimple: true,
          },
        ],
      }),
    );
    expect(bindingEarlyDist.federal.incomeTaxCents).toBe(0);
    expect(bindingEarlyDist.federal.earlyDistributionPenaltyCents).toBe(d(30));
    expect(stateLine(bindingEarlyDist, "7") - stateLine(bindingEarlyDist, "8")).toBeGreaterThan(d(30));
    expect(bindingEarlyDist.state.totalTaxCents).toBe(d(30));
  });

  it("applies Schedule III proration before the Line 35 cap for part-year and nonresident returns", () => {
    const residentControl = calculateReturn(neDraft(2025, { w2s: [w2("p", "primary", d(16_150))] }));
    const partYearNoBind = calculateReturn(
      neDraft(2025, {
        w2s: [w2("p", "primary", d(16_150))],
        partYearStates: [{ state: "NE", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    const pyRow = partYearNoBind.stateReturns![0]!;
    const uncappedResidentTax = stateLine(residentControl, "7") - stateLine(residentControl, "8");
    const expectedApportioned = Math.round(uncappedResidentTax * 0.5);
    expect(residentControl.federal.incomeTaxCents).toBe(d(40));
    expect(residentControl.state.totalTaxCents).toBe(d(40));
    expect(uncappedResidentTax).toBeGreaterThan(d(40));
    expect(expectedApportioned).toBeLessThan(d(40));
    expect(pyRow.totalTaxCents).toBe(expectedApportioned);

    const partYearBind = calculateReturn(
      neDraft(2025, {
        w2s: [w2("p", "primary", d(15_900))],
        partYearStates: [{ state: "NE", residency: "part_year", apportionmentRatio: 0.5 }],
      }),
    );
    const pyBindRow = partYearBind.stateReturns![0]!;
    expect(partYearBind.federal.incomeTaxCents).toBe(d(15));
    expect(pyBindRow.totalTaxCents).toBe(d(15));
  });

  it("follows the statutory IRS Tax Table step at NE/2022/hoh/$20,000 in wholeDollar mode", () => {
    const hoh = (wagesCents: number, roundingMode: RoundingMode) =>
      calculateReturn(neDraft(2022, { filingStatus: "hoh", roundingMode, w2s: [w2("p", "primary", wagesCents)] }));
    const wdPrev = hoh(1_999_900, "wholeDollar");
    const wdCurr = hoh(2_000_000, "wholeDollar");
    expect(wdPrev.federal.incomeTaxCents).toBe(d(59));
    expect(wdCurr.federal.incomeTaxCents).toBe(d(61));
    expect(wdPrev.state.totalTaxCents).toBe(d(59));
    expect(wdCurr.state.totalTaxCents).toBe(d(61));
    const centPrev = hoh(1_999_900, "cents");
    const centCurr = hoh(2_000_000, "cents");
    expect(centCurr.state.totalTaxCents - centPrev.state.totalTaxCents).toBe(10);
  });

  it("exports Line 35 cap without misreporting it as nonrefundable child care credit on Form 1040N", () => {
    const draft = neDraft(2025, {
      filingStatus: "single",
      w2s: [w2("p", "primary", d(38_000))],
      scheduleA: { stateAndLocalTaxesCents: d(21_000), mortgageInterestCents: d(20_000), realEstateTaxesCents: d(4_000) },
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [child8()] },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
    });
    const result = calculateReturn(draft);
    const mapped = mapNe1040nFields(draft, result.state, result);
    expect(mapped.text[NE_1040N_FIELDS.cdccNonrefundable]).toBe("0");
    expect(mapped.text[NE_1040N_FIELDS.totalNonrefundableCredits]).toBe("342");
    expect(mapped.text[NE_1040N_FIELDS.taxAfterCredits]).toBe("0");
    expect(mapped.warnings.some((warning) => warning.startsWith("NE_FEDERAL_TAX_CAP_WORKSHEET:"))).toBe(true);
  });

  it("includes Schedule 2 Line 8 Form 5329 Part IV Roth IRA excess tax in Worksheet Line 3", () => {
    const result = calculateReturn(
      neDraft(2025, {
        w2s: [w2("p", "primary", d(15_700))],
        form5329: { primaryRothIraExcess: { currentYearExcessOverrideCents: d(500), yearEndRothIraValueCents: d(5_000) } },
      }),
    );
    expect(result.federal.incomeTaxCents).toBe(0);
    expect(result.federal.form5329?.totalPartFourTaxCents).toBe(d(30));
    expect(stateLine(result, "7") - stateLine(result, "8")).toBeGreaterThan(d(30));
    expect(result.state.totalTaxCents).toBe(d(30));
  });

  it("uses actual Form 1040 Line 16 tax for unrecaptured section 1250 gain even when federal CTC wipes out tax after credits", () => {
    const result = calculateReturn(
      neDraft(2025, {
        filingStatus: "single",
        w2s: [w2("p", "primary", d(10_000))],
        form1099Divs: [
          {
            id: "d1",
            payer: "REIT",
            box1aOrdinaryDividendsCents: 0,
            box1bQualifiedDividendsCents: 0,
            box2aCapitalGainDistCents: d(20_000),
            box2bUnrecap1250GainCents: d(20_000),
          },
        ],
        scheduleA: { stateAndLocalTaxesCents: d(15_000), mortgageInterestCents: d(12_000), realEstateTaxesCents: d(2_000) },
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [child8()] },
      }),
    );
    expect(result.federal.incomeTaxCents).toBe(d(100));
    expect(result.federal.totalTaxCents).toBe(0);
    const uncappedNe = stateLine(result, "7") - stateLine(result, "8");
    expect(uncappedNe).toBeGreaterThan(d(100));
    expect(result.state.totalTaxCents).toBe(d(100));
    expect(stateLine(result, "8f")).toBe(uncappedNe - d(100));
  });

  it("applies other-state tax credit before the Line 35 federal tax liability cap on part-year and resident returns", () => {
    const partYearWithOstc = calculateReturn(
      neDraft(2025, {
        filingStatus: "single",
        w2s: [
          { id: "ne", owner: "primary", employer: "NE Co", state: "NE", box1WagesCents: d(15_000), box2FedWithheldCents: 0 },
          { id: "pa", owner: "primary", employer: "PA Co", state: "PA", box1WagesCents: d(1_000), box2FedWithheldCents: 0 },
        ],
        partYearStates: [
          {
            state: "NE",
            residency: "part_year",
            stateSourceIncomeCents: d(16_000),
            apportionmentRatio: 0.9,
            doubleTaxedIncomeCents: d(1_000),
          },
          { state: "PA", residency: "nonresident", stateSourceIncomeCents: d(1_000) },
        ],
      }),
    );
    const nePyRow = partYearWithOstc.stateReturns!.find((row) => row.code === "NE")!;
    expect(partYearWithOstc.federal.incomeTaxCents).toBe(d(25));
    expect(nePyRow.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(nePyRow.totalTaxCents).toBe(
      Math.min(nePyRow.ostcEligibleTaxCents! - nePyRow.otherStateTaxCreditCents, partYearWithOstc.federal.incomeTaxCents),
    );
    expect(nePyRow.totalTaxCents).toBe(d(25));
    expect(nePyRow.refundableCreditsCents ?? 0).toBe(0);

    const residentWithOstc = calculateReturn(
      neDraft(2025, {
        filingStatus: "single",
        w2s: [
          { id: "ne", owner: "primary", employer: "NE Co", state: "NE", box1WagesCents: d(15_000), box2FedWithheldCents: 0 },
          { id: "pa", owner: "primary", employer: "PA Co", state: "PA", box1WagesCents: d(1_000), box2FedWithheldCents: 0 },
        ],
        partYearStates: [
          { state: "NE", residency: "full_year", stateSourceIncomeCents: d(15_000) },
          { state: "PA", residency: "nonresident", stateSourceIncomeCents: d(1_000) },
        ],
      }),
    );
    const neResRow = residentWithOstc.stateReturns!.find((row) => row.code === "NE")!;
    expect(residentWithOstc.federal.incomeTaxCents).toBe(d(25));
    expect(neResRow.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(neResRow.totalTaxCents).toBe(
      Math.min(neResRow.ostcEligibleTaxCents! - neResRow.otherStateTaxCreditCents, residentWithOstc.federal.incomeTaxCents),
    );
    expect(neResRow.totalTaxCents).toBe(d(25));
  });

  it("records the Form 1040N Line 35 cap step and Neb. Rev. Stat. 77-2715(1) citation in stateReceipt when capped", () => {
    const cappedDraft = neDraft(2025, { w2s: [w2("p", "primary", d(16_000))] });
    const cappedResult = calculateReturn(cappedDraft);
    const cappedReceipt = buildCalculationReceipts(cappedDraft, cappedResult).receipts.find((receipt) => receipt.id === "state.NE")!;
    expect(cappedReceipt.statute).toBe("Neb. Rev. Stat. § 77-2715(1), § 77-2715.03");
    const capStep = cappedReceipt.steps.find((step) => step.label === "Subtract federal tax liability cap (Form 1040N Line 35)");
    expect(capStep).toEqual({
      label: "Subtract federal tax liability cap (Form 1040N Line 35)",
      amountCents: -stateLine(cappedResult, "8f"),
      statute: "Neb. Rev. Stat. § 77-2715(1)",
    });

    const uncappedDraft = neDraft(2025, { w2s: [w2("p", "primary", d(100_000))] });
    const uncappedReceipt = buildCalculationReceipts(uncappedDraft, calculateReturn(uncappedDraft)).receipts.find(
      (receipt) => receipt.id === "state.NE",
    )!;
    expect(uncappedReceipt.steps.some((step) => step.label.includes("federal tax liability cap"))).toBe(false);

    const ostcDraft = neDraft(2025, {
      filingStatus: "single",
      w2s: [
        { id: "ne", owner: "primary", employer: "NE Co", state: "NE", box1WagesCents: d(15_000), box2FedWithheldCents: 0 },
        { id: "pa", owner: "primary", employer: "PA Co", state: "PA", box1WagesCents: d(1_000), box2FedWithheldCents: 0 },
      ],
      partYearStates: [
        {
          state: "NE",
          residency: "part_year",
          stateSourceIncomeCents: d(16_000),
          apportionmentRatio: 0.9,
          doubleTaxedIncomeCents: d(1_000),
        },
        { state: "PA", residency: "nonresident", stateSourceIncomeCents: d(1_000) },
      ],
    });
    const ostcResult = calculateReturn(ostcDraft);
    const neOstcRow = ostcResult.stateReturns!.find((row) => row.code === "NE")!;
    const ostcReceipt = buildCalculationReceipts(ostcDraft, ostcResult).receipts.find((receipt) => receipt.id === "state.NE")!;
    const ostcCapCents = neOstcRow.lines.find((line) => line.line === "8f")?.amountCents ?? 0;
    expect(ostcCapCents).toBeGreaterThan(0);
    const preOstcStep = ostcReceipt.steps.find((step) => step.label === "Apportioned state tax before other-state credit")!;
    const ostcStep = ostcReceipt.steps.find((step) => step.label === "Subtract credit for tax paid to other states")!;
    const ostcCapStep = ostcReceipt.steps.find((step) => step.label === "Subtract federal tax liability cap (Form 1040N Line 35)")!;
    expect(ostcCapStep).toEqual({
      label: "Subtract federal tax liability cap (Form 1040N Line 35)",
      amountCents: -ostcCapCents,
      statute: "Neb. Rev. Stat. § 77-2715(1)",
    });
    expect(preOstcStep.amountCents + ostcStep.amountCents + ostcCapStep.amountCents).toBe(neOstcRow.totalTaxCents);
  });

  it("property: Nebraska resident tax after nonrefundable credits never exceeds federal tax before credits when net adjustments are under $5,000", () => {
    runProperty({
      name: "NE_FEDERAL_TAX_LIABILITY_CAP_INVARIANT",
      runs: 80,
      baseSeed: 0x4e45_3500,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(["cents", "wholeDollar"] as readonly RoundingMode[]),
        wagesDollars: rng.int(8_000, 40_000),
        qualDivDollars: rng.bool(0.4) ? rng.int(0, 20_000) : 0,
        muniDollars: rng.bool(0.3) ? rng.int(0, 7_000) : 0,
        treasuryDollars: rng.bool(0.3) ? rng.int(0, 3_000) : 0,
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesDollars, qualDivDollars, muniDollars, treasuryDollars }) => {
        const result = calculateReturn(
          neDraft(taxYear, {
            filingStatus,
            roundingMode,
            w2s: [w2("p", "primary", d(wagesDollars))],
            ...(qualDivDollars > 0
              ? {
                  form1099Divs: [
                    {
                      id: "d1",
                      payer: "Fund",
                      box1aOrdinaryDividendsCents: d(qualDivDollars),
                      box1bQualifiedDividendsCents: d(qualDivDollars),
                    },
                  ],
                }
              : {}),
            ...(muniDollars > 0 || treasuryDollars > 0
              ? {
                  form1099Ints: [
                    {
                      id: "i1",
                      payer: "Bond",
                      state: "CA",
                      box1InterestCents: 0,
                      box3UsTreasuryInterestCents: d(treasuryDollars),
                      box8TaxExemptInterestCents: d(muniDollars),
                    },
                  ],
                }
              : {}),
          }),
        );
        const netAdj = d(muniDollars - treasuryDollars);
        const uncapped = stateLine(result, "7") - stateLine(result, "8");
        const federalBeforeCredits = result.federal.incomeTaxCents + result.federal.amtCents + result.federal.earlyDistributionPenaltyCents;
        if (netAdj < d(5_000)) {
          expect(result.state.totalTaxCents).toBe(Math.min(uncapped, federalBeforeCredits));
        } else {
          expect(result.state.totalTaxCents).toBe(uncapped);
        }
      },
    });
  });
});
