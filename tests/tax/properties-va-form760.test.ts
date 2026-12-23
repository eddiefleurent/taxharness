import { describe, expect, it } from "vitest";
import { gradeHousehold, score } from "../../scripts/eval/taxcalcbench/compare.js";
import { mapVa760Fields, VA_760_FIELDS } from "../../src/export/states/state-field-maps.js";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function vaDraft(
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): ReturnType<typeof TaxReturnInputSchema.parse> {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus,
    state: "VA",
    w2s: [
      {
        id: "w-primary",
        owner: "primary",
        employer: "VA Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state: "VA",
        box17StateWithheldCents: 0,
      },
    ],
    ...extra,
  });
}

function lineCents(lines: readonly { line: string; amountCents: number }[], num: string): number {
  const row = lines.find((entry) => entry.line === num);
  if (!row) throw new Error(`missing Form 760 line ${num}`);
  return row.amountCents;
}

describe("Virginia Form 760 statutory properties", () => {
  it("treats Qualifying Surviving Spouse as VA Filing Status 1 (Single) across deductions, exemptions, age threshold, STA, and 19b", () => {
    runProperty({
      name: "VA-P1 QSS maps to Filing Status 1",
      runs: 40,
      baseSeed: 0x5641_0001,
      generate: (rng) => ({
        wagesCents: d(rng.int(40_000, 90_000)),
        primaryAge: rng.pick([35, 66, 72]),
        primaryBlind: rng.bool(),
        dependents: rng.int(1, 3),
        primaryWhCents: d(rng.int(0, 3_000)),
        spouse1099WhCents: d(rng.int(100, 1_500)),
      }),
      check: ({ wagesCents, primaryAge, primaryBlind, dependents, primaryWhCents, spouse1099WhCents }) => {
        const depList = Array.from({ length: dependents }, () => ({ age: 8, qualifyingChildUnder17: true }));
        const shared = {
          primaryAge,
          primaryBlind,
          federalDependentCredits: { dependents: depList },
          w2s: [
            {
              id: "w-p",
              owner: "primary" as const,
              employer: "VA Employer",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              state: "VA",
              box17StateWithheldCents: primaryWhCents,
            },
          ],
          form1099Rs: [
            {
              id: "r-s",
              payer: "Pension",
              owner: "spouse" as const,
              box1GrossDistributionCents: d(5_000),
              box2aTaxableAmountCents: d(5_000),
              state: "VA",
              stateWithheldCents: spouse1099WhCents,
            },
          ],
        };
        const qssInput = vaDraft("mfj", wagesCents, { ...shared, qualifyingSurvivingSpouse: true, spouseAge: 70, spouseBlind: true });
        const singleInput = vaDraft("single", wagesCents, shared);
        const qss = calculateReturn(qssInput);
        const single = calculateReturn(singleInput);

        expect(lineCents(qss.state.lines, "11")).toBe(d(8_750));
        expect(lineCents(qss.state.lines, "12")).toBe(
          sumSafeCents([d(930 * (1 + dependents)), d(800 * (Number(primaryAge >= 65) + Number(primaryBlind)))]),
        );
        expect(lineCents(qss.state.lines, "13")).toBe(lineCents(single.state.lines, "13"));
        expect(lineCents(qss.state.lines, "17")).toBe(0);
        expect(qss.state.taxableIncomeCents).toBe(single.state.taxableIncomeCents);
        expect(qss.state.totalTaxCents).toBe(single.state.totalTaxCents);

        const cells = gradeHousehold("synthetic-qss", "va", "<ReturnState/>", qssInput, qss, new Map());
        const line19b = cells.find((c) => c.label === "VA Form 760 line 19b");
        expect(line19b?.actual).toBe(0);
      },
    });
  });

  it("grants $800 per blind filer on Form 760 Line 12 (both spouses for MFJ, primary only for Single/HOH/MFS/QSS)", () => {
    runProperty({
      name: "VA-P2 Blindness $800 additional exemption",
      runs: 40,
      baseSeed: 0x5641_0002,
      generate: (rng) => ({
        status: rng.pick(["single", "hoh", "mfs", "mfj", "qss"] as const),
        wagesCents: d(rng.int(45_000, 120_000)),
        primaryBlind: rng.bool(),
        spouseBlind: rng.bool(),
        primaryAge: rng.pick([40, 68]),
        spouseAge: rng.pick([40, 68]),
      }),
      check: ({ status, wagesCents, primaryBlind, spouseBlind, primaryAge, spouseAge }) => {
        const filingStatus: FilingStatus = status === "qss" ? "mfj" : status;
        const isQss = status === "qss";
        const isJoint = status === "mfj";
        const base = calculateReturn(
          vaDraft(filingStatus, wagesCents, {
            qualifyingSurvivingSpouse: isQss,
            primaryAge,
            spouseAge,
            primaryBlind: false,
            spouseBlind: false,
          }),
        );
        const withBlind = calculateReturn(
          vaDraft(filingStatus, wagesCents, { qualifyingSurvivingSpouse: isQss, primaryAge, spouseAge, primaryBlind, spouseBlind }),
        );
        const expectedBlindCount = Number(primaryBlind) + Number(isJoint && spouseBlind);
        expect(lineCents(withBlind.state.lines, "12") - lineCents(base.state.lines, "12")).toBe(d(800 * expectedBlindCount));
        expect(base.state.taxableIncomeCents - withBlind.state.taxableIncomeCents).toBe(d(800 * expectedBlindCount));
      },
    });
  });

  it("computes Age Deduction AFAGI as FAGI minus taxable SS (including Treasury interest) and grants flat $12k for pre-1939 filers", () => {
    runProperty({
      name: "VA-P3 Age Deduction AFAGI and pre-1939 rule",
      runs: 40,
      baseSeed: 0x5641_0003,
      generate: (rng) => ({
        wagesCents: d(rng.int(50_000, 56_000)),
        treasuryCents: d(rng.int(1_000, 5_000)),
        ssGrossCents: d(rng.int(4_000, 15_000)),
      }),
      check: ({ wagesCents, treasuryCents, ssGrossCents }) => {
        const baseIncomeBased = calculateReturn(
          vaDraft("single", wagesCents, {
            primaryAge: 70,
            ssa1099s: [{ box5NetBenefitsCents: ssGrossCents, box6FederalTaxWithheldCents: 0 }],
          }),
        );
        const withTreasury = calculateReturn(
          vaDraft("single", wagesCents, {
            primaryAge: 70,
            ssa1099s: [{ box5NetBenefitsCents: ssGrossCents, box6FederalTaxWithheldCents: 0 }],
            form1099Ints: [{ id: "t1", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }],
          }),
        );
        const ssDraft = { ssa1099s: [{ box5NetBenefitsCents: ssGrossCents, box6FederalTaxWithheldCents: 0 }] };
        const youngTreasury = calculateReturn(
          vaDraft("single", wagesCents, {
            ...ssDraft,
            primaryAge: 40,
            form1099Ints: [{ id: "t1", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }],
          }),
        );
        const youngBase = calculateReturn(vaDraft("single", wagesCents, { ...ssDraft, primaryAge: 40 }));
        const ageDeduction = (senior: typeof baseIncomeBased, young: typeof baseIncomeBased) =>
          lineCents(young.state.lines, "9") - lineCents(senior.state.lines, "9");
        expect(ageDeduction(withTreasury, youngTreasury)).toBeLessThan(ageDeduction(baseIncomeBased, youngBase));
        expect(lineCents(withTreasury.state.lines, "13")).toBe(0);

        const pre1939 = calculateReturn(vaDraft("single", d(200_000), { primaryAge: 87 }));
        const pre1939Young = calculateReturn(vaDraft("single", d(200_000), { primaryAge: 40 }));
        expect(ageDeduction(pre1939, pre1939Young)).toBe(d(12_000));
        expect(lineCents(pre1939.state.lines, "13")).toBe(0);
      },
    });
    const afagi55k = calculateReturn(vaDraft("single", d(55_000), { primaryAge: 70 }));
    const afagi55kYoung = calculateReturn(vaDraft("single", d(55_000), { primaryAge: 40 }));
    expect(lineCents(afagi55kYoung.state.lines, "9") - lineCents(afagi55k.state.lines, "9")).toBe(d(7_000));
  });

  it("optimizes mutually exclusive Age/Blind benefits vs LITC/EITC for 65+ and blind taxpayers", () => {
    runProperty({
      name: "VA-P4 Age/Blind vs LITC/EITC mutual exclusion",
      runs: 40,
      baseSeed: 0x5641_0004,
      generate: (rng) => ({
        wagesCents: d(rng.int(12_000, 32_000)),
        primaryAge: rng.pick([65, 70]),
        primaryBlind: rng.bool(),
        dependents: rng.int(1, 3),
      }),
      check: ({ wagesCents, primaryAge, primaryBlind, dependents }) => {
        const depList = Array.from({ length: dependents }, () => ({ age: 7, qualifyingChildUnder17: true }));
        const result = calculateReturn(
          vaDraft("hoh", wagesCents, { primaryAge, primaryBlind, federalDependentCredits: { dependents: depList } }),
        );
        const line12 = lineCents(result.state.lines, "12");
        const line13 = lineCents(result.state.lines, "13");
        const line23 = lineCents(result.state.lines, "23");
        const baseExemptions = d(930 * (1 + dependents));
        const fullExemptions = sumSafeCents([baseExemptions, d(800 * (1 + Number(primaryBlind)))]);

        expect(line13).toBe(0);
        if (line23 > 0) {
          expect(line12).toBe(baseExemptions);
        } else {
          expect(line12).toBe(fullExemptions);
        }
        expect(result.invariants).toEqual([]);
      },
    });

    const seniorWithRefEitc = calculateReturn(
      vaDraft("hoh", d(18_000), {
        primaryAge: 66,
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 6, qualifyingChildUnder17: true }],
        },
      }),
    );
    expect(lineCents(seniorWithRefEitc.state.lines, "23")).toBeGreaterThan(0);
    expect(lineCents(seniorWithRefEitc.state.lines, "13")).toBe(0);
    expect(lineCents(seniorWithRefEitc.state.lines, "12")).toBe(d(2 * 930));
    expect(seniorWithRefEitc.state.refundCents).toBe(62_660);
    expect(seniorWithRefEitc.state.refundCents).toBeGreaterThan(0);

    const blindNonSeniorWithEitc = calculateReturn(
      vaDraft("hoh", d(18_000), {
        primaryAge: 40,
        primaryBlind: true,
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 6, qualifyingChildUnder17: true }],
        },
      }),
    );
    expect(lineCents(blindNonSeniorWithEitc.state.lines, "23")).toBeGreaterThan(0);
    expect(lineCents(blindNonSeniorWithEitc.state.lines, "12")).toBe(d(2 * 930));

    const seniorLitcWins = calculateReturn(
      vaDraft("single", d(25_500), {
        primaryAge: 70,
        primaryBlind: true,
        federalDependentCredits: {
          dependents: [
            { age: 18, qualifyingChildUnder17: false },
            { age: 19, qualifyingChildUnder17: false },
          ],
        },
      }),
    );
    expect(lineCents(seniorLitcWins.state.lines, "23")).toBeGreaterThan(0);
    expect(lineCents(seniorLitcWins.state.lines, "13")).toBe(0);
    expect(lineCents(seniorLitcWins.state.lines, "12")).toBe(d(3 * 930));
    expect(seniorLitcWins.state.totalTaxCents).toBe(0);
  });

  it("uses the resident age option on Form 763 and warns MFS seniors on combined AFAGI", () => {
    const seniorEitcExtra = {
      primaryAge: 66,
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [{ age: 6, qualifyingChildUnder17: true }],
      },
    };
    const seniorEitcNr = calculateReturn(
      vaDraft("hoh", d(18_000), {
        ...seniorEitcExtra,
        partYearStates: [{ state: "VA", residency: "nonresident", stateSourceIncomeCents: d(9_000) }],
      }),
    ).stateReturns![0]!;
    expect(seniorEitcNr.formName).toBe("Form 763");
    expect(seniorEitcNr.totalTaxCents).toBe(0);
    expect(lineCents(seniorEitcNr.lines, "15")).toBe(0);
    const seniorGeneralNr = calculateReturn(
      vaDraft("single", d(25_500), {
        primaryAge: 70,
        primaryBlind: true,
        federalDependentCredits: {
          dependents: [
            { age: 18, qualifyingChildUnder17: false },
            { age: 19, qualifyingChildUnder17: false },
          ],
        },
        partYearStates: [{ state: "VA", residency: "nonresident", stateSourceIncomeCents: d(12_750) }],
      }),
    ).stateReturns![0]!;
    expect(lineCents(seniorGeneralNr.lines, "15")).toBe(d(360));
    expect(seniorGeneralNr.taxableIncomeCents).toBeLessThanOrEqual(d(180));
    const mfsSenior = calculateReturn(vaDraft("mfs", d(70_000), { primaryAge: 70 }));
    expect(mfsSenior.state.warnings.some((warning) => warning.code === "VA_MFS_AGE_DEDUCTION_COMBINED_AFAGI")).toBe(true);
    expect(mfsSenior.invariants).toEqual([]);
  });

  it("satisfies all Form 760 line identities and exposes all 15 modeled lines in TaxCalcBench compare", () => {
    runProperty({
      name: "VA-P5 Form 760 line identities and 15/16 compare exposure",
      runs: 50,
      baseSeed: 0x5641_0005,
      generate: (rng) => ({
        status: rng.pick(["single", "hoh", "mfj", "mfs"] as const),
        primaryWagesCents: d(rng.int(10_000, 90_000)),
        spouseWagesCents: d(rng.int(0, 60_000)),
        primaryWhCents: d(rng.int(0, 4_000)),
        spouseWhCents: d(rng.int(0, 3_000)),
        estimatedCents: d(rng.int(0, 1_500)),
        dependents: rng.int(0, 2),
        primaryAge: rng.pick([35, 67]),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({
        status,
        primaryWagesCents,
        spouseWagesCents,
        primaryWhCents,
        spouseWhCents,
        estimatedCents,
        dependents,
        primaryAge,
        roundingMode,
      }) => {
        const w2s = [
          {
            id: "w1",
            owner: "primary" as const,
            employer: "E1",
            box1WagesCents: primaryWagesCents,
            box2FedWithheldCents: 0,
            state: "VA",
            box17StateWithheldCents: primaryWhCents,
          },
          ...(status === "mfj" && spouseWagesCents > 0
            ? [
                {
                  id: "w2",
                  owner: "spouse" as const,
                  employer: "E2",
                  box1WagesCents: spouseWagesCents,
                  box2FedWithheldCents: 0,
                  state: "VA",
                  box17StateWithheldCents: spouseWhCents,
                },
              ]
            : []),
        ];
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: status,
          state: "VA",
          roundingMode,
          primaryAge,
          w2s,
          stateEstimatedPaymentsCents: estimatedCents > 0 ? { VA: estimatedCents } : undefined,
          federalDependentCredits:
            dependents > 0
              ? { dependents: Array.from({ length: dependents }, () => ({ age: 8, qualifyingChildUnder17: true })) }
              : undefined,
        });
        const result = calculateReturn(input);
        const lines = result.state.lines;
        const l9 = lineCents(lines, "9");
        const l11 = lineCents(lines, "11");
        const l12 = lineCents(lines, "12");
        const l13 = lineCents(lines, "13");
        const l14 = lineCents(lines, "14");
        const l15 = lineCents(lines, "15");
        const l16 = lineCents(lines, "16");
        const l17 = lineCents(lines, "17");
        const l18 = lineCents(lines, "18");
        const l23 = lineCents(lines, "23");

        expect(l14).toBe(sumSafeCents([l11, l12, l13]));
        expect(l15).toBe(sumSafeCents([l9, -l14]));
        expect(result.state.taxableIncomeCents).toBe(Math.max(0, l15));
        expect(l18).toBe(Math.max(0, sumSafeCents([l16, -l17])));

        const totalPaymentsAndCredits = sumSafeCents([result.state.withholdingCents, result.state.estimatedPaymentsCents, l23]);
        expect(sumSafeCents([result.state.refundCents, -result.state.amountOwedCents])).toBe(sumSafeCents([totalPaymentsAndCredits, -l18]));
        if (result.state.refundCents > 0 || result.state.amountOwedCents === 0) {
          expect(lineCents(lines, "36")).toBe(result.state.refundCents);
        } else {
          expect(lineCents(lines, "35")).toBe(result.state.amountOwedCents);
        }

        const cells = gradeHousehold("synthetic-va", "va", "<ReturnState/>", input, result, new Map());
        const summary = score(cells, "published");
        expect(summary.total).toBe(16);
        expect(summary.unavailable).toBe(0);
        expect(cells.find((c) => c.label === "VA Form 760 line 26")?.actual).toBe(Math.round(totalPaymentsAndCredits / 100));
        expect(cells.find((c) => c.label === "VA Form 760 line 33")?.actual).toBe(0);
      },
    });
  });

  it("exports a nonzero low-income credit on Form 760 line 23 of the PDF", () => {
    const input = vaDraft("single", d(15_000));
    const result = calculateReturn(input);
    const line23 = lineCents(result.state.lines, "23");
    expect(line23).toBeGreaterThan(0);
    const text = mapVa760Fields(input, result.state, result).text;
    expect(Number(text[VA_760_FIELDS.creditLowIncome])).toBe(Math.round(line23 / 100));
    expect(Number(text[VA_760_FIELDS.totalPayments])).toBe(
      sumSafeCents([
        result.state.withholdingCents,
        result.state.estimatedPaymentsCents,
        line23,
        result.state.lines.find((row) => row.line === "21")?.amountCents ?? 0,
        result.state.lines.find((row) => row.line === "22")?.amountCents ?? 0,
      ]) / 100,
    );
  });

  it("tests Form 760PY zero-tax threshold against full-year VAGI, not part-year VAGI", () => {
    const partYearHighFullYear = calculateReturn(
      vaDraft("single", d(50_000), {
        partYearStates: [{ state: "VA", residency: "part_year", residentDays: 73, stateSourceIncomeCents: d(10_000) }],
      }),
    ).stateReturns![0]!;
    expect(partYearHighFullYear.formName).toBe("Form 760PY");
    expect(partYearHighFullYear.taxableIncomeCents).toBeGreaterThan(0);
    expect(partYearHighFullYear.totalTaxCents).toBeGreaterThan(0);

    const partYearBelowFullYear = calculateReturn(
      vaDraft("single", d(11_000), {
        partYearStates: [{ state: "VA", residency: "part_year", residentDays: 183, stateSourceIncomeCents: d(5_500) }],
      }),
    ).stateReturns![0]!;
    expect(partYearBelowFullYear.totalTaxCents).toBe(0);
  });

  it("applies Spouse Tax Adjustment and refundable Virginia EITC on Form 760PY", () => {
    const jointPy = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "VA",
        w2s: [
          { id: "w1", owner: "primary", employer: "E1", box1WagesCents: d(50_000), box2FedWithheldCents: 0, state: "VA" },
          { id: "w2", owner: "spouse", employer: "E2", box1WagesCents: d(50_000), box2FedWithheldCents: 0, state: "VA" },
        ],
        partYearStates: [{ state: "VA", residency: "part_year", residentDays: 183, stateSourceIncomeCents: d(50_000) }],
      }),
    ).stateReturns![0]!;
    expect(lineCents(jointPy.lines, "17")).toBe(d(259));

    const eitcPy = calculateReturn(
      vaDraft("single", d(15_000), {
        primaryAge: 30,
        earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
        partYearStates: [{ state: "VA", residency: "part_year", residentDays: 183, stateSourceIncomeCents: d(7_500) }],
      }),
    );
    const pyRow = eitcPy.stateReturns![0]!;
    const fullYearVaEitc = Math.round((eitcPy.federal.earnedIncomeCreditCents * 20) / 100);
    const expectedProratedVaEitc = Math.round((fullYearVaEitc * 500) / 1000);
    expect(lineCents(pyRow.lines, "23")).toBe(expectedProratedVaEitc);
    expect(pyRow.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(pyRow.refundCents).toBe(pyRow.refundableCreditsCents ?? 0);
    expect(eitcPy.invariants).toEqual([]);
  });

  it("prorates 2025 refundable EITC (0%/20%/100%, cents/wholeDollar), pre-2025 15% EITC, LITC under FPL, and age-vs-credit election on Form 760PY", () => {
    const eitcDep = {
      primaryAge: 30,
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
      },
    };
    const pyRun = (
      status: FilingStatus,
      wages: number,
      residentDays: number,
      stateSourceIncomeCents: number,
      extra: Partial<TaxReturnInputDraft> = {},
    ) => {
      const res = calculateReturn(
        vaDraft(status, wages, {
          ...extra,
          partYearStates: [{ state: "VA", residency: "part_year", residentDays, stateSourceIncomeCents }],
        }),
      );
      const row = res.stateReturns?.[0];
      expect(row?.formName).toBe("Form 760PY");
      if (!row) throw new Error("missing Form 760PY row");
      return { res, row };
    };

    const at20Cents = pyRun("single", d(15_000), 73, d(3_000), { ...eitcDep, roundingMode: "cents" });
    const full20Cents = Math.round((at20Cents.res.federal.earnedIncomeCreditCents * 20) / 100);
    const exp20Cents = Math.round((full20Cents * 200) / 1000);
    expect(lineCents(at20Cents.row.lines, "23")).toBe(exp20Cents);
    expect(at20Cents.row.totalTaxCents).toBe(0);
    expect(at20Cents.row.refundableCreditsCents).toBeGreaterThan(0);
    expect(at20Cents.row.refundableCreditsCents).toBeLessThanOrEqual(exp20Cents);

    const at20Whole = pyRun("single", d(15_000), 73, d(3_000), { ...eitcDep, roundingMode: "wholeDollar" });
    const full20Whole = Math.round((at20Whole.res.federal.earnedIncomeCreditCents * 20) / 100 / 100) * 100;
    const exp20Whole = Math.round((full20Whole * 200) / 1000 / 100) * 100;
    expect(lineCents(at20Whole.row.lines, "23")).toBe(exp20Whole);
    expect(lineCents(at20Whole.row.lines, "23") % 100).toBe(0);

    const at0 = pyRun("single", d(15_000), 0, 0, eitcDep);
    expect(at0.row.lines.find((line) => line.line === "23")).toBeUndefined();
    expect(at0.row.refundableCreditsCents ?? 0).toBe(0);

    const at100 = pyRun("single", d(15_000), 365, d(15_000), eitcDep);
    expect(lineCents(at100.row.lines, "23")).toBe(full20Cents);

    const at2024 = pyRun("single", d(15_000), 146, d(6_000), { ...eitcDep, taxYear: 2024 });
    const exp2024 = Math.round((Math.round((at2024.res.federal.earnedIncomeCreditCents * 15) / 100) * 400) / 1000);
    expect(lineCents(at2024.row.lines, "23")).toBe(exp2024);
    expect(at2024.row.totalTaxCents).toBe(0);
    expect(at2024.row.refundableCreditsCents ?? 0).toBeGreaterThan(0);

    const litc = pyRun("mfs", d(15_000), 183, d(7_500), { primaryAge: 22, spouseItemizes: true });
    expect(lineCents(litc.row.lines, "23")).toBe(d(150));
    expect(litc.row.totalTaxCents).toBeGreaterThan(0);
    expect(litc.row.refundableCreditsCents ?? 0).toBe(0);

    const overFpl = pyRun("single", d(40_000), 110, d(12_000), { primaryAge: 30 });
    expect(overFpl.row.lines.find((line) => line.line === "23")).toBeUndefined();

    const seniorLitc = pyRun("mfs", d(15_000), 183, d(6_000), { primaryAge: 68, spouseItemizes: true });
    expect(seniorLitc.row.totalTaxCents).toBe(0);
    expect(seniorLitc.row.lines.find((line) => line.line === "23")).toBeUndefined();

    const seniorEitc = pyRun("single", d(48_000), 183, d(9_600), { ...eitcDep, primaryAge: 68 });
    expect(seniorEitc.res.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(seniorEitc.row.lines.find((line) => line.line === "23")).toBeUndefined();
    expect(seniorEitc.row.lines.find((line) => line.line === "13")?.amountCents).toBeGreaterThan(Math.round((d(1_860) * 501) / 1000));
  });
});
