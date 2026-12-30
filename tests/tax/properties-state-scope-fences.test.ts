import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import type { ProvisionalParamEntry } from "../../src/tax/states/provisional-params.js";
import { runProperty } from "../helpers/property-harness.js";

type StateCode =
  | "AL"
  | "AZ"
  | "CA"
  | "HI"
  | "ID"
  | "IL"
  | "IN"
  | "LA"
  | "MA"
  | "MD"
  | "MO"
  | "NC"
  | "NH"
  | "NJ"
  | "NM"
  | "NY"
  | "OH"
  | "OR"
  | "PA"
  | "VA"
  | "WA"
  | "WI";

const dollars = (value: number): number => value * 100;

function base(state: StateCode, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state,
        box1WagesCents: dollars(90_000),
        box2FedWithheldCents: dollars(12_000),
        box3SsWagesCents: dollars(90_000),
        box16StateWagesCents: dollars(90_000),
        box17StateWithheldCents: dollars(3_000),
      },
    ],
    ...overrides,
  };
}

function gate(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  return { result, gate: evaluateExportGate(input, result) };
}

function expectBlocked(input: TaxReturnInputDraft, code: string): void {
  const { result, gate: evaluated } = gate(input);
  expect(result.invariants).toEqual([]);
  expect(evaluated.readiness.status).toBe("draft");
  expect(evaluated.readiness.reasons.map((reason) => reason.code)).toContain(code);
  expect(evaluated.readiness.manualSteps.map((step) => step.code)).toContain(code);
  expect(evaluated.ok).toBe(false);
  if (!evaluated.ok) expect(evaluated.response.status).toBe(422);
}

function expectReady(input: TaxReturnInputDraft): void {
  const { result, gate: evaluated } = gate(input);
  expect(result.invariants).toEqual([]);
  expect(evaluated.readiness.reasons).toEqual([]);
  expect(evaluated.readiness.status).toBe("ready");
  expect(evaluated.ok).toBe(true);
}

describe("unmodeled state taxes fail closed to draft", () => {
  it("property: pre-2023 IL expanded EITC blocks export while CA AMT and NY modifications are calculated", () => {
    runProperty({
      name: "year-unsupported state warnings block",
      runs: 12,
      baseSeed: 0x0b0b_0001,
      generate: (rng) => ({ taxYear: rng.pick([2023, 2024] as const), amountCents: rng.cents(100, 20_000) }),
      check: ({ taxYear, amountCents }) => {
        expectReady(base("CA", { taxYear, isoBargainElementCents: amountCents }));
        expectReady(base("NY", { taxYear, nyModifications: { helpInterestCents: amountCents } }));
      },
    });
    expectBlocked(base("IL", { taxYear: 2022, ilCredits: { childlessAgeException: true } }), "IL_CREDITS_YEAR_UNSUPPORTED");
  });

  it("IL property, educator and use-tax credits stay ready in every supported year", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      expectReady(base("IL", { taxYear, ilCredits: { propertyTaxCents: dollars(8_000), useTaxCents: dollars(100) } }));
    }
    expectReady(base("IL", { taxYear: 2023, ilCredits: { childlessAgeException: true } }));
  });

  it("keeps CA, IL and NY returns ready without the unsupported-year triggers", () => {
    for (const state of ["CA", "IL", "NY"] as const) {
      expectReady(base(state, { taxYear: 2024 }));
      expectReady(base(state));
    }
    expectReady(base("IL", { taxYear: 2024, ilCredits: { propertyTaxCents: 0 } }));
  });

  it("calculates MCTMT for NYC residents with MCTD self-employment over $50,000 and keeps returns ready", () => {
    const nyc = (seCents: number) =>
      base("NY", {
        fedEstimatedPaymentsCents: dollars(30_000),
        nyLocalResidency: { nycFullYearResident: true, useTaxCents: 0 },
        scheduleCNetProfitCents: seCents,
      });
    const { result: bigResult, gate: big } = gate(nyc(dollars(80_000)));
    expect(big.readiness.reasons.map((reason) => reason.code)).not.toContain("NY_MCTMT_NOT_CALCULATED");
    expect(big.readiness.status).toBe("ready");
    expect(bigResult.state.lines.find((row) => row.line === "54b")?.amountCents ?? 0).toBeGreaterThan(0);
    const { gate: small } = gate(nyc(dollars(20_000)));
    expect(small.readiness.reasons.map((reason) => reason.code)).not.toContain("NY_MCTMT_NOT_CALCULATED");
    const { gate: upstate } = gate(base("NY", { scheduleCNetProfitCents: dollars(80_000) }));
    expect(upstate.readiness.reasons.map((reason) => reason.code)).not.toContain("NY_MCTMT_NOT_CALCULATED");
  });

  it("property: MD and IN residents with positive taxable income need county tax", () => {
    runProperty({
      name: "MD and IN local income tax blocks",
      runs: 12,
      baseSeed: 0x0b0b_0002,
      generate: (rng) => ({ wagesCents: rng.cents(dollars(30_000), dollars(400_000)) }),
      check: ({ wagesCents }) => {
        const wages = (state: "MD" | "IN") => base(state, { w2s: [{ ...base(state).w2s![0]!, box1WagesCents: wagesCents }] });
        expectBlocked(wages("MD"), "MD_LOCAL_INCOME_TAX_NOT_INCLUDED");
        expectBlocked(wages("IN"), "IN_COUNTY_INCOME_TAX_NOT_INCLUDED");
      },
    });
  });

  it("keeps MD and IN returns with zero taxable income ready", () => {
    for (const state of ["MD", "IN"] as const) {
      const input = base(state, { w2s: [{ ...base(state).w2s![0]!, box1WagesCents: dollars(1_000), box17StateWithheldCents: 0 }] });
      expect(calculateReturn(input).state.taxableIncomeCents).toBe(0);
      const { gate: evaluated } = gate(input);
      expect(evaluated.readiness.reasons.map((reason) => reason.code)).not.toContain("MD_LOCAL_INCOME_TAX_NOT_INCLUDED");
      expect(evaluated.readiness.reasons.map((reason) => reason.code)).not.toContain("IN_COUNTY_INCOME_TAX_NOT_INCLUDED");
    }
  });

  it("keeps OH, PA and MO local-tax caveats advisory and blocks OR local tax until orLocalResidency is specified", () => {
    for (const state of ["OH", "PA", "MO"] as const) {
      const { result, gate: evaluated } = gate(base(state));
      expect(result.state.warnings.length).toBeGreaterThan(0);
      expect(evaluated.readiness.reasons.map((reason) => reason.code)).not.toContain(result.state.warnings[0]?.code);
      expectReady(base(state));
    }
    const highOr = base("OR", {
      w2s: [
        {
          ...base("OR").w2s![0]!,
          box1WagesCents: dollars(300_000),
          box2FedWithheldCents: dollars(80_000),
          box16StateWagesCents: dollars(300_000),
        },
      ],
    });
    const orResult = calculateReturn(highOr);
    expect(orResult.state.warnings.map((w) => w.code)).toContain("OR_LOCAL_TAX_NOT_INCLUDED");
    expectBlocked(highOr, "OR_LOCAL_TAX_NOT_INCLUDED");
    expectReady({ ...highOr, orLocalResidency: { metroShsResident: false, multnomahPfaResident: false } });
    expectReady({ ...highOr, orLocalResidency: { metroShsResident: true, multnomahPfaResident: false } });
    expectReady(base("OR"));
  });

  it("property: WA capital gains above the deduction block and below it stay ready", () => {
    runProperty({
      name: "WA capital gains excise fence",
      runs: 10,
      baseSeed: 0x0b0b_0003,
      generate: (rng) => ({ gainCents: rng.cents(dollars(600_000), dollars(2_000_000)) }),
      check: ({ gainCents }) => {
        const withGain = (cents: number) =>
          base("WA", {
            capitalLots: [
              { id: "l1", description: "Stock", source: "1099-b", broker: "Broker", term: "long", proceedsCents: cents, costBasisCents: 0 },
            ],
          });
        expectBlocked(withGain(gainCents), "WA_CAPITAL_GAINS_EXCISE_TAX");
        expectReady(withGain(dollars(10_000)));
      },
    });
  });

  it("calculates NH interest and dividends tax in 2024 and stays ready below the exemption or after repeal", () => {
    const interest = (taxYear: 2024 | 2025, cents: number) =>
      base("NH", {
        taxYear,
        fedEstimatedPaymentsCents: dollars(20_000),
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: cents }],
      });
    const blocked = gate(interest(2024, dollars(50_000)));
    expect(blocked.result.state.totalTaxCents).toBeGreaterThan(0);
    expect(blocked.gate.readiness.reasons.map((reason) => reason.code)).not.toContain("NH_INTEREST_DIVIDENDS_TAX");
    expectReady(interest(2024, dollars(1_000)));
    expectReady(interest(2025, dollars(50_000)));
    expect(calculateReturn(interest(2025, dollars(50_000))).state.totalTaxCents).toBe(0);
  });

  it("blocks all 12 promoted fail-open state warnings through filingReadiness and evaluateExportGate", () => {
    const childUnder13 = { age: 6, qualifyingChildUnder17: true, tin: "work_ssn" as const, meetsCitizenshipRequirement: true };
    const childUnder4 = { age: 2, qualifyingChildUnder17: true, tin: "work_ssn" as const, meetsCitizenshipRequirement: true };
    const cases: Array<{ code: string; input: TaxReturnInputDraft }> = [
      {
        code: "STATE_APPORTIONMENT_RATIO_TOTAL",
        input: base("NC", {
          w2s: [
            { ...base("NC").w2s![0]!, id: "w1", state: "NC", box1WagesCents: dollars(50_000), box16StateWagesCents: dollars(50_000) },
            { ...base("NC").w2s![0]!, id: "w2", state: "NY", box1WagesCents: dollars(50_000), box16StateWagesCents: dollars(50_000) },
          ],
          partYearStates: [
            { state: "NC", residency: "part_year", apportionmentRatio: 0.5 },
            { state: "NY", residency: "part_year", apportionmentRatio: 0.8 },
          ],
        }),
      },
      { code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED", input: base("NC", { stateEstimatedPaymentsCents: { CA: dollars(1_000) } }) },
      {
        code: "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED",
        input: base("CA", {
          filingStatus: "mfs",
          spouseItemizes: false,
          form8958: {
            spouseAllocationConfirmed: true,
            wages: { totalCents: dollars(90_000), taxpayerCents: dollars(45_000), spouseCents: dollars(45_000) },
            taxesWithheld: { totalCents: dollars(12_000), taxpayerCents: dollars(6_000), spouseCents: dollars(6_000) },
          },
        }),
      },
      {
        code: "OR_LOCAL_TAX_NOT_INCLUDED",
        input: base("OR", { w2s: [{ ...base("OR").w2s![0]!, box1WagesCents: dollars(300_000), box16StateWagesCents: dollars(300_000) }] }),
      },
      {
        code: "AL_OVERTIME_EXEMPTION_NOT_COMPUTED",
        input: base("AL", { taxYear: 2025, obbbDeductions: { qualifiedOvertimeCents: dollars(5_000) } }),
      },
      { code: "HI_CDCC_QUALIFYING_PERSONS_REQUIRED", input: base("HI", { dependentCareExpensesCents: dollars(3_000) }) },
      {
        code: "HI_FOOD_EXCISE_PRESENCE_REQUIRED",
        input: base("HI", {
          w2s: [{ ...base("HI").w2s![0]!, box1WagesCents: dollars(25_000), box16StateWagesCents: dollars(25_000) }],
          partYearStates: [{ state: "HI", residency: "part_year", apportionmentRatio: 0.5 }],
        }),
      },
      {
        code: "ID_CTC_RESIDENCY_DAYS_REQUIRED",
        input: base("ID", {
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childUnder13] },
          partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.5 }],
        }),
      },
      {
        code: "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED",
        input: base("ID", { partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.5 }] }),
      },
      {
        code: "MA_RESIDENCY_DAYS_REQUIRED",
        input: base("MA", { partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 0.5 }] }),
      },
      {
        code: "NJ_RESIDENCY_MONTHS_REQUIRED",
        input: base("NJ", { partYearStates: [{ state: "NJ", residency: "part_year", apportionmentRatio: 0.5 }] }),
      },
      {
        code: "NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED",
        input: base("NY", {
          w2s: [{ ...base("NY").w2s![0]!, box1WagesCents: dollars(24_000), box16StateWagesCents: dollars(24_000) }],
          nyLocalResidency: { nycFullYearResident: true, useTaxCents: 0 },
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childUnder4, childUnder13] },
          dependentCareExpensesCents: dollars(3_000),
          dependentCareQualifyingPersons: 2,
        }),
      },
      {
        code: "VA_RESIDENCY_DAYS_REQUIRED",
        input: base("VA", { partYearStates: [{ state: "VA", residency: "part_year", apportionmentRatio: 0.5 }] }),
      },
    ];

    for (const { code, input } of cases) {
      expectBlocked(input, code);
    }
  });

  it("auto-blocks any provisional or carried_over PROVISIONAL_2026_PARAMS entry without a manual policy edit", () => {
    const draft = base("OH");
    const result = calculateReturn(draft);
    const advisoryWarningCode = "OH_LOCAL_INCOME_TAX";
    expect(result.state.warnings.some((w) => w.code === advisoryWarningCode)).toBe(true);
    expect(filingReadiness(draft, result).status).toBe("ready");

    for (const status of ["provisional", "carried_over"] as const) {
      const customProvisional: Record<string, ProvisionalParamEntry> = {
        [advisoryWarningCode]: {
          code: advisoryWarningCode,
          state: "AR",
          taxYear: 2026,
          parameter: "SYNTHETIC_PARAM",
          status,
          message: "Synthetic unconfirmed parameter.",
        },
      };
      const readiness = filingReadiness(draft, result, [], { provisionalParams: customProvisional });
      const evaluated = evaluateExportGate(draft, result, [], { provisionalParams: customProvisional });
      expect(readiness.status).toBe("draft");
      expect(readiness.reasons.map((r) => r.code)).toContain(advisoryWarningCode);
      expect(readiness.manualSteps.map((s) => s.code)).toContain(advisoryWarningCode);
      expect(evaluated.ok).toBe(false);
    }

    const confirmedProvisional: Record<string, ProvisionalParamEntry> = {
      [advisoryWarningCode]: {
        code: advisoryWarningCode,
        state: "AR",
        taxYear: 2026,
        parameter: "SYNTHETIC_PARAM",
        status: "confirmed",
        message: "Synthetic confirmed parameter.",
      },
    };
    expect(filingReadiness(draft, result, [], { provisionalParams: confirmedProvisional }).status).toBe("ready");
  });

  it("property: community-property MFS clears STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED when balanced and covering reported withholding, and blocks on missing, 1-cent imbalance, or under-reported totals across AZ, CA, ID, LA, NM, and WI", () => {
    const communityIncomeStates = ["AZ", "CA", "ID", "LA", "NM", "WI"] as const;
    runProperty({
      name: "Community-property MFS state withholding fence",
      runs: 36,
      baseSeed: 0x0b0b_8958,
      generate: (rng) => {
        const state = rng.pick(communityIncomeStates);
        const ownBox17 = rng.int(1, 600_000);
        const spouseBox17 = rng.int(1, 600_000);
        const taxpayerShare = rng.int(0, ownBox17 + spouseBox17);
        return { state, ownBox17, spouseBox17, taxpayerShare, delta: rng.pick([-1, 1] as const) };
      },
      check: ({ state, ownBox17, spouseBox17, taxpayerShare, delta }) => {
        const wages = dollars(90_000);
        const fedWh = dollars(22_000);
        const totalWh = ownBox17 + spouseBox17;
        const mfsBase = (stateWithholding?: NonNullable<TaxReturnInputDraft["form8958"]>["stateWithholding"]): TaxReturnInputDraft =>
          base(state, {
            filingStatus: "mfs",
            spouseItemizes: false,
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Acme",
                state,
                box1WagesCents: wages,
                box2FedWithheldCents: fedWh,
                box16StateWagesCents: wages,
                box17StateWithheldCents: ownBox17,
              },
            ],
            form8958: {
              spouseAllocationConfirmed: true,
              wages: { totalCents: wages * 2, taxpayerCents: wages, spouseCents: wages },
              taxesWithheld: { totalCents: fedWh * 2, taxpayerCents: fedWh, spouseCents: fedWh },
              ...(stateWithholding ? { stateWithholding } : {}),
            },
          });
        const blocked = "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED";

        expectBlocked(mfsBase(), blocked);
        expectBlocked(
          mfsBase({ [state]: { totalCents: totalWh, taxpayerCents: taxpayerShare, spouseCents: totalWh - taxpayerShare + delta } }),
          blocked,
        );
        const shortTotal = ownBox17 - 1;
        expectBlocked(mfsBase({ [state]: { totalCents: shortTotal, taxpayerCents: shortTotal, spouseCents: 0 } }), blocked);
        expectBlocked(mfsBase({ [state]: { ownershipItems: [{ ownership: "taxpayer", amountCents: shortTotal }] } }), blocked);

        const explicitDraft = mfsBase({
          [state]: { totalCents: totalWh, taxpayerCents: taxpayerShare, spouseCents: totalWh - taxpayerShare },
        });
        expectReady(explicitDraft);
        expect(calculateReturn(explicitDraft).state.withholdingCents).toBe(expectedDollars(taxpayerShare));

        const communityDraft = mfsBase({
          [state]: {
            ownershipItems: [
              { ownership: "community", amountCents: ownBox17 },
              { ownership: "community", amountCents: spouseBox17 },
            ],
          },
        });
        expectReady(communityDraft);
        const spouseHalf = Math.floor(totalWh / 2);
        const rawCommunityTaxpayer = totalWh - spouseHalf;
        const community = calculateReturn(communityDraft).state.withholdingCents;
        expect(community).toBe(expectedDollars(rawCommunityTaxpayer));
        expect(Math.abs(rawCommunityTaxpayer - spouseHalf)).toBeLessThanOrEqual(1);

        const separateDraft = mfsBase({
          [state]: {
            ownershipItems: [
              { ownership: "taxpayer", amountCents: ownBox17 },
              { ownership: "spouse", amountCents: spouseBox17 },
            ],
          },
        });
        expectReady(separateDraft);
        expect(calculateReturn(separateDraft).state.withholdingCents).toBe(expectedDollars(ownBox17));
      },
    });
  });
});

function expectedDollars(cents: number): number {
  return Math.round(cents / 100) * 100;
}
