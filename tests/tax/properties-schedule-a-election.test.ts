import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { mapScheduleAFields, SCHEDULE_A_FIELDS, scheduleATriggered } from "../../src/export/federal/f1040sa-fields.js";
import { FORM_6251_FIELDS, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { fillSingleTemplate } from "../../src/export/pdf/pdf-merge.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const TEMPLATE = resolve(process.cwd(), "assets/forms/2025/f1040sa.pdf");
const YEARS: readonly TaxYear[] = [2024, 2025, 2026];

function baseReturn(input: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  wagesCents: number;
}): TaxReturnInputDraft {
  return {
    taxYear: input.taxYear,
    filingStatus: input.filingStatus,
    roundingMode: input.roundingMode,
    state: "none",
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Synthetic",
        box1WagesCents: input.wagesCents,
        box2FedWithheldCents: 0,
        box3SsWagesCents: Math.min(input.wagesCents, 17_610_000),
        socialSecurityTaxWithheldCents: 0,
        box5MedicareWagesCents: input.wagesCents,
        box6MedicareWithheldCents: 0,
        state: "",
        box16StateWagesCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
  };
}

function printedCents(text: string | undefined): number {
  expect(text === undefined || text === "").toBe(false);
  const raw = text ?? "";
  const negative = raw.startsWith("-") || raw.startsWith("(");
  const [whole, fraction = ""] = raw.replace(/[-(),]/g, "").split(".");
  const cents = Number(whole || "0") * 100 + Number(`${fraction}00`.slice(0, 2));
  return negative ? -cents : cents;
}

function mappedLine(input: TaxReturnInputDraft, result: ReturnType<typeof calculateReturn>, field: string): number {
  return printedCents(mapScheduleAFields(TaxReturnInputSchema.parse(input), result).text[field]);
}

describe("Schedule A election against the automatic standard comparison", () => {
  it("uses itemized automatically only above the standard path, and elects itemized at or below it", () => {
    runProperty({
      name: "schedule-a-election-vs-automatic-comparison",
      runs: 96,
      baseSeed: 0x5a31_0001,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.pick([rng.cents(45_000, 120_000, false), rng.cents(180_000, 400_000, false)]),
        relation: rng.pick([-1, 0, 1] as const),
        deltaCents: rng.int(1, 6_000) * 100,
      }),
      check: (c) => {
        const base = baseReturn(c);
        const baseline = calculateReturn(base);
        expect(baseline.invariants).toEqual([]);
        expect(baseline.federal.deductionUsed).toBe("standard");
        const standardCents = baseline.federal.deductionCents;
        const itemizedCents = standardCents + c.relation * c.deltaCents;
        expect(itemizedCents).toBeGreaterThan(0);
        const scheduleA = { otherItemizedCents: itemizedCents };
        const automatic = calculateReturn({ ...base, scheduleA });
        expect(automatic.invariants).toEqual([]);
        if (c.relation > 0) {
          expect(automatic.federal.deductionUsed).toBe("itemized");
          expect(automatic.federal.deductionCents).toBe(itemizedCents);
          expect(automatic.federal.scheduleA?.itemizedDeductionsCents).toBe(itemizedCents);
          expect(scheduleATriggered(TaxReturnInputSchema.parse({ ...base, scheduleA }), automatic)).toBe(true);
          const mapped = mapScheduleAFields(TaxReturnInputSchema.parse({ ...base, scheduleA }), automatic);
          expect(Boolean(mapped.checkboxes[SCHEDULE_A_FIELDS.line18Election])).toBe(false);
          expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line17Total])).toBe(itemizedCents);
          expect(mapped.divergence).toBeUndefined();
        } else {
          expect(automatic.federal.deductionUsed).toBe("standard");
          expect(automatic.federal.deductionCents).toBe(standardCents);
          expect(scheduleATriggered(TaxReturnInputSchema.parse({ ...base, scheduleA }), automatic)).toBe(false);
        }
        const elected = calculateReturn({ ...base, scheduleA, electItemized: true });
        expect(elected.invariants).toEqual([]);
        expect(elected.federal.deductionUsed).toBe("itemized");
        expect(elected.federal.deductionCents).toBe(itemizedCents);
        const mappedElected = mapScheduleAFields(TaxReturnInputSchema.parse({ ...base, scheduleA, electItemized: true }), elected);
        expect(Boolean(mappedElected.checkboxes[SCHEDULE_A_FIELDS.line18Election])).toBe(c.relation < 0);
        expect(printedCents(mappedElected.text[SCHEDULE_A_FIELDS.line17Total])).toBe(itemizedCents);
        expect(mappedElected.divergence).toBeUndefined();
        const explicitlyNotElected = calculateReturn({ ...base, scheduleA, electItemized: false });
        expect(explicitlyNotElected.federal.deductionUsed).toBe(automatic.federal.deductionUsed);
        expect(explicitlyNotElected.federal.deductionCents).toBe(automatic.federal.deductionCents);
      },
    });
  });

  it.each(ROUNDING_MODES)("elects a below-standard itemized total in %s rounding and marks Schedule A line 18", (roundingMode) => {
    const base = baseReturn({ taxYear: 2025, filingStatus: "single", roundingMode, wagesCents: 8_000_000 });
    const scheduleA = {
      stateAndLocalTaxesCents: 400_050,
      realEstateTaxesCents: 300_049,
      personalPropertyTaxesCents: 123_456,
      otherItemizedCents: 100_000,
    };
    const automatic = calculateReturn({ ...base, scheduleA });
    const elected = calculateReturn({ ...base, scheduleA, electItemized: true });
    expect(elected.invariants).toEqual([]);
    expect(automatic.federal.deductionUsed).toBe("standard");
    expect(elected.federal.deductionUsed).toBe("itemized");
    expect(elected.federal.deductionCents).toBe(elected.federal.scheduleA!.itemizedDeductionsCents);
    expect(elected.federal.deductionCents).toBeLessThan(automatic.federal.deductionCents);
    const mapped = mapScheduleAFields(TaxReturnInputSchema.parse({ ...base, scheduleA, electItemized: true }), elected);
    expect(Boolean(mapped.checkboxes[SCHEDULE_A_FIELDS.line18Election])).toBe(true);
    expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line17Total])).toBe(elected.federal.deductionCents);
    const receipt = buildCalculationReceipts({ ...base, scheduleA, electItemized: true }, elected).receipts.find(
      (r) => r.id === "f1040.12",
    );
    expect(receipt?.notes.some((n) => n.includes("elected to itemize"))).toBe(true);
    expect(mapped.divergence).toBeUndefined();
  });
});

describe("mandatory itemizing for MFS when the spouse itemizes", () => {
  it.each(ROUNDING_MODES)("forces itemized for MFS spouse itemizing in %s rounding without the line 18 election box", (roundingMode) => {
    const base = baseReturn({ taxYear: 2025, filingStatus: "mfs", roundingMode, wagesCents: 9_000_000 });
    const scheduleA = { otherItemizedCents: 100_000, personalPropertyTaxesCents: 25_050 };
    const smallItemized = 100_000 + (roundingMode === "cents" ? 25_050 : 25_100);
    for (const electItemized of [undefined, true] as const) {
      const input: TaxReturnInputDraft = {
        ...base,
        scheduleA,
        spouseItemizes: true,
        ...(electItemized === undefined ? {} : { electItemized }),
      };
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.deductionUsed).toBe("itemized");
      expect(result.federal.deductionCents).toBe(smallItemized);
      const parsed = TaxReturnInputSchema.parse(input);
      expect(scheduleATriggered(parsed, result)).toBe(true);
      const mapped = mapScheduleAFields(parsed, result);
      expect(Boolean(mapped.checkboxes[SCHEDULE_A_FIELDS.line18Election])).toBe(false);
      expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line17Total])).toBe(smallItemized);
      expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line5cPersonalPropertyTaxes])).toBe(roundingMode === "cents" ? 25_050 : 25_100);
      expect(mapped.divergence).toBeUndefined();
    }

    const spouseNotItemizing = calculateReturn({ ...base, scheduleA, spouseItemizes: false });
    expect(spouseNotItemizing.federal.deductionUsed).toBe("standard");

    const singleSpouse = baseReturn({ taxYear: 2025, filingStatus: "single", roundingMode, wagesCents: 9_000_000 });
    const singleResult = calculateReturn({ ...singleSpouse, scheduleA, spouseItemizes: true });
    expect(singleResult.federal.deductionUsed).toBe("standard");
    expect(scheduleATriggered(TaxReturnInputSchema.parse({ ...singleSpouse, scheduleA, spouseItemizes: true }), singleResult)).toBe(false);
  });

  it("triggers Schedule A for a non-empty below-floor scheduleA under spouse-forced MFS itemizing", () => {
    const base = baseReturn({ taxYear: 2025, filingStatus: "mfs", roundingMode: "cents", wagesCents: 9_000_000 });
    const belowFloor: TaxReturnInputDraft = { ...base, spouseItemizes: true, scheduleA: { medicalExpensesCents: 100_000 } };
    const belowResult = calculateReturn(belowFloor);
    expect(belowResult.federal.deductionUsed).toBe("itemized");
    expect(belowResult.federal.deductionCents).toBe(0);
    expect(belowResult.federal.scheduleA?.medicalDeductibleCents).toBe(0);
    const belowParsed = TaxReturnInputSchema.parse(belowFloor);
    expect(scheduleATriggered(belowParsed, belowResult)).toBe(true);
    const mapped = mapScheduleAFields(belowParsed, belowResult);
    expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line1Medical])).toBe(100_000);
    expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line17Total])).toBe(0);
    expect(mapped.divergence).toBeUndefined();

    const emptyResult = calculateReturn({ ...base, spouseItemizes: true });
    const emptyParsed = TaxReturnInputSchema.parse({ ...base, spouseItemizes: true });
    expect(emptyResult.federal.deductionCents).toBe(0);
    expect(scheduleATriggered(emptyParsed, emptyResult)).toBe(false);
    expect(mapScheduleAFields(emptyParsed, emptyResult).text[SCHEDULE_A_FIELDS.line17Total]).toBeUndefined();
  });

  it("cites spouse itemizing in line 12 provenance without contradictory standard-deduction premises", () => {
    const base = baseReturn({ taxYear: 2025, filingStatus: "mfs", roundingMode: "cents", wagesCents: 9_000_000 });
    const required = "Filing MFS with a spouse who itemizes requires itemizing (standard deduction is $0)";

    const forcedZero = TaxReturnInputSchema.parse({ ...base, spouseItemizes: true });
    const forcedZeroLine = buildReturnProvenance(forcedZero, calculateReturn(forcedZero)).federal.find(
      (l) => l.form === "Form 1040" && l.line === "12e",
    )!;
    expect(forcedZeroLine.given.map((g) => [g.label, g.source])).toContainEqual(["Filing status", "input.filingStatus"]);
    expect(forcedZeroLine.given.map((g) => g.source)).toContain("input.spouseItemizes");
    expect(forcedZeroLine.assumed.map((a) => a.reason)).not.toContain("Only the standard deduction is available");
    expect(forcedZeroLine.steps.at(-1)?.statement).toBe(required);

    const forcedPositive = TaxReturnInputSchema.parse({ ...base, spouseItemizes: true, scheduleA: { otherItemizedCents: 100_000 } });
    const forcedPositiveResult = calculateReturn(forcedPositive);
    expect(forcedPositiveResult.federal.deductionCents).toBe(100_000);
    const forcedPositiveLine = buildReturnProvenance(forcedPositive, forcedPositiveResult).federal.find(
      (l) => l.form === "Form 1040" && l.line === "12e",
    )!;
    expect(forcedPositiveLine.given.map((g) => g.source)).toContain("input.spouseItemizes");
    expect(forcedPositiveLine.steps.at(-1)?.statement).toBe(required);
    expect(forcedPositiveLine.steps.at(-1)?.statement).not.toContain("Itemized deductions exceed the standard deduction");
  });
});

describe("personal property taxes within the SALT cap", () => {
  it("reconciles lines 5a-5e, never exceeds the engine SALT limit, and is monotone in personal property taxes", () => {
    runProperty({
      name: "schedule-a-personal-property-salt-reconciliation",
      runs: 96,
      baseSeed: 0x5a31_0002,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.pick([rng.cents(40_000, 150_000, false), rng.cents(300_000, 900_000, false)]),
        stateIncomeTaxCents: rng.cents(0, 45_000),
        salesTaxCents: rng.cents(0, 45_000),
        realEstateTaxCents: rng.cents(100, 25_000),
        personalPropertyTaxesCents: rng.cents(0, 30_000),
        extraPersonalCents: rng.int(1, 20_000) * 100,
      }),
      check: (c) => {
        const base = baseReturn(c);
        const scheduleA = (personalPropertyTaxesCents: number) => ({
          stateAndLocalTaxesCents: c.stateIncomeTaxCents,
          stateAndLocalGeneralSalesTaxCents: c.salesTaxCents,
          realEstateTaxesCents: c.realEstateTaxCents,
          personalPropertyTaxesCents,
        });
        const input = { ...base, scheduleA: scheduleA(c.personalPropertyTaxesCents), electItemized: true };
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const sched = result.federal.scheduleA;
        expect(sched === undefined).toBe(false);
        if (!sched) return;
        expect(result.federal.deductionUsed).toBe("itemized");
        expect(sched.saltCappedCents).toBeGreaterThanOrEqual(0);
        expect(sched.saltCappedCents).toBeLessThanOrEqual(sched.saltLimitCents);
        const parsed = TaxReturnInputSchema.parse(input);
        const mapped = mapScheduleAFields(parsed, result);
        expect(mapped.divergence).toBeUndefined();
        expect((mapped.continuations?.length ?? 0) > 0).toBe(sched.section68ReductionCents > 0);
        expect(mapped.manualSteps.length > 0).toBe(sched.section68ReductionCents > 0);
        const line5a = printedCents(mapped.text[SCHEDULE_A_FIELDS.line5aIncomeOrSalesTaxes]);
        const line5b = printedCents(mapped.text[SCHEDULE_A_FIELDS.line5bRealEstateTaxes]);
        const line5c = printedCents(mapped.text[SCHEDULE_A_FIELDS.line5cPersonalPropertyTaxes]);
        const line5d = printedCents(mapped.text[SCHEDULE_A_FIELDS.line5dStateAndLocalTaxes]);
        const line5e = printedCents(mapped.text[SCHEDULE_A_FIELDS.line5eSaltDeduction]);
        expect(line5a).toBe(sched.saltLine5aCents);
        expect(line5d).toBe(line5a + line5b + line5c);
        expect(line5e).toBe(sched.saltCappedCents);
        expect(sched.saltCappedCents).toBe(Math.min(line5d, sched.saltLimitCents));
        expect(Boolean(mapped.checkboxes[SCHEDULE_A_FIELDS.line5aSalesTaxCheckbox])).toBe(sched.saltElection === "sales");
        if (c.roundingMode === "cents") {
          expect(line5b).toBe(c.realEstateTaxCents);
          expect(line5c).toBe(c.personalPropertyTaxesCents);
          for (const text of Object.values(mapped.text)) expect(text).toMatch(/\.\d\d$/);
        } else {
          expect(line5b % 100).toBe(0);
          expect(line5c % 100).toBe(0);
          expect(Math.abs(line5b - c.realEstateTaxCents)).toBeLessThanOrEqual(50);
          expect(Math.abs(line5c - c.personalPropertyTaxesCents)).toBeLessThanOrEqual(50);
          for (const text of Object.values(mapped.text)) expect(text).not.toContain(".");
        }
        const extraInput = { ...base, scheduleA: scheduleA(c.personalPropertyTaxesCents + c.extraPersonalCents), electItemized: true };
        const extra = calculateReturn(extraInput);
        const extraSched = extra.federal.scheduleA;
        expect(extraSched === undefined).toBe(false);
        if (!extraSched) return;
        expect(extra.invariants).toEqual([]);
        expect(extraSched.saltLimitCents).toBe(sched.saltLimitCents);
        expect(extraSched.saltCappedCents).toBeGreaterThanOrEqual(sched.saltCappedCents);
        expect(extraSched.saltCappedCents - sched.saltCappedCents).toBeLessThanOrEqual(c.extraPersonalCents);
        expect(extraSched.saltCappedCents).toBeLessThanOrEqual(extraSched.saltLimitCents);
        expect(mappedLine(extraInput, extra, SCHEDULE_A_FIELDS.line5cPersonalPropertyTaxes) - line5c).toBe(c.extraPersonalCents);
        expect(mappedLine(extraInput, extra, SCHEDULE_A_FIELDS.line5eSaltDeduction)).toBe(extraSched.saltCappedCents);
      },
    });
  });

  it.each(ROUNDING_MODES)(
    "stops at the SALT limit in %s rounding once personal property taxes push paid SALT to the cap",
    (roundingMode) => {
      for (const filingStatus of FILING_STATUSES) {
        const base = baseReturn({ taxYear: 2025, filingStatus, roundingMode, wagesCents: 12_000_000 });
        const huge = calculateReturn({
          ...base,
          electItemized: true,
          scheduleA: { stateAndLocalTaxesCents: 9_000_000, realEstateTaxesCents: 9_000_000, personalPropertyTaxesCents: 9_000_000 },
        });
        const limit = huge.federal.scheduleA!.saltLimitCents;
        expect(huge.federal.scheduleA!.saltCappedCents).toBe(limit);
        expect(limit % 100).toBe(0);

        const atCapScheduleA = { stateAndLocalTaxesCents: limit - 100_00, realEstateTaxesCents: 0, personalPropertyTaxesCents: 100_00 };
        const atCap = calculateReturn({ ...base, electItemized: true, scheduleA: atCapScheduleA });
        expect(atCap.federal.scheduleA!.saltCappedCents).toBe(limit);
        expect(
          mappedLine({ ...base, electItemized: true, scheduleA: atCapScheduleA }, atCap, SCHEDULE_A_FIELDS.line5dStateAndLocalTaxes),
        ).toBe(limit);
        expect(mappedLine({ ...base, electItemized: true, scheduleA: atCapScheduleA }, atCap, SCHEDULE_A_FIELDS.line5eSaltDeduction)).toBe(
          limit,
        );

        const belowCap = calculateReturn({ ...base, electItemized: true, scheduleA: { ...atCapScheduleA, personalPropertyTaxesCents: 0 } });
        expect(belowCap.federal.scheduleA!.saltCappedCents).toBe(limit - 100_00);

        const overCapScheduleA = { ...atCapScheduleA, personalPropertyTaxesCents: 200_00 };
        const overCap = calculateReturn({ ...base, electItemized: true, scheduleA: overCapScheduleA });
        expect(overCap.invariants).toEqual([]);
        expect(overCap.federal.scheduleA!.saltCappedCents).toBe(limit);
        expect(
          mappedLine({ ...base, electItemized: true, scheduleA: overCapScheduleA }, overCap, SCHEDULE_A_FIELDS.line5cPersonalPropertyTaxes),
        ).toBe(200_00);
        expect(
          mappedLine({ ...base, electItemized: true, scheduleA: overCapScheduleA }, overCap, SCHEDULE_A_FIELDS.line5dStateAndLocalTaxes),
        ).toBe(limit + 100_00);
        expect(
          mappedLine({ ...base, electItemized: true, scheduleA: overCapScheduleA }, overCap, SCHEDULE_A_FIELDS.line5eSaltDeduction),
        ).toBe(limit);
      }
    },
  );
});

describe("Form 6251 line 2a add-back for Schedule A other taxes", () => {
  it("adds other taxes back dollar-for-dollar so AMTI does not fall as other taxes rise", () => {
    runProperty({
      name: "form6251-line2a-other-taxes-add-back",
      runs: 24,
      baseSeed: 0x5a31_0003,
      generate: (rng) => ({ otherDollars: rng.int(0, 30_000), extraDollars: rng.int(1, 10_000) }),
      check: ({ otherDollars, extraDollars }) => {
        const build = (otherTaxesCents: number): TaxReturnInputDraft => ({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 40_000_000, box2FedWithheldCents: 0 }],
          isoBargainElementCents: 20_000_000,
          scheduleA: { stateAndLocalTaxesCents: 2_000_000, charitableCashCents: 2_000_000, otherTaxesCents },
        });
        const lowInput = build(otherDollars * 100);
        const highInput = build((otherDollars + extraDollars) * 100);
        const low = calculateReturn(lowInput);
        const high = calculateReturn(highInput);
        expect(low.invariants).toEqual([]);
        expect(high.invariants).toEqual([]);
        expect(low.federal.deductionUsed).toBe("itemized");
        expect(high.federal.deductionUsed).toBe("itemized");
        expect(high.federal.scheduleA?.otherTaxesCents).toBe((otherDollars + extraDollars) * 100);
        expect(high.federal.deductionCents - low.federal.deductionCents).toBe(extraDollars * 100);
        const lowForm = low.federal.form6251;
        const highForm = high.federal.form6251;
        expect(lowForm === undefined).toBe(false);
        expect(highForm === undefined).toBe(false);
        if (!lowForm || !highForm) return;
        expect(highForm.deductionAddBackCents - lowForm.deductionAddBackCents).toBe(extraDollars * 100);
        expect(highForm.deductionAddBackCents).toBe(high.federal.scheduleA!.saltCappedCents + high.federal.scheduleA!.otherTaxesCents);
        expect(highForm.amtiCents).toBe(lowForm.amtiCents);
        const mapped = mapForm6251Fields(TaxReturnInputSchema.parse(highInput), high);
        expect(printedCents(mapped.text[FORM_6251_FIELDS.line2aTaxesOrStandardDeduction])).toBe(
          high.federal.scheduleA!.saltCappedCents + high.federal.scheduleA!.otherTaxesCents,
        );
      },
    });
  });
});

describe.skipIf(!existsSync(TEMPLATE))("official 2025 Schedule A PDF readback for elected and mandatory itemizing", () => {
  let template: Buffer;
  beforeAll(() => {
    template = readFileSync(TEMPLATE);
  });

  async function readBack(input: TaxReturnInputDraft, result: ReturnType<typeof calculateReturn>) {
    const parsed = TaxReturnInputSchema.parse(input);
    const mapped = mapScheduleAFields(parsed, result);
    expect(mapped.divergence).toBeUndefined();
    const filled = await fillSingleTemplate(template, "Schedule A", mapped, false);
    expect(filled.warnings).toEqual([]);
    const form = (await PDFDocument.load(filled.savedBytes, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    for (const [name, text] of Object.entries(mapped.text)) {
      expect(form.getTextField(name).getText()).toBe(text);
    }
    for (const [name, checked] of Object.entries(mapped.checkboxes)) {
      expect(form.getCheckBox(name).isChecked()).toBe(checked);
    }
    expect(form.getCheckBox(SCHEDULE_A_FIELDS.line18Election).isChecked()).toBe(
      Boolean(mapped.checkboxes[SCHEDULE_A_FIELDS.line18Election]),
    );
    return { mapped, form };
  }

  it.each(ROUNDING_MODES)("reads back personal property taxes and the below-standard election in %s mode", async (roundingMode) => {
    const base = baseReturn({ taxYear: 2025, filingStatus: "single", roundingMode, wagesCents: 8_000_000 });
    const input: TaxReturnInputDraft = {
      ...base,
      electItemized: true,
      scheduleA: {
        stateAndLocalTaxesCents: 400_050,
        realEstateTaxesCents: 300_049,
        personalPropertyTaxesCents: 123_456,
        otherItemizedCents: 100_000,
      },
    };
    const result = calculateReturn(input);
    expect(result.federal.deductionUsed).toBe("itemized");
    const { mapped, form } = await readBack(input, result);
    expect(form.getCheckBox(SCHEDULE_A_FIELDS.line18Election).isChecked()).toBe(true);
    expect(printedCents(form.getTextField(SCHEDULE_A_FIELDS.line5cPersonalPropertyTaxes).getText())).toBe(
      roundingMode === "cents" ? 123_456 : 123_500,
    );
    expect(printedCents(form.getTextField(SCHEDULE_A_FIELDS.line17Total).getText())).toBe(result.federal.deductionCents);
    expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line5eSaltDeduction])).toBe(result.federal.scheduleA!.saltCappedCents);
    if (roundingMode === "wholeDollar") {
      for (const text of Object.values(mapped.text)) expect(text).not.toContain(".");
    } else {
      expect(form.getTextField(SCHEDULE_A_FIELDS.line5cPersonalPropertyTaxes).getText()).toContain(".");
    }
  });

  it.each(ROUNDING_MODES)(
    "reads back mandatory MFS itemizing with personal property taxes and no election box in %s mode",
    async (roundingMode) => {
      const base = baseReturn({ taxYear: 2025, filingStatus: "mfs", roundingMode, wagesCents: 9_000_000 });
      const input: TaxReturnInputDraft = {
        ...base,
        electItemized: true,
        spouseItemizes: true,
        scheduleA: { otherItemizedCents: 100_000, personalPropertyTaxesCents: 25_050 },
      };
      const result = calculateReturn(input);
      expect(result.federal.deductionUsed).toBe("itemized");
      const { form } = await readBack(input, result);
      expect(form.getCheckBox(SCHEDULE_A_FIELDS.line18Election).isChecked()).toBe(false);
      expect(printedCents(form.getTextField(SCHEDULE_A_FIELDS.line5cPersonalPropertyTaxes).getText())).toBe(
        roundingMode === "cents" ? 25_050 : 25_100,
      );
      expect(printedCents(form.getTextField(SCHEDULE_A_FIELDS.line17Total).getText())).toBe(result.federal.deductionCents);
    },
  );

  it("reports standard deduction plus net qualified disaster loss beside line 16 and leaves line 17 blank", () => {
    const input: TaxReturnInputDraft = {
      ...baseReturn({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", wagesCents: 9_000_000 }),
      qualifiedDisasterLossCents: 500_000,
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    expect(result.federal.deductionUsed).toBe("standard");
    const mapped = mapScheduleAFields(parsed, result);
    expect(mapped.divergence).toBeUndefined();
    expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line16Other])).toBe(result.federal.deductionCents);
    expect(mapped.text[SCHEDULE_A_FIELDS.line17Total]).toBeUndefined();
    const note = mapped.text[SCHEDULE_A_FIELDS.line16OtherDescription] ?? "";
    expect(note).toContain("Standard deduction");
    expect(note).toContain("5,000");
    expect(result.federal.deductionCents).toBeGreaterThan(500_000);
    const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040sa: mapped }, issues);
    expect(issues).toEqual([]);
    const mutated: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(
      result,
      { f1040sa: { ...mapped, text: { ...mapped.text, [SCHEDULE_A_FIELDS.line17Total]: "1.00" } } },
      mutated,
    );
    expect(mutated.some((issue) => issue.field === SCHEDULE_A_FIELDS.line17Total)).toBe(true);
  });

  it("property: other taxes on Schedule A line 6 increase itemized deductions dollar-for-dollar outside the SALT cap", () => {
    runProperty({
      name: "SCHEDULE_A_OTHER_TAXES_LINE6",
      runs: 30,
      baseSeed: 0x5a06_2025,
      generate: (rng) => ({ other: rng.int(0, 30_000), extra: rng.int(0, 10_000) }),
      check: ({ other, extra }) => {
        const build = (otherTaxesCents: number): TaxReturnInputDraft => ({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
          scheduleA: { stateAndLocalTaxesCents: 5_000_000, charitableCashCents: 2_000_000, otherTaxesCents },
        });
        const low = calculateReturn(build(other * 100));
        const high = calculateReturn(build((other + extra) * 100));
        expect(low.federal.deductionUsed).toBe("itemized");
        expect(high.federal.scheduleA?.saltCappedCents).toBe(low.federal.scheduleA?.saltCappedCents);
        expect(high.federal.scheduleA?.otherTaxesCents).toBe((other + extra) * 100);
        expect(high.federal.scheduleA!.itemizedBeforeSection68Cents - low.federal.scheduleA!.itemizedBeforeSection68Cents).toBe(
          extra * 100,
        );
        expect(high.federal.deductionCents - low.federal.deductionCents).toBe(extra * 100);
      },
    });
  });
});
