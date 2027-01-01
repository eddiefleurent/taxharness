import { describe, expect, it } from "vitest";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn, type LineProvenance, type ReturnProvenance } from "../../src/tax/engine.js";
import { form1040LineLabels } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";
import * as pf from "../helpers/provenance-fixtures.js";

const CARE_W2_BASE = { employer: "E", box2FedWithheldCents: 0 };
const { generateTaintedCase: generateCase, SENTINEL_EIN, SENTINEL_SSN } = pf;

interface Case {
  input: TaxReturnInput;
  prov: ReturnProvenance;
  result: ReturnType<typeof calculateReturn>;
  taint: string[];
}

function build(input: TaxReturnInput): Case {
  const result = calculateReturn(structuredClone(input));
  const prov = buildReturnProvenance(input, result);
  return { input, prov, result, taint: [SENTINEL_SSN, SENTINEL_EIN] };
}

const all = (p: ReturnProvenance): LineProvenance[] => [...p.federal, ...Object.values(p.states).flat()];
const finalStep = (l: LineProvenance) => l.steps[l.steps.length - 1]!;
const byLine = (lines: LineProvenance[], line: string): LineProvenance => {
  const hit = lines.find((l) => l.form === "Form 1040" && l.line === line) ?? lines.find((l) => l.line === line);
  if (!hit) throw new Error(`missing line ${line}`);
  return hit;
};

function checkDag(lines: LineProvenance[]): void {
  const known = new Set<string>();
  for (const l of lines) {
    for (const id of [...l.given.map((g) => g.id), ...l.assumed.map((a) => a.id)]) {
      expect(known.has(id), `duplicate id ${id}`).toBe(false);
      known.add(id);
    }
    for (const s of l.steps) {
      if (s === l.steps[l.steps.length - 1]) expect(s.from.length, `${l.line}/${s.id} final step has no inputs`).toBeGreaterThan(0);
      for (const ref of s.from) expect(known.has(ref), `${l.line}/${s.id} dangling ref ${ref}`).toBe(true);
      expect(known.has(s.id), `duplicate id ${s.id}`).toBe(false);
      known.add(s.id);
    }
  }
}

describe("per-line provenance trace", () => {
  it("matches the engine result cent-for-cent on every traced line", () => {
    runProperty({
      name: "provenance-amounts-match-result",
      runs: 60,
      baseSeed: 0x7a0001,
      generate: generateCase,
      check: (input) => {
        const { prov, result } = build(input);
        const f = result.federal;
        const f1040 = form1040LineLabels(f.taxYear);
        const expected: Record<string, number> = {
          "1z": f.wagesCents,
          "2b": f.taxableInterestCents,
          "3b": f.ordinaryDividendsCents,
          [f1040.capitalGain]: f.scheduleD.allowableCapitalGainLossCents,
          "9": f.totalIncomeCents,
          [f1040.agi]: f.agiCents,
          [f1040.deduction]: f.deductionCents,
          "15": f.taxableIncomeCents,
          "16": f.incomeTaxCents,
          [f1040.totalTax]: f.totalTaxCents,
          "25c": f.additionalMedicareWithheldCents,
          "25d": f.totalWithheldCents,
          "33": f.totalPaymentsCents,
          "34": Math.max(0, f.refundOrOwedCents),
          "37": Math.max(0, -f.refundOrOwedCents),
        };
        for (const [line, cents] of Object.entries(expected)) {
          const l = byLine(prov.federal, line);
          expect(l.amountCents, `line ${line}`).toBe(cents);
          expect(finalStep(l).amountCents, `line ${line} final step`).toBe(cents);
        }
        expect(byLine(prov.federal, "23").amountCents).toBe(
          f.seTaxCents + f.niitCents + f.additionalMedicareTaxCents + f.earlyDistributionPenaltyCents + (f.hsa?.additionalTaxesCents ?? 0),
        );
        expect(
          byLine(prov.federal, "25a").amountCents + byLine(prov.federal, "25b").amountCents + byLine(prov.federal, "25c").amountCents,
        ).toBe(f.totalWithheldCents);
        for (const l of all(prov)) expect(finalStep(l).amountCents).toBe(l.amountCents);
        expect(prov.taxYear).toBe(f.taxYear);
        expect(prov.filingStatus).toBe(result.filingStatus);
      },
    });
  });

  it("traces state summary lines against the state result", () => {
    runProperty({
      name: "provenance-state-lines",
      runs: 60,
      baseSeed: 0x7a1001,
      generate: generateCase,
      check: (input) => {
        const { prov, result } = build(input);
        const returns = result.stateReturns?.length ? result.stateReturns : [result.state];
        for (const s of returns) {
          if (s.status !== "calculated" && !("apportionedTaxBeforeCreditsCents" in s)) {
            expect(prov.states[s.code]).toBeUndefined();
            continue;
          }
          const lines = prov.states[s.code]!;
          expect(
            lines?.map((l) => l.line),
            `state ${s.code}`,
          ).toEqual(expect.arrayContaining(["taxable-income", "total-tax", "payments"]));
          expect(byLine(lines, "taxable-income").amountCents).toBe(s.taxableIncomeCents);
          expect(byLine(lines, "total-tax").amountCents).toBe(s.totalTaxCents);
          expect(byLine(lines, "withholding").amountCents).toBe(s.withholdingCents);
          expect(byLine(lines, "refund").amountCents).toBe(s.refundCents);
          expect(byLine(lines, "owed").amountCents).toBe(s.amountOwedCents);
          expect(byLine(lines, "payments").amountCents - byLine(lines, "total-tax").amountCents).toBe(s.refundCents - s.amountOwedCents);
          if (s.formName) for (const l of lines) expect(l.form).toBe(s.formName);
          checkDag(lines);
        }
      },
    });
  });

  it("only cites documents present in the input and states absent premises explicitly", () => {
    runProperty({
      name: "provenance-given-and-assumed",
      runs: 60,
      baseSeed: 0x7a2001,
      generate: generateCase,
      check: (input) => {
        const { prov } = build(input);
        const doc = input as unknown as Record<string, unknown>;
        for (const l of all(prov)) {
          for (const g of l.given) {
            const m = /^input\.(\w+)(?:\[(\d+)\])?/.exec(g.source);
            expect(m, `given source ${g.source}`).not.toBeNull();
            const value = doc[m![1]!];
            expect(Object.keys(doc), `input.${m![1]} absent`).toContain(m![1]);
            if (m![2] !== undefined) expect(Number(m![2])).toBeLessThan((value as unknown[]).length);
          }
        }
        const text = (line: string): string =>
          byLine(prov.federal, line)
            .assumed.map((a) => a.statement)
            .join("|");
        if (input.w2s.length === 0) expect(text("1z")).toContain("No Form W-2 provided -> $0");
        expect(text("1z")).toContain("No Schedule 1 gambling winnings -> $0 in wages");
        expect(text("1z")).toContain("No RRTA compensation provided -> $0");
        if (input.form1099Ints.length === 0) expect(text("2b")).toContain("No Form 1099-INT provided -> $0");
        if (input.form1099Divs.length === 0) expect(text("3b")).toContain("No Form 1099-DIV provided -> $0");
        if (input.scheduleCNetProfitCents === 0) expect(text("9")).toContain("No Schedule C business income provided -> $0");
        const givenText = JSON.stringify(byLine(prov.federal, "2b").given);
        if (input.form1099Ints.length === 0) expect(givenText).toBe("[]");
        expect(byLine(prov.federal, "2b").given.length).toBe(input.form1099Ints.length * 2);
        expect(byLine(prov.federal, "3b").given.length).toBe(input.form1099Divs.length);
      },
    });
  });

  it("forms a valid DAG with no dangling references", () => {
    runProperty({
      name: "provenance-dag",
      runs: 60,
      baseSeed: 0x7a3001,
      generate: generateCase,
      check: (input) => checkDag(build(input).prov.federal),
    });
  });

  it("never leaks raw identifiers or names from the input and never mutates it", () => {
    runProperty({
      name: "provenance-no-pii",
      runs: 60,
      baseSeed: 0x7a4001,
      generate: generateCase,
      check: (input) => {
        const before = structuredClone(input);
        const { prov, result, taint } = build(input);
        const json = JSON.stringify(prov);
        for (const needle of taint) expect(json).not.toContain(needle);
        for (const w of input.w2s) expect(json).not.toContain(w.id);
        for (const f of [...input.form1099Ints, ...input.form1099Divs]) expect(json).not.toContain(f.payer);
        for (const l of input.capitalLots) expect(json).not.toContain(l.description);
        expect(input).toEqual(before);
        expect(buildReturnProvenance(input, result)).toEqual(prov);
      },
    });
  });

  it("reproduces the ty25-us-005 line 25c Additional Medicare Tax withholding chain", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [
        {
          id: "w2-ty25-us-005",
          owner: "primary",
          employer: "Example Employer",
          box1WagesCents: 42_000_000,
          box2FedWithheldCents: 0,
          box5MedicareWagesCents: 42_000_000,
          box6MedicareWithheldCents: 807_000,
        },
      ],
    });
    const result = calculateReturn(input);
    expect(result.federal.additionalMedicareWithheldCents).toBe(198_000);
    const prov = buildReturnProvenance(input, result);
    const l25c = byLine(prov.federal, "25c");
    expect(l25c.form).toBe("Form 1040");
    expect(l25c.amountCents).toBe(198_000);

    expect(l25c.given.map((g) => [g.label, g.summary, g.amountCents])).toEqual([
      ["W-2 #1", "box 5 Medicare wages (box 1 if box 5 blank)", 42_000_000],
      ["W-2 #1", "box 6 Medicare tax withheld", 807_000],
    ]);
    expect(l25c.assumed).toEqual([]);

    expect(l25c.steps.map((s) => [s.ruleId, s.amountCents])).toEqual([
      ["8959.part5.line19", 807_000],
      ["8959.part5.line20", 42_000_000],
      ["8959.part5.line21", 609_000],
      ["8959.part5.line22", 198_000],
      ["8959.part5.line24", 198_000],
    ]);
    for (const s of l25c.steps) expect(s.citation).toMatch(/Form 8959 Part V|IRC §/);
    expect(l25c.steps[0]!.citation).toContain("line 19");
    expect(l25c.steps[0]!.citation).toContain("box 6");
    expect(l25c.steps[1]!.citation).toContain("line 20");
    expect(l25c.steps[1]!.citation).toContain("box 5");
    expect(l25c.steps[4]!.citation).toContain("line 24");
    expect(l25c.steps[4]!.citation).toContain("25c");
    const [withheld, wages, regular, additional, to1040] = l25c.steps;
    expect(withheld!.from).toEqual([l25c.given[1]!.id]);
    expect(wages!.from).toEqual([l25c.given[0]!.id]);
    expect(regular!.from).toEqual([wages!.id]);
    expect(additional!.from).toEqual([withheld!.id, regular!.id]);
    expect(to1040!.from).toEqual([additional!.id]);

    expect(byLine(prov.federal, "25d").amountCents).toBe(198_000);
    const l23 = byLine(prov.federal, "23");
    expect(l23.amountCents).toBe(198_000);
    expect(l23.steps.find((s) => s.ruleId === "1040.23.form-8959")?.amountCents).toBe(198_000);
    expect(l23.assumed.map((a) => a.statement)).toContain("No Net Investment Income Tax -> $0");
  });

  it("excludes spouse W-2s on a non-joint return from 1z, 25a, 25b and 25c", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [
        {
          id: "spouse-w2",
          owner: "spouse",
          employer: "Spouse Employer",
          box1WagesCents: 30_000_000,
          box2FedWithheldCents: 5_000_000,
          box5MedicareWagesCents: 30_000_000,
          box6MedicareWithheldCents: 600_000,
        },
        {
          id: "primary-w2",
          owner: "primary",
          employer: "Example Employer",
          box1WagesCents: 4_000_000,
          box2FedWithheldCents: 200_000,
          box5MedicareWagesCents: 4_000_000,
          box6MedicareWithheldCents: 58_000,
        },
      ],
    });
    const result = calculateReturn(input);
    const prov = buildReturnProvenance(input, result);
    const f = result.federal;
    expect(byLine(prov.federal, "1z").amountCents).toBe(f.wagesCents);
    expect(f.wagesCents).toBe(4_000_000);
    expect(byLine(prov.federal, "25a").amountCents).toBe(200_000);
    expect(byLine(prov.federal, "25b").amountCents).toBe(0);
    expect(byLine(prov.federal, "25b").amountCents).toBeGreaterThanOrEqual(0);
    expect(byLine(prov.federal, "25c").amountCents).toBe(f.additionalMedicareWithheldCents);
    expect(byLine(prov.federal, "25c").amountCents).toBe(0);
    expect(
      byLine(prov.federal, "25a").amountCents + byLine(prov.federal, "25b").amountCents + byLine(prov.federal, "25c").amountCents,
    ).toBe(f.totalWithheldCents);
    for (const line of ["1z", "25a", "25c"]) {
      const given = byLine(prov.federal, line).given.filter((g) => g.source.startsWith("input.w2s"));
      expect([...new Set(given.map((g) => g.source))]).toEqual(["input.w2s[1]"]);
    }
    expect(byLine(prov.federal, "23").given.map((g) => g.source)).not.toContain("input.w2s[0]");
  });

  it("traces a carryforward-only or distribution-only Schedule D without claiming nothing was reported", () => {
    const carry = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      priorShortTermLossCarryforwardCents: 500_000,
    });
    const carryResult = calculateReturn(carry);
    const carryLine = byLine(buildReturnProvenance(carry, carryResult).federal, "7a");
    expect(carryLine.amountCents).toBe(carryResult.federal.scheduleD.allowableCapitalGainLossCents);
    expect(carryLine.given.map((g) => [g.source, g.amountCents])).toContainEqual(["input.priorShortTermLossCarryforwardCents", -500_000]);
    expect(carryLine.assumed.map((a) => a.reason)).not.toContain("Nothing reported on Schedule D");

    const dist = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 1_000_000 }],
    });
    const distResult = calculateReturn(dist);
    const distLine = byLine(buildReturnProvenance(dist, distResult).federal, "7a");
    expect(distLine.amountCents).toBe(1_000_000);
    expect(distLine.given.map((g) => [g.source, g.amountCents, g.summary])).toContainEqual([
      "input.form1099Divs[0]",
      1_000_000,
      "box 2a capital gain distributions",
    ]);
    expect(distLine.assumed.map((a) => a.reason)).not.toContain("Nothing reported on Schedule D");
    expect(distLine.steps[1]!.from).toContain(distLine.given.find((g) => g.summary === "box 2a capital gain distributions")!.id);
    expect(distLine.steps[0]!.from).not.toContain(distLine.given.find((g) => g.summary === "box 2a capital gain distributions")!.id);
  });

  it("depends on a per-term zero assumption, not other-term facts, in a 1099-DIV-only Schedule D return", () => {
    const dist = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      form1099Divs: [{ id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: 1_000_000 }],
    });
    const distResult = calculateReturn(dist);
    const distLine = byLine(buildReturnProvenance(dist, distResult).federal, "7a");
    const distFact = distLine.given.find((g) => g.summary === "box 2a capital gain distributions")!;
    const shortStep = distLine.steps.find((s) => s.ruleId === "schedule-d.line7")!;
    const longStep = distLine.steps.find((s) => s.ruleId === "schedule-d.line15")!;
    expect(shortStep.amountCents).toBe(0);
    expect(shortStep.from).not.toContain(distFact.id);
    expect(shortStep.from).toHaveLength(1);
    const shortZero = distLine.assumed.find((a) => a.id === shortStep.from[0]);
    expect(shortZero?.statement).toBe("No short-term Schedule D transactions or carryforwards reported -> $0");
    expect(shortZero?.amountCents).toBe(0);
    expect(longStep.from).toContain(distFact.id);
    expect(distLine.assumed.map((a) => a.statement)).not.toContain("No long-term Schedule D transactions or carryforwards reported -> $0");

    const carry = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      priorShortTermLossCarryforwardCents: 500_000,
    });
    const carryLine = byLine(buildReturnProvenance(carry, calculateReturn(carry)).federal, "7a");
    const carryFact = carryLine.given.find((g) => g.source === "input.priorShortTermLossCarryforwardCents")!;
    const carryShort = carryLine.steps.find((s) => s.ruleId === "schedule-d.line7")!;
    const carryLong = carryLine.steps.find((s) => s.ruleId === "schedule-d.line15")!;
    expect(carryShort.from).toContain(carryFact.id);
    expect(carryLong.from).not.toContain(carryFact.id);
    expect(carryLong.from).toHaveLength(1);
    const longZero = carryLine.assumed.find((a) => a.id === carryLong.from[0]);
    expect(longZero?.statement).toBe("No long-term Schedule D transactions or carryforwards reported -> $0");
    expect(longZero?.amountCents).toBe(0);
  });

  it("does not let refundable credits reduce apportioned state total tax", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2024,
      filingStatus: "hoh",
      state: "MA",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Example Employer",
          state: "MA",
          box1WagesCents: 1_800_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
      },
      earnedIncomeCredit: { allRequiredSsnsValidForEmployment: true, qualifyingChildrenCount: 2 },
      partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const result = calculateReturn(structuredClone(input));
    const row = result.stateReturns![0]!;
    expect("apportionedTaxBeforeCreditsCents" in row).toBe(true);
    if (!("apportionedTaxBeforeCreditsCents" in row)) throw new Error("expected apportioned state return");
    expect(row.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(row.totalTaxCents).toBe(row.apportionedTaxBeforeCreditsCents - row.otherStateTaxCreditCents);

    const prov = buildReturnProvenance(input, result);
    const lines = prov.states.MA!;
    checkDag(lines);
    const credits = byLine(lines, "credits");
    const refundableStep = credits.steps.find((s) => s.ruleId === "MA.refundable-credits")!;
    const totalTax = byLine(lines, "total-tax");
    const taxStep = finalStep(totalTax);
    expect(totalTax.amountCents).toBe(row.totalTaxCents);
    expect(taxStep.from).not.toContain(finalStep(credits).id);
    expect(taxStep.from).not.toContain(refundableStep.id);
    expect(taxStep.from).toHaveLength(2);
    expect(taxStep.from[0]).toBe(finalStep(byLine(lines, "tax-before-credits")).id);
    const otherStateRef = taxStep.from[1]!;
    if (row.otherStateTaxCreditCents === 0) {
      const assumption = credits.assumed.find((a) => a.id === otherStateRef);
      expect(assumption?.statement).toBe("No other-state tax credit -> $0");
      expect(assumption?.amountCents).toBe(0);
    } else {
      expect(credits.steps.some((s) => s.id === otherStateRef)).toBe(true);
    }
    const stepById = new Map(
      all(prov)
        .flatMap((l) => l.steps)
        .map((s) => [s.id, s]),
    );
    const reachable = new Set<string>();
    const visit = (id: string): void => {
      if (reachable.has(id)) return;
      reachable.add(id);
      for (const ref of stepById.get(id)?.from ?? []) visit(ref);
    };
    visit(taxStep.id);
    expect(reachable.has(refundableStep.id)).toBe(false);
    expect(reachable.has(finalStep(credits).id)).toBe(false);
    expect(finalStep(byLine(lines, "payments")).from).toContain(refundableStep.id);
  });

  it("wires nonzero Schedule 1 adjustments into the line 11 step", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Example Employer", box1WagesCents: 5_000_000, box2FedWithheldCents: 100_000 }],
      adjustmentsToIncomeCents: 100_000,
      educatorExpenses: { primaryExpensesCents: 30_000 },
    });
    const result = calculateReturn(input);
    expect(result.federal.adjustmentsCents).toBeGreaterThan(0);
    const line11 = byLine(buildReturnProvenance(input, result).federal, "11a");
    expect(line11.amountCents).toBe(result.federal.agiCents);
    const adjStep = line11.steps.find((s) => s.ruleId === "1040.10.adjustments")!;
    expect(adjStep.amountCents).toBe(result.federal.adjustmentsCents);
    expect(adjStep.from.length).toBeGreaterThan(0);
    const fromGiven = line11.given.filter((g) => adjStep.from.includes(g.id));
    expect(fromGiven.map((g) => g.source)).toContain("input.adjustmentsToIncomeCents");
    expect(fromGiven.map((g) => g.source)).toContain("input.educatorExpenses");
  });

  it("labels non-apportioned state tax as total tax without a fake pre-credit or other-state credit line", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Example Employer",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 100_000,
          state: "NC",
          box17StateWithheldCents: 50_000,
        },
      ],
    });
    const result = calculateReturn(input);
    const prov = buildReturnProvenance(input, result);
    const lines = prov.states.NC!;
    expect(lines.map((l) => l.line)).not.toContain("tax-before-credits");
    const total = byLine(lines, "total-tax");
    expect(total.label).toBe("State total tax");
    expect(total.amountCents).toBe(result.state.totalTaxCents);
    expect(finalStep(total).statement).toContain("Total state tax");
    const credits = byLine(lines, "credits");
    expect(JSON.stringify(credits)).not.toContain("No other-state tax credit");
    expect(credits.amountCents).toBe(result.state.refundableCreditsCents ?? 0);
  });

  it("accounts for taxable employer dependent care benefits in line 1z via line 1e (Form 2441)", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Example Employer",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 0,
          box10DependentCareBenefitsCents: 600_000,
        },
      ],
      dependentCareQualifyingPersons: 2,
      dependentCareExpensesCents: 200_000,
    });
    const result = calculateReturn(input);
    const taxable = result.federal.form2441!.taxableEmployerBenefitsCents;
    expect(taxable).toBe(400_000);
    expect(result.federal.wagesCents).toBe(8_000_000 + taxable);
    const line = byLine(buildReturnProvenance(input, result).federal, "1z");
    expect(line.amountCents).toBe(result.federal.wagesCents);
    expect(finalStep(line).amountCents).toBe(result.federal.wagesCents);
    expect(line.given.map((g) => [g.source, g.amountCents, g.summary])).toContainEqual([
      "input.w2s[0]",
      600_000,
      "box 10 dependent care benefits (Form 2441)",
    ]);
    expect(line.given.map((g) => [g.source, g.amountCents])).toContainEqual(["input.dependentCareExpensesCents", 200_000]);
    const wagesStep = line.steps.find((s) => s.ruleId === "1040.1z.wages")!;
    expect(wagesStep.amountCents).toBe(8_000_000);
    const careStep = line.steps.find((s) => s.ruleId.includes("1e") && s.citation.includes("Form 2441"))!;
    expect(careStep.citation).toContain("line 1e");
    expect(careStep.citation).toContain("Form 2441 Part III");
    expect(careStep.amountCents).toBe(taxable);
    expect(wagesStep.amountCents + careStep.amountCents).toBe(result.federal.wagesCents);
    expect(finalStep(line).from).toEqual([wagesStep.id, careStep.id]);
    checkDag([line]);
  });

  it("excludes spouse W-2 box 10 benefits on a non-joint return to match core-engine filtering", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      dependentCareQualifyingPersons: 1,
      dependentCareExpensesCents: 900_000,
      w2s: [
        { ...CARE_W2_BASE, id: "p", owner: "primary", box1WagesCents: 80_000, box10DependentCareBenefitsCents: 600_000 },
        { ...CARE_W2_BASE, id: "s", owner: "spouse", box1WagesCents: 300_000, box10DependentCareBenefitsCents: 400_000 },
      ],
    });
    const result = calculateReturn(structuredClone(input));
    const line = byLine(buildReturnProvenance(input, result).federal, "1z");
    const care = line.given.filter((g) => g.summary === "box 10 dependent care benefits (Form 2441)");
    const step = line.steps.find((s) => s.ruleId === "2441.part3.benefits")!;
    expect([result.federal.form2441!.employerDependentCareBenefitsCents, step.amountCents]).toEqual([600_000, 600_000]);
    expect([care.map((g) => [g.source, g.amountCents]), step.from]).toEqual([[["input.w2s[0]", 600_000]], [care[0]!.id]]);
  });
  it("cites dependents as the qualifying-person source when no count is entered", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      dependentCareExpensesCents: 200_000,
      w2s: [{ ...CARE_W2_BASE, id: "w1", owner: "primary", box1WagesCents: 80_000, box10DependentCareBenefitsCents: 600_000 }],
      federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true, age: 10 }] },
    });
    const result = calculateReturn(structuredClone(input));
    const line = byLine(buildReturnProvenance(input, result).federal, "1z");
    const persons = line.given.find((g) => g.id.endsWith(":g:care-persons"))!;
    expect([result.federal.form2441!.qualifyingPersons, persons.source]).toEqual([1, "input.federalDependentCredits.dependents"]);
    expect(line.steps.find((s) => s.ruleId === "2441.part3.excluded")!.from).toContain(persons.id);
    expect(line.steps.find((s) => s.ruleId.includes("1e"))!.amountCents).toBe(result.federal.form2441!.taxableEmployerBenefitsCents);
    checkDag([line]);
  });

  it("states zero premises when no Medicare tax was withheld", () => {
    const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none" });
    const prov = buildReturnProvenance(input, calculateReturn(input));
    const l25c = byLine(prov.federal, "25c");
    expect(l25c.amountCents).toBe(0);
    expect(l25c.assumed.map((a) => a.statement)).toEqual(
      expect.arrayContaining(["No Form W-2 provided -> $0", "No Medicare tax withheld -> additional withholding $0"]),
    );
  });

  it("enforces zero unresolved transfer rows, valid federal edit routing, and additionalStates withholding across rich fixtures", () => {
    for (const { name, input } of pf.CONTRACT_FIXTURES) {
      const { audit, unresolved, falseZero, misrouted } = pf.summarizeContractFailures(input);
      expect([unresolved, falseZero, misrouted], name).toEqual([[], [], []]);
      checkDag(audit.prov.federal);
    }
    const rich = pf.auditProvenanceContract(pf.RICH_FEDERAL_CA_INPUT);
    const s1 = new Set(rich.prov.federal.filter((l) => l.form === "Schedule 1").map((l) => l.line));
    expect(["3", "5", "11", "13", "15", "16", "17", "18", "24z"].filter((l) => !s1.has(l))).toEqual([]);
    const sl = pf.auditProvenanceContract(pf.STUDENT_LOAN_INPUT).prov.federal;
    expect(sl.some((l) => l.form === "Schedule 1" && l.line === "21" && l.amountCents === 120_000)).toBe(true);
    const ca = (pf.auditProvenanceContract(pf.MULTISTATE_NY_CA_NC_PTET_INPUT).prov.states.CA ?? []).find((l) =>
      /withheld|withholding/i.test(l.label),
    );
    expect([ca?.amountCents, ca?.assumed]).toEqual([750_000, []]);
    expect(ca?.given.map((g) => [g.source, g.amountCents])).toEqual(
      expect.arrayContaining([
        ["input.w2s[0].additionalStates[0]", 600_000],
        ["input.form1099Necs[0].additionalStates[0]", 150_000],
      ]),
    );
  });
});
