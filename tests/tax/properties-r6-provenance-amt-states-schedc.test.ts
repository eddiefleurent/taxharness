import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn, type LineProvenance, type ReturnProvenance } from "../../src/tax/engine.js";

function assertDag(lines: readonly LineProvenance[], seed: ReadonlySet<string> = new Set()): Set<string> {
  const known = new Set(seed);
  for (const line of lines) {
    for (const item of [...line.given, ...line.assumed]) known.add(item.id);
    for (const step of line.steps) {
      for (const ref of step.from) expect(known.has(ref), `${line.form} ${line.line}: dangling ${ref}`).toBe(true);
      expect(known.has(step.id), `duplicate ${step.id}`).toBe(false);
      known.add(step.id);
    }
  }
  return known;
}

function find(lines: readonly LineProvenance[], line: string, form?: string): LineProvenance {
  const hit = lines.find((l) => l.line === line && (form === undefined || l.form === form));
  if (!hit) throw new Error(`missing provenance line ${form ?? ""} ${line}`);
  return hit;
}

const allFrom = (line: LineProvenance): string[] => line.steps.flatMap((s) => s.from);
const finalStep = (line: LineProvenance): string => line.steps.at(-1)!.id;
const sources = (line: LineProvenance): string[] => line.given.map((g) => g.source);
const linksTo = (line: LineProvenance, parent: LineProvenance): boolean => allFrom(line).includes(finalStep(parent));

function explain(raw: unknown): { input: TaxReturnInput; prov: ReturnProvenance; result: ReturnType<typeof calculateReturn> } {
  const input = TaxReturnInputSchema.parse(raw);
  const result = calculateReturn(input);
  const prov = buildReturnProvenance(input, result);
  const federalIds = assertDag(prov.federal);
  for (const lines of Object.values(prov.states)) assertDag(lines, federalIds);
  return { input, prov, result };
}

const w2 = (state: string, dollars: number) => ({
  id: "w",
  owner: "primary" as const,
  employer: "E",
  box1WagesCents: dollars * 100,
  box2FedWithheldCents: 100_000,
  state,
  box16StateWagesCents: dollars * 100,
  box17StateWithheldCents: 100_000,
});

describe("Form 6251 ISO provenance", () => {
  it("traces line 2i to isoExercises and links AMTI and total tax to the AMT nodes", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          wages: fc.integer({ min: 150_000, max: 250_000 }),
          first: fc.integer({ min: 40_000, max: 200_000 }),
          second: fc.integer({ min: 0, max: 90_000 }),
          explicit: fc.boolean(),
        }),
        async ({ wages, first, second, explicit }) => {
          const amounts = [first, second].filter((v) => v > 0).map((v) => v * 100);
          const total = amounts.reduce((a, b) => a + b, 0);
          const raw = {
            taxYear: 2025,
            filingStatus: "single",
            w2s: [w2("TX", wages)],
            isoExercises: amounts.map((bargainElementCents, i) => ({
              id: `iso-${i}`,
              corporation: "C",
              exercisePricePerShareMicros: 1_000_000,
              fmvPerShareAtExerciseMicros: 2_000_000,
              sharesTransferred: bargainElementCents / 100,
              bargainElementCents,
            })),
            ...(explicit ? { isoBargainElementCents: total } : {}),
          };
          const { input, prov, result } = explain(raw);
          const iso = find(prov.federal, "2i", "Form 6251");
          expect(iso.amountCents).toBe(total);
          expect(sources(iso)).toEqual(amounts.map((_, i) => `input.isoExercises[${i}]`));
          const amti = find(prov.federal, "4", "Form 6251");
          expect(linksTo(amti, iso)).toBe(true);
          expect(linksTo(amti, find(prov.federal, "2a", "Form 6251"))).toBe(true);
          const tool = dispatchReasoningTool("taxharness_explain_line", { input, form: "Form 6251", line: "2i" });
          expect(JSON.parse(tool.content[0]!.text!).line.amountCents).toBe(total);
          if (result.federal.amtCents > 0) {
            expect(linksTo(find(prov.federal, "24", "Form 1040"), find(prov.federal, "2", "Schedule 2"))).toBe(true);
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe("CO, GA, and MD upstream state lineage", () => {
  const rich = (state: "CO" | "GA" | "MD", wages: number, contribution: number) => ({
    taxYear: 2025,
    filingStatus: "single",
    state,
    primaryAge: 66,
    mdCounty: state === "MD" ? "Howard" : undefined,
    w2s: [w2(state, wages)],
    ssa1099s: [{ id: "s", recipient: "primary", box5NetBenefitsCents: 2_000_000 }],
    form1099Rs: [
      {
        id: "r",
        owner: "primary",
        payer: "p",
        box1GrossDistributionCents: 1_500_000,
        box2aTaxableAmountCents: 1_500_000,
        distributionCode: "7",
      },
    ],
    ga529ContributionCents: contribution * 100,
    dependentCareExpensesCents: 300_000,
    dependentCareQualifyingPersons: 1,
    scheduleA: { stateAndLocalTaxesCents: 3_000_000, mortgageInterestCents: 2_500_000 },
  });

  it("never derives an upstream state line from taxable income, total tax, or refund", async () => {
    const upstream = {
      CO: ["1", "2a", "DR 0104AD 4/6", "32b"],
      GA: ["8", "S1 9", "12a", "12b", "19", "20"],
      MD: ["1", "10a", "11"],
    } as const;
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("CO" as const, "GA" as const, "MD" as const),
        fc.integer({ min: 90_000, max: 180_000 }),
        fc.integer({ min: 500, max: 4_000 }),
        async (code, wages, contribution) => {
          const { prov } = explain(rich(code, wages, contribution));
          const lines = prov.states[code]!;
          const downstream = new Set(
            lines.filter((l) => ["taxable-income", "total-tax", "refund", "owed"].includes(l.line)).map(finalStep),
          );
          const present = upstream[code].filter((key) => lines.some((l) => l.line === key));
          expect(present.length).toBeGreaterThan(1);
          for (const key of present) {
            const line = find(lines, key);
            expect(
              allFrom(line).filter((ref) => downstream.has(ref)),
              `${code} ${key}`,
            ).toEqual([]);
          }
          if (code === "GA") {
            expect(sources(find(lines, "S1 9"))).toContain("input.ga529ContributionCents");
            expect(find(lines, "S1 9").steps.at(-1)!.citation).toContain("48-7-27(a)(11.1)");
            expect(sources(find(lines, "12b"))).toContain("input.scheduleA");
          }
          if (code === "MD") {
            const agi = find(prov.federal, "11a", "Form 1040");
            expect(linksTo(find(lines, "1"), agi)).toBe(true);
            expect(linksTo(find(lines, "28"), find(lines, "20"))).toBe(true);
            const owed = lines.find((l) => l.line === "47");
            if (owed) {
              expect(linksTo(owed, find(lines, "total-tax"))).toBe(true);
              expect(linksTo(owed, find(lines, "payments"))).toBe(true);
            }
          }
        },
      ),
      { numRuns: 12 },
    );
  });
});

describe("Schedule C expense and home office provenance", () => {
  it("explains lines 16, 28, 30 and links them into line 31", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          receipts: fc.integer({ min: 60_000, max: 200_000 }),
          interest: fc.integer({ min: 1, max: 4_000 }),
          supplies: fc.integer({ min: 1, max: 9_000 }),
          office: fc.integer({ min: 1, max: 3_000 }),
        }),
        async ({ receipts, interest, supplies, office }) => {
          const { prov } = explain({
            taxYear: 2025,
            filingStatus: "single",
            scheduleCBusinesses: [
              {
                id: "b",
                owner: "primary",
                businessName: "B",
                grossReceiptsCents: receipts * 100,
                interestOtherCents: interest * 100,
                suppliesCents: supplies * 100,
                homeOfficeCents: office * 100,
              },
            ],
          });
          const line = (key: string) => find(prov.federal, key, "Schedule C");
          expect(line("16").amountCents).toBe(interest * 100);
          expect(line("28").amountCents).toBe((interest + supplies) * 100);
          expect(line("30").amountCents).toBe(office * 100);
          expect(line("31").amountCents).toBe((receipts - interest - supplies - office) * 100);
          expect(linksTo(line("28"), line("16"))).toBe(true);
          expect(linksTo(line("31"), line("28"))).toBe(true);
          expect(linksTo(line("31"), line("30"))).toBe(true);
          expect(sources(line("31"))).toContain("input.scheduleCBusinesses[0]");
        },
      ),
      { numRuns: 15 },
    );
  });
});

describe("Schedule C and MD provenance completeness", () => {
  const dollars = fc.integer({ min: 100, max: 4_000 });
  const business = (extra: Record<string, number>) => ({ id: "b", owner: "primary", businessName: "B", ...extra });
  const given = (line: LineProvenance, source: string) => line.given.filter((g) => g.source === source).map((g) => g.amountCents);

  it("includes half of gross meals and reportable 1099-K receipts", async () => {
    await fc.assert(
      fc.asyncProperty(dollars, dollars, dollars, async (meals, business1099, personal1099) => {
        const k = (id: string, amount: number, personal: boolean) => ({
          id,
          owner: "primary",
          box1aGrossAmountCents: amount * 100,
          isPersonalOrNonBusiness: personal,
        });
        const { prov } = explain({
          taxYear: 2025,
          filingStatus: "single",
          scheduleCBusinesses: [business({ grossReceiptsCents: 6_000_000, grossMealsCents: meals * 200 })],
          form1099Ks: [k("b", business1099, false), k("p", personal1099, true)],
        });
        const line28 = find(prov.federal, "28", "Schedule C");
        expect(line28.amountCents).toBe(meals * 100);
        expect(given(line28, "input.scheduleCBusinesses[0]")).toEqual([meals * 100]);
        const line31 = find(prov.federal, "31", "Schedule C");
        expect(line31.amountCents).toBe((60_000 - meals + business1099) * 100);
        expect(given(line31, "input.form1099Ks[0]")).toEqual([business1099 * 100]);
        expect(sources(line31)).not.toContain("input.form1099Ks[1]");
      }),
      { numRuns: 15 },
    );
  });

  it("does not count interest twice in the line 28 breakdown", async () => {
    await fc.assert(
      fc.asyncProperty(dollars, dollars, async (interest, supplies) => {
        const { prov } = explain({
          taxYear: 2025,
          filingStatus: "single",
          scheduleCBusinesses: [
            business({ grossReceiptsCents: 6_000_000, interestOtherCents: interest * 100, suppliesCents: supplies * 100 }),
          ],
        });
        expect(given(find(prov.federal, "28", "Schedule C"), "input.scheduleCBusinesses[0]")).toEqual([supplies * 100]);
      }),
      { numRuns: 15 },
    );
  });

  it("traces MD line 1b to self-employment income and line 9 to care expenses", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 5_000, max: 20_000 }), dollars, async (profit, care) => {
        const { prov } = explain({
          taxYear: 2025,
          filingStatus: "single",
          state: "MD",
          mdCounty: "Howard",
          w2s: [w2("MD", 20_000)],
          scheduleCNetProfitCents: profit * 100,
          dependentCareExpensesCents: care * 100,
          dependentCareQualifyingPersons: 1,
        });
        const md = prov.states.MD!;
        const earned = find(md, "1b");
        expect(linksTo(earned, find(prov.federal, "31", "Schedule C"))).toBe(true);
        expect(linksTo(earned, find(prov.federal, "13", "Schedule SE"))).toBe(true);
        const nine = find(md, "9");
        expect(given(nine, "input.dependentCareExpensesCents")).toEqual([care * 100]);
        const creditSteps = prov.federal.filter((l) => l.form === "Schedule 3" && l.line === "2").map(finalStep);
        expect(allFrom(nine).filter((ref) => creditSteps.includes(ref))).toEqual([]);
      }),
      { numRuns: 15 },
    );
  });

  it("explains the $3,000 MD line 9 cap for one qualifying person and $5,000 entered", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 30_000, max: 120_000 }), async (wages) => {
        const { prov } = explain({
          taxYear: 2025,
          filingStatus: "single",
          state: "MD",
          mdCounty: "Howard",
          w2s: [w2("MD", wages)],
          dependentCareExpensesCents: 500_000,
          dependentCareQualifyingPersons: 1,
        });
        const nine = find(prov.states.MD!, "9");
        expect(nine.amountCents).toBe(300_000);
        expect(given(nine, "input.dependentCareExpensesCents")).toEqual([500_000]);
        expect(nine.given.some((fact) => fact.source === "federal.form2441.eligibleExpensesCents" && fact.amountCents === 300_000)).toBe(
          true,
        );
        expect(nine.given.some((fact) => fact.label === "1 qualifying person")).toBe(true);
        expect(nine.given.some((fact) => fact.source === "Form 502 line 9" && fact.amountCents === 300_000)).toBe(true);
        const text = [...nine.given.map((fact) => `${fact.label} ${fact.summary ?? ""}`), ...nine.steps.map((step) => step.statement)].join(
          " ",
        );
        expect(text).toContain("$3,000");
        expect(text).toContain("1 qualifying person");
        expect(text).toContain("cap");
      }),
      { numRuns: 12 },
    );
  });

  it("explains the $3,000 MD line 9 cap when the spouse is the second Form 2441 qualifying person", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 40_000, max: 120_000 }), async (wages) => {
        const { prov } = explain({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "MD",
          mdCounty: "Howard",
          spouseIncapableOfSelfCare: true,
          w2s: [w2("MD", wages), { ...w2("MD", wages), id: "w-spouse", owner: "spouse" }],
          federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true, tin: "work_ssn" }] },
          dependentCareExpensesCents: 500_000,
        });
        const nine = find(prov.states.MD!, "9");
        expect(nine.amountCents).toBe(300_000);
        expect(given(nine, "input.dependentCareExpensesCents")).toEqual([500_000]);
        expect(nine.given.some((fact) => fact.label === "1 qualifying person")).toBe(true);
        expect(nine.given.some((fact) => fact.source === "Form 502 line 9" && fact.amountCents === 300_000)).toBe(true);
        const text = [...nine.given.map((fact) => `${fact.label} ${fact.summary ?? ""}`), ...nine.steps.map((step) => step.statement)].join(
          " ",
        );
        expect(text).toContain("$3,000");
        expect(text).not.toContain("$6,000");
        expect(text).not.toContain("2 qualifying persons");
      }),
      { numRuns: 12 },
    );
  });
});
