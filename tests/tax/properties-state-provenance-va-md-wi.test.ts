import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn, type LineProvenance } from "../../src/tax/engine.js";

function payloadOf<T>(result: { content: Array<{ text?: string }>; isError?: boolean }): T {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

function checkStateDagAndSources(
  input: TaxReturnInput,
  lines: readonly LineProvenance[],
  federalLines: readonly LineProvenance[] = [],
): void {
  const known = new Set<string>();
  for (const fedLine of federalLines) {
    for (const step of fedLine.steps) known.add(step.id);
  }
  const doc = input as unknown as Record<string, unknown>;
  for (const line of lines) {
    for (const fact of line.given) {
      const m = /^input\.(\w+)(?:\[(\d+)\])?/.exec(fact.source);
      expect(m, `given source ${fact.source}`).not.toBeNull();
      expect(Object.keys(doc), `missing input.${m![1]}`).toContain(m![1]);
      if (m![2] !== undefined) expect(Number(m![2])).toBeLessThan((doc[m![1]!] as unknown[]).length);
      expect(known.has(fact.id), `duplicate fact id ${fact.id}`).toBe(false);
      known.add(fact.id);
    }
    for (const assumed of line.assumed) {
      expect(known.has(assumed.id), `duplicate assumed id ${assumed.id}`).toBe(false);
      known.add(assumed.id);
    }
    for (const step of line.steps) {
      if (step === line.steps.at(-1)) expect(step.from.length, `${line.line}/${step.id} empty inputs`).toBeGreaterThan(0);
      for (const ref of step.from) expect(known.has(ref), `${line.line}/${step.id} dangling ref ${ref}`).toBe(true);
      expect(known.has(step.id), `duplicate step id ${step.id}`).toBe(false);
      known.add(step.id);
    }
  }
}

function lineByKey(lines: readonly LineProvenance[], key: string): LineProvenance {
  const hit = lines.find((l) => l.line === key);
  if (!hit) throw new Error(`missing provenance line ${key}`);
  return hit;
}

function stepRefs(line: LineProvenance): string[] {
  return line.steps.flatMap((s) => s.from);
}

const WI_EITC_RATE_CASES: ReadonlyArray<readonly [number, string]> = [
  [1, "4%"],
  [2, "11%"],
  [3, "34%"],
  [4, "34%"],
];

const WI_RENTER_CAP_TABLE: ReadonlyArray<readonly [TaxReturnInput["filingStatus"], boolean, string]> = [
  ["single", false, "$300"],
  ["single", true, "$300"],
  ["mfj", false, "$300"],
  ["mfj", true, "$300"],
  ["hoh", false, "$300"],
  ["hoh", true, "$150"],
  ["mfs", false, "$150"],
  ["mfs", true, "$150"],
];

describe("VA, MD, and WI state line provenance", () => {
  it("resolves VA explain_line('agi') to Form 760 line 9 instead of spouse STA line 17a", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          taxYear: fc.constantFrom(2023 as const, 2024 as const, 2025 as const),
          primaryDollars: fc.integer({ min: 30_000, max: 140_000 }),
          spouseDollars: fc.integer({ min: 15_000, max: 120_000 }),
          jointInterestDollars: fc.integer({ min: 0, max: 6_000 }),
        }),
        async ({ taxYear, primaryDollars, spouseDollars, jointInterestDollars }) => {
          const input = TaxReturnInputSchema.parse({
            taxYear,
            filingStatus: "mfj",
            state: "VA",
            w2s: [
              { id: "w-p", owner: "primary", employer: "P", box1WagesCents: primaryDollars * 100, box2FedWithheldCents: 0, state: "VA" },
              { id: "w-s", owner: "spouse", employer: "S", box1WagesCents: spouseDollars * 100, box2FedWithheldCents: 0, state: "VA" },
            ],
            form1099Ints:
              jointInterestDollars > 0 ? [{ id: "i-j", owner: "joint", payer: "B", box1InterestCents: jointInterestDollars * 100 }] : [],
          });
          const result = calculateReturn(input);
          const vagiLine = result.state.lines.find((l) => l.line === "9");
          const staSpouseLine = result.state.lines.find((l) => l.line === "17a");
          expect(vagiLine?.line).toBe("9");
          expect(staSpouseLine?.line).toBe("17a");
          expect(staSpouseLine!.amountCents).not.toBe(vagiLine!.amountCents);

          const explainedAgi = payloadOf<{ line: LineProvenance }>(
            dispatchReasoningTool("taxharness_explain_line", { input, state: "VA", line: "agi" }),
          ).line;
          expect(explainedAgi.form).toBe("Form 760");
          expect(explainedAgi.amountCents).toBe(vagiLine!.amountCents);
          expect(explainedAgi.steps[0]!.citation).toContain("line 9");
          expect(explainedAgi.steps[0]!.citation).not.toContain("17a");

          const explained17a = payloadOf<{ line: LineProvenance }>(
            dispatchReasoningTool("taxharness_explain_line", { input, state: "VA", line: "17a" }),
          ).line;
          expect(explained17a.amountCents).toBe(staSpouseLine!.amountCents);
          const vaProv = buildReturnProvenance(input, result).states.VA!;
          checkStateDagAndSources(input, vaProv);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("cites 1099-INT Box 3 and 1099-DIV U.S. obligation dividends for MD 502SU ab", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          taxYear: fc.constantFrom(2023 as const, 2024 as const, 2025 as const),
          wagesDollars: fc.integer({ min: 40_000, max: 120_000 }),
          treasuryIntDollars: fc.integer({ min: 0, max: 10_000 }),
          treasuryDivDollars: fc.integer({ min: 0, max: 10_000 }),
        }),
        async ({ taxYear, wagesDollars, treasuryIntDollars, treasuryDivDollars }) => {
          const input = TaxReturnInputSchema.parse({
            taxYear,
            filingStatus: "single",
            state: "MD",
            w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wagesDollars * 100, box2FedWithheldCents: 0, state: "MD" }],
            form1099Ints:
              treasuryIntDollars > 0
                ? [{ id: "i1", owner: "primary", payer: "T", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryIntDollars * 100 }]
                : [],
            form1099Divs:
              treasuryDivDollars > 0
                ? [
                    {
                      id: "d1",
                      owner: "primary",
                      payer: "F",
                      box1aOrdinaryDividendsCents: treasuryDivDollars * 100,
                      usTreasuryDividendCents: treasuryDivDollars * 100,
                    },
                  ]
                : [],
          });
          const result = calculateReturn(input);
          const prov = buildReturnProvenance(input, result);
          const mdProv = prov.states.MD!;
          checkStateDagAndSources(input, mdProv, prov.federal);
          const line = lineByKey(mdProv, "502SU ab");
          expect(line.amountCents).toBe((treasuryIntDollars + treasuryDivDollars) * 100);
          expect(stepRefs(line).join("|")).not.toContain("taxable-income");
          if (treasuryIntDollars > 0) {
            expect(line.given.some((g) => g.source === "input.form1099Ints[0]" && g.amountCents === treasuryIntDollars * 100)).toBe(true);
          }
          if (treasuryDivDollars > 0) {
            expect(line.given.some((g) => g.source === "input.form1099Divs[0]" && g.amountCents === treasuryDivDollars * 100)).toBe(true);
          }
          if (treasuryIntDollars === 0 && treasuryDivDollars === 0) {
            expect(line.assumed.some((a) => a.statement.includes("No U.S. Treasury interest or dividends"))).toBe(true);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("excludes spouse 1099-INT Box 3 on MFS MD 502SU ab to match stateFilingInput", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "MD",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 60_000_00, box2FedWithheldCents: 0, state: "MD" }],
      form1099Ints: [
        { id: "i-p", owner: "primary", payer: "T1", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_200_00 },
        { id: "i-s", owner: "spouse", payer: "T2", box1InterestCents: 0, box3UsTreasuryInterestCents: 2_500_00 },
      ],
    });
    const result = calculateReturn(input);
    const prov = buildReturnProvenance(input, result);
    const mdProv = prov.states.MD!;
    checkStateDagAndSources(input, mdProv, prov.federal);
    const line = lineByKey(mdProv, "502SU ab");
    expect(line.amountCents).toBe(1_200_00);
    expect(line.given.some((g) => g.source === "input.form1099Ints[0]" && g.amountCents === 1_200_00)).toBe(true);
    expect(line.given.some((g) => g.source === "input.form1099Ints[1]")).toBe(false);
  });

  it("links WI line 30 to Form 1040 line 27a and matches statutory child tiers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          taxYear: fc.constantFrom(2023 as const, 2024 as const, 2025 as const),
          rateCase: fc.constantFrom(...WI_EITC_RATE_CASES),
          wagesDollars: fc.integer({ min: 14_000, max: 30_000 }),
        }),
        async ({ taxYear, rateCase: [children, expectedPct], wagesDollars }) => {
          const dependents = Array.from({ length: children }, () => ({
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn" as const,
          }));
          const input = TaxReturnInputSchema.parse({
            taxYear,
            filingStatus: "single",
            state: "WI",
            w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wagesDollars * 100, box2FedWithheldCents: 0, state: "WI" }],
            federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents },
            earnedIncomeCredit: { allRequiredSsnsValidForEmployment: true, qualifyingChildrenCount: children },
          });
          const result = calculateReturn(input);
          const fedEic = result.federal.earnedIncomeCreditCents ?? 0;
          expect(fedEic).toBeGreaterThan(0);
          const prov = buildReturnProvenance(input, result);
          const wiProv = prov.states.WI!;
          checkStateDagAndSources(input, wiProv, prov.federal);
          const fedLine27a = prov.federal.find((l) => l.form === "Form 1040" && l.line === "27a")!;
          const line30 = lineByKey(wiProv, "30");
          expect(stepRefs(line30).join("|")).not.toContain("taxable-income");
          expect(stepRefs(line30)).toContain(fedLine27a.steps.at(-1)!.id);
          expect(line30.given.some((g) => g.source === "input.earnedIncomeCredit")).toBe(false);
          expect(line30.given.some((g) => g.amountCents === fedEic)).toBe(false);
          expect(line30.steps[0]!.statement).toContain(expectedPct);
          expect(line30.steps[0]!.statement).toContain("f1040.27a");
          expect(line30.steps[0]!.citation).toContain("Form 1040 line 27a");
        },
      ),
      { numRuns: 20 },
    );
  });

  it("explains the 12% rate, heat factor, and statutory cap for WI line 16a renter credit", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          capCase: fc.constantFrom(...WI_RENTER_CAP_TABLE),
          wiRentHeatIncluded: fc.boolean(),
          rentDollars: fc.integer({ min: 3_000, max: 18_000 }),
        }),
        async ({ capCase: [filingStatus, wiMarriedHeadOfHousehold, expectedCap], wiRentHeatIncluded, rentDollars }) => {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus,
            state: "WI",
            wiRentPaidCents: rentDollars * 100,
            wiRentHeatIncluded,
            ...(filingStatus === "hoh" ? { wiMarriedHeadOfHousehold } : {}),
            w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 60_000_00, box2FedWithheldCents: 0, state: "WI" }],
          });
          const result = calculateReturn(input);
          const wiProv = buildReturnProvenance(input, result).states.WI!;
          checkStateDagAndSources(input, wiProv);
          const line16a = lineByKey(wiProv, "16a");
          const expectedPct = wiRentHeatIncluded ? "20%" : "25%";
          const expectedHeat = wiRentHeatIncluded ? "heat included" : "heat not included";
          const stmt = line16a.steps[0]!.statement;
          expect(stmt).toContain("12%");
          expect(stmt).toContain(expectedPct);
          expect(stmt).toContain(expectedHeat);
          expect(stmt).toContain(expectedCap);
          expect(line16a.given[0]!.source).toBe("input.wiRentPaidCents");
        },
      ),
      { numRuns: 24 },
    );
  });

  it("links VA line 4 AFAGI upstream to Form 1040 AGI and Social Security instead of filingStatus", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          filingStatus: fc.constantFrom("single" as const, "mfj" as const),
          primaryAge: fc.integer({ min: 65, max: 80 }),
          spouseSenior: fc.boolean(),
          excessDollars: fc.integer({ min: 2_000, max: 35_000 }),
        }),
        async ({ filingStatus, primaryAge, spouseSenior, excessDollars }) => {
          const isMfj = filingStatus === "mfj";
          const thresholdDollars = isMfj ? 75_000 : 50_000;
          const wagesDollars = thresholdDollars + excessDollars;
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus,
            state: "VA",
            primaryAge,
            ...(isMfj ? { spouseAge: spouseSenior ? 67 : 60 } : {}),
            w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: wagesDollars * 100, box2FedWithheldCents: 0, state: "VA" }],
          });
          const result = calculateReturn(input);
          const prov = buildReturnProvenance(input, result);
          const vaProv = prov.states.VA!;
          checkStateDagAndSources(input, vaProv, prov.federal);
          const fedAgi = prov.federal.find((l) => l.form === "Form 1040" && (l.line === "11a" || l.line === "11"))!;
          const line4 = lineByKey(vaProv, "4");
          expect(stepRefs(line4).join("|")).not.toContain("taxable-income");
          expect(stepRefs(line4)).toContain(fedAgi.steps.at(-1)!.id);
          const filingStatusFact = line4.given.find((g) => g.source === "input.filingStatus");
          expect(filingStatusFact?.amountCents).toBeUndefined();
          const stmt = line4.steps[0]!.statement;
          expect(stmt).toContain("AFAGI");
          expect(stmt).toContain(isMfj ? "$75,000" : "$50,000");
          expect(stmt).toContain("$12,000");
          expect(stmt).toContain("$1 for $1");
          expect(line4.given.some((g) => g.source === "input.primaryAge")).toBe(true);
          if (isMfj && spouseSenior) expect(line4.given.some((g) => g.source === "input.spouseAge")).toBe(true);
        },
      ),
      { numRuns: 20 },
    );

    const ssInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      primaryAge: 68,
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 55_000_00, box2FedWithheldCents: 0, state: "VA" }],
      ssa1099s: [{ id: "ss1", owner: "primary", box5NetBenefitsCents: 20_000_00 }],
    });
    const ssResult = calculateReturn(ssInput);
    expect(ssResult.federal.socialSecurityTaxableCents).toBeGreaterThan(0);
    const ssProv = buildReturnProvenance(ssInput, ssResult);
    checkStateDagAndSources(ssInput, ssProv.states.VA!, ssProv.federal);
    const fed6b = ssProv.federal.find((l) => l.form === "Form 1040" && l.line === "6b")!;
    const ssLine4 = lineByKey(ssProv.states.VA!, "4");
    expect(stepRefs(ssLine4)).toContain(fed6b.steps.at(-1)!.id);

    const youngInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      primaryAge: 40,
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 60_000_00, box2FedWithheldCents: 0, state: "VA" }],
    });
    const youngLine4 = lineByKey(buildReturnProvenance(youngInput, calculateReturn(youngInput)).states.VA!, "4");
    expect(stepRefs(youngLine4).join("|")).not.toContain("taxable-income");
    expect(youngLine4.assumed.some((a) => a.statement.includes("No qualifying taxpayer age 65+"))).toBe(true);
  });

  it("cites spouse 1099-R pension income directly on VA line 17a", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "VA",
      w2s: [{ id: "w-p", owner: "primary", employer: "P", box1WagesCents: 80_000_00, box2FedWithheldCents: 0, state: "VA" }],
      form1099Rs: [
        {
          id: "r-s",
          owner: "spouse",
          payer: "Pension Plan",
          box1GrossDistributionCents: 24_000_00,
          box2aTaxableAmountCents: 24_000_00,
          box7DistributionCode: "7",
        },
      ],
    });
    const result = calculateReturn(input);
    const prov = buildReturnProvenance(input, result);
    const vaProv = prov.states.VA!;
    checkStateDagAndSources(input, vaProv, prov.federal);
    const line17a = lineByKey(vaProv, "17a");
    expect(line17a.given.some((g) => g.source === "input.form1099Rs[0]" && g.amountCents === 24_000_00)).toBe(true);
  });

  it("attributes spouse income and 50/50 joint split on VA line 17a", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          primaryDollars: fc.integer({ min: 35_000, max: 110_000 }),
          spouseDollars: fc.integer({ min: 15_000, max: 90_000 }),
          jointIntDollars: fc.integer({ min: 500, max: 8_000 }),
          jointDivDollars: fc.integer({ min: 500, max: 8_000 }),
        }),
        async ({ primaryDollars, spouseDollars, jointIntDollars, jointDivDollars }) => {
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "VA",
            w2s: [
              { id: "w-p", owner: "primary", employer: "P", box1WagesCents: primaryDollars * 100, box2FedWithheldCents: 0, state: "VA" },
              { id: "w-s", owner: "spouse", employer: "S", box1WagesCents: spouseDollars * 100, box2FedWithheldCents: 0, state: "VA" },
            ],
            form1099Ints: [{ id: "i-j", owner: "joint", payer: "B", box1InterestCents: jointIntDollars * 100 }],
            form1099Divs: [{ id: "d-j", owner: "joint", payer: "F", box1aOrdinaryDividendsCents: jointDivDollars * 100 }],
          });
          const result = calculateReturn(input);
          const vaProv = buildReturnProvenance(input, result).states.VA!;
          checkStateDagAndSources(input, vaProv);
          const line17a = lineByKey(vaProv, "17a");
          expect(stepRefs(line17a).join("|")).not.toContain("taxable-income");
          expect(line17a.given.some((g) => g.source === "input.w2s[1]" && g.amountCents === spouseDollars * 100)).toBe(true);
          expect(line17a.given.some((g) => g.source === "input.form1099Ints[0]" && g.summary?.includes("50/50"))).toBe(true);
          expect(line17a.given.some((g) => g.source === "input.form1099Divs[0]" && g.summary?.includes("50/50"))).toBe(true);
          expect(line17a.steps[0]!.statement).toContain("50/50");
          expect(line17a.steps[0]!.statement).toContain("directly attributed");
        },
      ),
      { numRuns: 20 },
    );
  });
});
