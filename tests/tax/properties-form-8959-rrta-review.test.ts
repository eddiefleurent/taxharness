import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { type FederalDependent, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { runProperty } from "../helpers/property-harness.js";

const YEARS = [2025, 2026] as const;
const MODES = ["cents", "wholeDollar"] as const;
type Mode = (typeof MODES)[number];

const child: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };

function ratio(cents: number, numerator: bigint, denominator: bigint, mode: Mode): number {
  const unit = mode === "cents" ? 1n : 100n;
  const scaled = BigInt(cents) * numerator;
  const divisor = denominator * unit;
  return Number(((2n * scaled + divisor) / (2n * divisor)) * unit);
}

const printed = (cents: number, mode: Mode): number => ratio(cents, 1n, 1n, mode);

interface RailW2 {
  compensationCents: number;
  box6Cents?: number;
  tier1Cents?: number;
  line23Cents?: number;
}

function railW2({ compensationCents, box6Cents = 0, tier1Cents = 0, line23Cents = 0 }: RailW2) {
  return {
    id: "rail",
    owner: "primary" as const,
    employer: "Railroad",
    box1WagesCents: compensationCents,
    box2FedWithheldCents: 0,
    box6MedicareWithheldCents: box6Cents,
    rrtaCompensationCents: compensationCents,
    rrtaTier1TaxCents: tier1Cents,
    rrtaAdditionalMedicareWithheldCents: line23Cents,
  };
}

function ficaW2(wagesCents: number, box6Cents: number) {
  return {
    id: "fica",
    owner: "primary" as const,
    employer: "Warehouse",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box5MedicareWagesCents: wagesCents,
    box6MedicareWithheldCents: box6Cents,
  };
}

function prepare(taxYear: (typeof YEARS)[number], roundingMode: Mode, w2s: readonly object[], children = 0) {
  const input = TaxReturnInputSchema.parse({
    taxYear,
    roundingMode,
    filingStatus: "mfs",
    state: "none",
    w2s,
    ...(children > 0 && {
      federalDependentCredits: {
        dependents: Array.from({ length: children }, () => child),
        primaryTin: "work_ssn",
        specialSituations: false,
      },
    }),
  });
  return { input, result: calculateReturn(input) };
}

function line25c({ input, result }: ReturnType<typeof prepare>) {
  const line = buildReturnProvenance(input, result).federal.find((entry) => entry.form === "Form 1040" && entry.line === "25c");
  if (!line) throw new Error("Expected Form 1040 line 25c provenance");
  return line;
}

describe("RRTA withholding in Schedule 8812, the line 25c explanation, and the filing plan", () => {
  it("limits the refundable child credit to $375 when a $5,000 railroad W-2 has an erroneous $500 in Box 6", () => {
    for (const taxYear of YEARS) {
      const { result } = prepare(taxYear, "cents", [railW2({ compensationCents: 500_000, box6Cents: 50_000 })], 3);
      expect(result.federal.dependentCredits.schedule8812?.lines[21]).toBe(0);
      expect(result.federal.additionalChildTaxCreditCents).toBe(37_500);
    }
  });

  it("property: Schedule 8812 line 21 counts Box 6 only for Medicare wages and subtracts only Form 8959 line 22", () => {
    runProperty({
      name: "Schedule 8812 line 21 with RRTA-only Box 6 and Form 8959 line 23",
      runs: 150,
      baseSeed: 881221,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        mode: rng.pick(MODES),
        compensationCents: rng.int(300_000, 1_000_000),
        box6Cents: rng.int(0, 100_000),
        tier1Cents: rng.int(0, 90_000),
        line23Cents: rng.int(0, 60_000),
        ficaWagesCents: rng.int(0, 500_000),
        ficaBox6Cents: rng.int(0, 20_000),
      }),
      check: ({ taxYear, mode, compensationCents, box6Cents, tier1Cents, line23Cents, ficaWagesCents, ficaBox6Cents }) => {
        const { result } = prepare(
          taxYear,
          mode,
          [railW2({ compensationCents, box6Cents, tier1Cents, line23Cents }), ficaW2(ficaWagesCents, ficaBox6Cents)],
          3,
        );
        const medicareWithheld = printed(ficaBox6Cents, mode);
        const regularMedicare = ratio(printed(ficaWagesCents, mode), 145n, 10_000n, mode);
        const expectedLine21 = Math.min(medicareWithheld, regularMedicare) + printed(tier1Cents, mode);
        const earnedLimit = ratio(printed(compensationCents + ficaWagesCents, mode) - 250_000, 15n, 100n, mode);

        expect(result.invariants).toEqual([]);
        expect(result.federal.dependentCredits.schedule8812?.lines[21]).toBe(expectedLine21);
        expect(result.federal.additionalChildTaxCreditCents).toBe(Math.max(earnedLimit, expectedLine21));
      },
    });
  });

  it("explains a $450 line 25c credit from the RRTA withholding input instead of Box 6", () => {
    const line = line25c(prepare(2025, "cents", [railW2({ compensationCents: 20_000_000, line23Cents: 45_000 })]));
    const cited = line.given.filter((fact) => fact.amountCents === 45_000);
    expect(cited).toHaveLength(1);
    expect(cited[0]?.summary).toMatch(/RRTA Additional Medicare Tax withheld/);
    expect(cited[0]?.source).toBe("input.w2s[0]");
    const rrtaStep = line.steps.find((step) => step.ruleId === "8959.part5.line23");
    expect(rrtaStep?.amountCents).toBe(45_000);
    expect(rrtaStep?.from).toEqual([cited[0]?.id]);
    expect(line.steps.find((step) => step.ruleId === "8959.part5.line22")?.amountCents).toBe(0);
    expect(line.steps.at(-1)?.from).toContain(rrtaStep?.id);
  });

  it("property: the line 25c explanation adds up line by line and never presents an excluded Box 6 amount as withholding", () => {
    runProperty({
      name: "Form 1040 line 25c derivation with RRTA withholding",
      runs: 120,
      baseSeed: 895923,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        mode: rng.pick(MODES),
        compensationCents: rng.int(10_000_000, 30_000_000),
        box6Cents: rng.bool() ? rng.int(300_000, 400_000) : 0,
        line23Cents: rng.bool() ? rng.int(100, 90_000) : 0,
        ficaWagesCents: rng.int(5_000_000, 15_000_000),
        ficaBox6Cents: rng.int(0, 290_000),
      }),
      check: ({ taxYear, mode, compensationCents, box6Cents, line23Cents, ficaWagesCents, ficaBox6Cents }) => {
        const prepared = prepare(taxYear, mode, [
          railW2({ compensationCents, box6Cents, line23Cents }),
          ficaW2(ficaWagesCents, ficaBox6Cents),
        ]);
        const line = line25c(prepared);
        const line19 = printed(ficaBox6Cents, mode);
        const line20 = printed(ficaWagesCents, mode);
        const line21 = ratio(line20, 145n, 10_000n, mode);
        const line22 = Math.max(0, line19 - line21);
        const line23 = printed(line23Cents, mode);
        expect(line.steps.map((step) => [step.ruleId, step.amountCents])).toEqual([
          ["8959.part5.line19", line19],
          ["8959.part5.line20", line20],
          ["8959.part5.line21", line21],
          ["8959.part5.line22", line22],
          ...(line23Cents > 0 ? [["8959.part5.line23", line23]] : []),
          ["8959.part5.line24", line22 + line23],
        ]);
        expect(line.amountCents).toBe(prepared.result.federal.additionalMedicareWithheldCents);
        if (box6Cents > 0) {
          expect(line.given.map((fact) => fact.amountCents)).not.toContain(box6Cents);
          expect(line.assumed.map((entry) => entry.statement)).toContain("W-2 #1 box 6 amount excluded -> $0");
        } else {
          expect(line.assumed.filter((entry) => entry.statement.includes("excluded"))).toEqual([]);
        }
        const ids = new Set([...line.given, ...line.assumed, ...line.steps].map((entry) => entry.id));
        for (const step of line.steps) for (const id of step.from) expect(ids.has(id)).toBe(true);
      },
    });
  });

  it("property: the filing-plan W-2 slip shows RRTA Additional Medicare Tax withheld exactly when it was entered", () => {
    runProperty({
      name: "filing-plan W-2 slip RRTA Additional Medicare Tax withholding",
      runs: 40,
      baseSeed: 814035,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), line23Cents: rng.pick([0, 45_000, rng.int(1, 200_000)]) }),
      check: ({ taxYear, line23Cents }) => {
        const { input, result } = prepare(taxYear, "cents", [railW2({ compensationCents: 20_000_000, line23Cents })]);
        const shown = buildFilingPlan(input, result)
          .sections.flatMap((section) => section.items)
          .filter((field) => field.label.includes("RRTA Additional Medicare Tax withheld"));
        expect(shown.map((field) => [field.label, field.amountCents])).toEqual(
          line23Cents > 0 ? [["W-2 #1 (primary) Box 14 RRTA Additional Medicare Tax withheld", line23Cents]] : [],
        );
      },
    });
  });
});
