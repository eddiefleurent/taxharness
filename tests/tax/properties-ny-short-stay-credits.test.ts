import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const halfUp = (value: number): number => Math.floor(value + 0.5 + 1e-9);

function mcpPayload(tool: "taxharness_validate" | "taxharness_calculate", input: TaxReturnInputDraft) {
  return JSON.parse(dispatchToolCall(tool, { input }).content[0]?.text ?? "{}") as {
    filingReadiness?: string;
    blockingReasons?: Array<{ code: string; message: string }>;
  };
}

function nycEicRateOracle(nyAgiDollars: number): number {
  if (nyAgiDollars < 5_000) return 0.3;
  if (nyAgiDollars < 7_500) return Math.round((0.3 - (nyAgiDollars - 4_999) * 0.00002) * 10_000) / 10_000;
  if (nyAgiDollars < 15_000) return 0.25;
  if (nyAgiDollars < 17_500) return Math.round((0.25 - (nyAgiDollars - 14_999) * 0.00002) * 10_000) / 10_000;
  if (nyAgiDollars < 20_000) return 0.2;
  if (nyAgiDollars < 22_500) return Math.round((0.2 - (nyAgiDollars - 19_999) * 0.00002) * 10_000) / 10_000;
  if (nyAgiDollars < 40_000) return 0.15;
  if (nyAgiDollars < 42_500) return Math.round((0.15 - (nyAgiDollars - 39_999) * 0.00002) * 10_000) / 10_000;
  return 0.1;
}

function ratio4Oracle(periodDollars: number, fullYearDollars: number): number {
  if (periodDollars <= 0) return 0;
  if (fullYearDollars <= 0 || periodDollars >= fullYearDollars) return 1;
  return halfUp((periodDollars / fullYearDollars) * 10_000) / 10_000;
}

function lowWageSingle(
  nyLocalResidency: TaxReturnInputDraft["nyLocalResidency"],
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NY",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        state: "NY",
        box1WagesCents: dollars(10_000),
        box2FedWithheldCents: 0,
        box16StateWagesCents: dollars(10_000),
        box17StateWithheldCents: dollars(200),
        box19NycWithheldCents: dollars(100),
      },
    ],
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
    nyLocalResidency,
    ...overrides,
  };
}

describe("NY short-stay NYC earned income credit and refundable care credit safeguards", () => {
  it("distinguishes omitted, explicit zero, negative, and positive independent NYC NY AGI on the $10k wages / $2k taxable case", () => {
    const omitted = lowWageSingle({ nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: dollars(2_000) });
    const omittedRes = calculateReturn(omitted);
    const omittedGate = filingReadiness(omitted, omittedRes);
    expect(omittedRes.invariants).toEqual([]);
    expect(omittedGate.status).toBe("draft");
    expect(omittedGate.reasons.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);
    expect(omittedGate.reasons[0]?.message).toContain("nycPartYearNyAgiCents");
    expect(omittedGate.reasons[0]?.message).toContain("Form IT-215 Worksheet C");
    expect(omittedRes.state.lines.find((l) => l.line === "70")).toBeUndefined();

    const zeroTaxableOmittedAgi = lowWageSingle({ nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: 0 });
    const zeroTaxableGate = filingReadiness(zeroTaxableOmittedAgi, calculateReturn(zeroTaxableOmittedAgi));
    expect(zeroTaxableGate.status).toBe("draft");
    expect(zeroTaxableGate.reasons.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);

    for (const explicitNonPositive of [0, -dollars(500)]) {
      const draft = lowWageSingle({
        nycPartYearResident: true,
        nycMonthsResident: 0,
        nycPartYearTaxableIncomeCents: dollars(2_000),
        nycPartYearNyAgiCents: explicitNonPositive,
      });
      const res = calculateReturn(draft);
      expect(filingReadiness(draft, res).status).toBe("ready");
      expect(res.state.lines.find((l) => l.line === "70")).toBeUndefined();
      expect(res.state.lines.find((l) => l.line === "69")).toBeUndefined();
      expect(res.state.lines.find((l) => l.line === "48")).toBeUndefined();
      expect(mcpPayload("taxharness_validate", draft).filingReadiness).toBe("ready");
    }

    const independentAgi = lowWageSingle({
      nycPartYearResident: true,
      nycMonthsResident: 0,
      nycPartYearTaxableIncomeCents: dollars(2_000),
      nycPartYearNyAgiCents: dollars(3_500),
    });
    const independentRes = calculateReturn(independentAgi);
    const fedEicDollars = (independentRes.federal.earnedIncomeCreditCents ?? 0) / 100;
    const tentativeNycEic = halfUp(fedEicDollars * nycEicRateOracle(10_000));
    const expectedNycEic = halfUp(tentativeNycEic * ratio4Oracle(3_500, 10_000));
    const ifAssumedTaxable = halfUp(tentativeNycEic * ratio4Oracle(2_000, 10_000));
    expect(expectedNycEic).not.toBe(ifAssumedTaxable);
    expect(filingReadiness(independentAgi, independentRes).status).toBe("ready");
    expect(independentRes.state.lines.find((l) => l.line === "70")?.amountCents).toBe(dollars(expectedNycEic));
    expect(independentRes.state.lines.find((l) => l.line === "69")).toBeUndefined();
    expect(independentRes.state.lines.find((l) => l.line === "69a")?.amountCents).toBe(halfUp(2_000 * 0.00171) * 100);
    expect(mcpPayload("taxharness_calculate", independentAgi).filingReadiness).toBe("ready");
  });

  it("handles Form IT-203 part-year NY + 0-month NYC stay with EITC across readiness, MCP, and IT-203 line 61", () => {
    const partYearStates: TaxReturnInputDraft["partYearStates"] = [
      { state: "NY", residency: "part_year", startDate: "2025-09-20", endDate: "2025-09-30", apportionmentRatio: 0.25 },
      { state: "NJ", residency: "part_year", startDate: "2025-01-01", endDate: "2025-09-19", apportionmentRatio: 0.75, residentMonths: 9 },
    ];
    const basePartYear = (nyLocalResidency: TaxReturnInputDraft["nyLocalResidency"]) => lowWageSingle(nyLocalResidency, { partYearStates });

    const omitted = basePartYear({ nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: dollars(2_000) });
    const omittedRes = calculateReturn(omitted);
    expect(filingReadiness(omitted, omittedRes).reasons.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);
    expect(mcpPayload("taxharness_validate", omitted).blockingReasons?.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);

    const explicitZero = basePartYear({
      nycPartYearResident: true,
      nycMonthsResident: 0,
      nycPartYearTaxableIncomeCents: dollars(2_000),
      nycPartYearNyAgiCents: 0,
    });
    const zeroRes = calculateReturn(explicitZero);
    const zeroNy = zeroRes.stateReturns?.find((r) => r.code === "NY");
    expect(filingReadiness(explicitZero, zeroRes).status).toBe("ready");

    const positiveAgi = basePartYear({
      nycPartYearResident: true,
      nycMonthsResident: 0,
      nycPartYearTaxableIncomeCents: dollars(2_000),
      nycPartYearNyAgiCents: dollars(2_500),
    });
    const posRes = calculateReturn(positiveAgi);
    const posNy = posRes.stateReturns?.find((r) => r.code === "NY");
    const fedEicDollars = (posRes.federal.earnedIncomeCreditCents ?? 0) / 100;
    const expectedNycEicCents = dollars(halfUp(halfUp(fedEicDollars * nycEicRateOracle(10_000)) * ratio4Oracle(2_500, 10_000)));
    expect(filingReadiness(positiveAgi, posRes).status).toBe("ready");
    expect(posNy?.lines.find((l) => l.line === "60")).toBeUndefined();
    expect(posNy?.lines.find((l) => l.line === "60a")?.amountCents).toBe(halfUp(2_000 * 0.00171) * 100);
    expect(
      (posNy?.lines.find((l) => l.line === "61")?.amountCents ?? 0) - (zeroNy?.lines.find((l) => l.line === "61")?.amountCents ?? 0),
    ).toBe(expectedNycEicCents);
    expect(mcpPayload("taxharness_calculate", positiveAgi).filingReadiness).toBe("ready");

    const conflictDate = basePartYear({
      nycPartYearResident: true,
      nycMonthsResident: 1,
      nycPartYearTaxableIncomeCents: dollars(2_000),
      nycPartYearNyAgiCents: dollars(2_500),
    });
    expect(filingReadiness(conflictDate, calculateReturn(conflictDate)).reasons.map((r) => r.code)).toContain(
      "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
    );
  });

  it("does not block ineligible households when nycPartYearNyAgiCents is omitted on a 0-month stay", () => {
    const ineligibleCases: ReadonlyArray<readonly [string, TaxReturnInputDraft]> = [
      [
        "childless filer not meeting EIC age/residency",
        lowWageSingle(
          { nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: dollars(2_000) },
          { earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false } },
        ),
      ],
      [
        "high-wage filer above EIC phaseout",
        lowWageSingle(
          { nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: dollars(2_000) },
          {
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Employer",
                state: "NY",
                box1WagesCents: dollars(95_000),
                box2FedWithheldCents: dollars(15_000),
                box16StateWagesCents: dollars(95_000),
                box17StateWithheldCents: dollars(4_000),
              },
            ],
          },
        ),
      ],
      [
        "investment income above federal EIC limit",
        lowWageSingle(
          { nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: dollars(2_000) },
          { form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: dollars(15_000) }] },
        ),
      ],
    ];
    for (const [label, draft] of ineligibleCases) {
      const res = calculateReturn(draft);
      const gate = filingReadiness(draft, res);
      expect(res.federal.earnedIncomeCreditCents ?? 0, label).toBe(0);
      expect(gate.status, label).toBe("ready");
      expect(gate.reasons, label).toEqual([]);
      expect(
        res.state.lines.find((l) => l.line === "70"),
        label,
      ).toBeUndefined();
    }
  });

  it("blocks and computes refundable part-year NYC child care credit (Form IT-216 Worksheet 2) on 0-month stays", () => {
    const familyDraft = (nyLocalResidency: TaxReturnInputDraft["nyLocalResidency"]): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      state: "NY",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          state: "NY",
          box1WagesCents: dollars(20_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: dollars(20_000),
          box17StateWithheldCents: dollars(300),
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [
          {
            age: 2,
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn",
            eicDetails: {
              qualifyingForEic: true,
              firstName: "Child",
              lastName: "Synthetic",
              ssn: "900-11-2201",
              birthYear: 2023,
              relationship: "Daughter",
              monthsInUs: 12,
              youngerChild: true,
            },
          },
        ],
      },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
      dependentCareExpensesCents: dollars(3_000),
      dependentCareQualifyingPersons: 1,
      nyLocalResidency,
    });

    const missingFedAgi = familyDraft({
      nycPartYearResident: true,
      nycMonthsResident: 0,
      nycPartYearTaxableIncomeCents: dollars(2_000),
      nycPartYearNyAgiCents: dollars(4_000),
    });
    const missingFedRes = calculateReturn(missingFedAgi);
    const missingFedGate = filingReadiness(missingFedAgi, missingFedRes);
    expect(missingFedGate.status).toBe("draft");
    expect(missingFedGate.reasons.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);
    expect(missingFedGate.reasons[0]?.message).toContain("nycPartYearFederalAgiCents");
    expect(missingFedGate.reasons[0]?.message).toContain("Form IT-216 Worksheet 2");

    const zeroFedAgi = familyDraft({
      nycPartYearResident: true,
      nycMonthsResident: 0,
      nycPartYearTaxableIncomeCents: dollars(2_000),
      nycPartYearNyAgiCents: dollars(4_000),
      nycPartYearFederalAgiCents: 0,
    });
    const zeroFedRes = calculateReturn(zeroFedAgi);
    expect(filingReadiness(zeroFedAgi, zeroFedRes).status).toBe("ready");
    const nysCdccOnlyCents = zeroFedRes.state.lines.find((l) => l.line === "64")?.amountCents ?? 0;
    const nonrefCareCents = zeroFedRes.state.lines.find((l) => l.line === "53")?.amountCents ?? 0;
    expect(nonrefCareCents).toBeGreaterThan(0);

    const positiveFedAgi = familyDraft({
      nycPartYearResident: true,
      nycMonthsResident: 0,
      nycPartYearTaxableIncomeCents: dollars(2_000),
      nycPartYearNyAgiCents: dollars(4_000),
      nycPartYearFederalAgiCents: dollars(5_000),
    });
    const posFedRes = calculateReturn(positiveFedAgi);
    expect(filingReadiness(positiveFedAgi, posFedRes).status).toBe("ready");
    const fullYearRes = calculateReturn(familyDraft({ nycFullYearResident: true }));
    const fullNycCdccCents = (fullYearRes.state.lines.find((l) => l.line === "64")?.amountCents ?? 0) - nysCdccOnlyCents;
    const remainingCareCents = fullNycCdccCents - nonrefCareCents;
    const expectedRefundableNycCdccDollars = halfUp((remainingCareCents / 100) * ratio4Oracle(5_000, 20_000));
    expect((posFedRes.state.lines.find((l) => l.line === "64")?.amountCents ?? 0) - nysCdccOnlyCents).toBe(
      dollars(expectedRefundableNycCdccDollars),
    );
  });

  it("matches the independent Form IT-215 Worksheet C oracle across 2022–2026 for full-year, partial-year, and 0-month stays", () => {
    runProperty({
      name: "ny-short-stay-and-part-year-nyc-eic-oracle",
      baseSeed: 20261228,
      runs: 50,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(6_000, 14_000),
        mode: rng.pick(["full_year", "part_positive_months", "short_stay_zero_months"] as const),
        months: rng.int(1, 11),
        taxableDollars: rng.int(0, 6_000),
        agiMode: rng.pick(["omitted", "zero", "negative", "positive", "above_full"] as const),
        positiveAgiDollars: rng.int(500, 14_000),
        eligible: rng.bool(),
      }),
      check: ({ taxYear, wages, mode, months, taxableDollars, agiMode, positiveAgiDollars, eligible }) => {
        const nycNyAgiCents =
          agiMode === "omitted"
            ? undefined
            : agiMode === "zero"
              ? 0
              : agiMode === "negative"
                ? -dollars(400)
                : agiMode === "above_full"
                  ? dollars(wages + 1_500)
                  : dollars(positiveAgiDollars);
        const nyLocalResidency: TaxReturnInputDraft["nyLocalResidency"] =
          mode === "full_year"
            ? { nycFullYearResident: true }
            : {
                nycPartYearResident: true,
                nycMonthsResident: mode === "short_stay_zero_months" ? 0 : months,
                nycPartYearTaxableIncomeCents: dollars(taxableDollars),
                ...(nycNyAgiCents !== undefined ? { nycPartYearNyAgiCents: nycNyAgiCents } : {}),
              };
        const draft = lowWageSingle(nyLocalResidency, {
          taxYear,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Employer",
              state: "NY",
              box1WagesCents: dollars(wages),
              box2FedWithheldCents: 0,
              box16StateWagesCents: dollars(wages),
              box17StateWithheldCents: dollars(200),
            },
          ],
          earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: eligible },
        });
        const res = calculateReturn(draft);
        const gate = filingReadiness(draft, res);
        const fedEicDollars = (res.federal.earnedIncomeCreditCents ?? 0) / 100;
        const tentativeNycEic = fedEicDollars > 0 ? halfUp(fedEicDollars * nycEicRateOracle(wages)) : 0;
        const expectedRatio =
          mode === "full_year"
            ? 1
            : nycNyAgiCents === undefined
              ? halfUp(((mode === "short_stay_zero_months" ? 0 : months) / 12) * 10_000) / 10_000
              : ratio4Oracle(nycNyAgiCents / 100, wages);
        const expectedLine70 = halfUp(tentativeNycEic * expectedRatio);
        const expectBlocked = mode === "short_stay_zero_months" && tentativeNycEic > 0 && agiMode === "omitted";

        expect(res.invariants).toEqual([]);
        expect((res.state.lines.find((l) => l.line === "70")?.amountCents ?? 0) / 100).toBe(expectedLine70);
        expect(gate.reasons.some((r) => r.code === "NY_PART_YEAR_LOCAL_INCOME_REQUIRED")).toBe(expectBlocked);
        expect(gate.status).toBe(expectBlocked ? "draft" : "ready");
        if (mode === "short_stay_zero_months") {
          expect(res.state.lines.find((l) => l.line === "69")).toBeUndefined();
          expect(res.state.lines.find((l) => l.line === "48")).toBeUndefined();
        } else if (mode === "full_year") {
          expect(res.state.lines.find((l) => l.line === "69")?.amountCents).toBe(dollars(63));
        }
      },
    });
  });
});
