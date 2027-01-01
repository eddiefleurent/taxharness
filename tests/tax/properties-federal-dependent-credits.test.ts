import { existsSync, readFileSync } from "node:fs";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS, mapForm1040Fields, SCHEDULE_8812_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { app } from "../../src/server/app.js";
import {
  type FederalDependent,
  type FederalDependentCreditsInput,
  FILING_STATUSES,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const child: FederalDependent = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" };
const other: FederalDependent = { ...child, qualifyingChildUnder17: false };
const creditFacts = (dependents: FederalDependent[]): FederalDependentCreditsInput => ({
  dependents,
  primaryTin: "work_ssn",
  spouseTin: "work_ssn",
  specialSituations: false,
});
const wage = (box1WagesCents: number) => ({
  id: "w2",
  employer: "Synthetic employer",
  owner: "primary" as const,
  box1WagesCents,
  box2FedWithheldCents: 0,
});
const draft = (wages: number, dependents: FederalDependent[] = [child]): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "cents",
  state: "none",
  w2s: [wage(wages)],
  federalDependentCredits: creditFacts(dependents),
});

describe("Schedule 8812 properties", () => {
  it("phases out the combined CTC and ODC by each started $1,000 above the status threshold", () => {
    runProperty({
      name: "combined phaseout at each stepped boundary",
      runs: 400,
      baseSeed: 881201,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        steps: rng.int(-2, 110),
        offset: rng.pick([-100, -1, 0, 1, 100]),
        children: rng.int(1, 2),
        others: rng.int(0, 2),
      }),
      check: ({ taxYear, filingStatus, roundingMode, steps, offset, children, others }) => {
        const threshold = filingStatus === "mfj" ? 40_000_000 : 20_000_000;
        const income = threshold + steps * 100_000 + offset;
        const dependents = [...Array<FederalDependent>(children).fill(child), ...Array<FederalDependent>(others).fill(other)];
        const { federal } = calculateReturn({ ...draft(income, dependents), taxYear, filingStatus, roundingMode });
        const reportedOffset = roundingMode === "wholeDollar" ? Math.round(offset / 100) * 100 : offset;
        const excess = Math.max(0, steps * 100_000 + reportedOffset);
        const reduction = 5_000 * Math.ceil(excess / 100_000);
        const lines = federal.dependentCredits.schedule8812!.lines;
        expect(lines[9]).toBe(threshold);
        expect(lines[11]).toBe(reduction);
        expect(federal.childTaxCreditAndOdcCents).toBe(
          Math.max(0, (taxYear < 2025 ? 200_000 : 220_000) * children + 50_000 * others - reduction),
        );
        expect(federal.additionalChildTaxCreditCents).toBe(0);
      },
    });
  });

  it("limits line 19 after the foreign tax credit and adds line 28 only to payments", () => {
    runProperty({
      name: "tax, earned income, and child limits reconcile",
      runs: 500,
      baseSeed: 881202,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wageCents: rng.pick([249_999, 250_000, 250_001, rng.int(0, 8_000_000)]),
        scheduleCNetProfitCents: rng.int(-700_000, 700_000),
        roundingMode: rng.pick(ROUNDING_MODES),
        filingStatus: rng.pick(FILING_STATUSES),
        children: rng.int(0, 2),
        others: rng.int(0, 2),
      }),
      check: ({ taxYear, wageCents, children, others, roundingMode, filingStatus, scheduleCNetProfitCents }) => {
        const input = {
          ...draft(wageCents, [...Array<FederalDependent>(children).fill(child), ...Array<FederalDependent>(others).fill(other)]),
          taxYear,
          scheduleCNetProfitCents,
          roundingMode,
          filingStatus,
          fedEstimatedPaymentsCents: 10_000,
          form1099Divs: [{ id: "div", payer: "Synthetic broker", box1aOrdinaryDividendsCents: 500_000, box7ForeignTaxPaidCents: 12_000 }],
        };
        const actual = calculateReturn(input).federal;
        const baseline = calculateReturn({ ...input, federalDependentCredits: creditFacts([]) }).federal;
        const maximum = (taxYear < 2025 ? 200_000 : 220_000) * children + 50_000 * others;
        const line19 = Math.min(maximum, baseline.incomeTaxCents - baseline.foreignTaxCreditCents);
        const earnedIncome = Math.max(0, baseline.wagesCents + baseline.scheduleCNetProfitCents - baseline.deductibleHalfSeTaxCents);
        const base = Math.max(0, earnedIncome - 250_000);
        const incomeLimit =
          roundingMode === "wholeDollar"
            ? Number((BigInt(base) * 15n + 5_000n) / 10_000n) * 100
            : Number((BigInt(base) * 15n + 50n) / 100n);
        const line28 = Math.min(
          maximum - line19,
          children * { 2022: 150_000, 2023: 160_000, 2024: 170_000, 2025: 170_000, 2026: 170_000 }[taxYear],
          incomeLimit,
        );
        expect(actual.dependentCredits.finding).toBeUndefined();
        expect(actual.childTaxCreditAndOdcCents).toBeGreaterThanOrEqual(0);
        expect(actual.additionalChildTaxCreditCents).toBeGreaterThanOrEqual(0);
        expect(actual.foreignTaxCreditCents).toBe(baseline.foreignTaxCreditCents);
        expect(actual.childTaxCreditAndOdcCents).toBe(line19);
        expect(actual.additionalChildTaxCreditCents).toBe(line28);
        expect(actual.totalTaxCents).toBe(baseline.totalTaxCents - line19);
        expect(actual.totalPaymentsCents).toBe(baseline.totalPaymentsCents + line28);
        expect(actual.refundOrOwedCents).toBe(baseline.refundOrOwedCents + line19 + line28);
      },
    });
  });

  it("separates missing eligibility, confirmed ineligibility, and alternate-worksheet findings", () => {
    for (const taxYear of TAX_YEARS) {
      const input = { ...draft(1_700_000), taxYear };
      const base = calculateReturn({ ...input, federalDependentCredits: undefined }).federal;
      const absent = calculateReturn({ ...input, federalDependentCredits: creditFacts([]) }).federal;
      expect(base.dependentCredits.finding?.code).toBe("dependent_roster");
      expect(absent.dependentCredits.finding).toBeUndefined();
      expect(base.refundOrOwedCents).toBe(absent.refundOrOwedCents);
      const supported = calculateReturn(input).federal;
      expect(supported.dependentCredits.finding).toBeUndefined();
      expect(supported.dependentCredits.schedule8812?.lines[5]).toBe(taxYear < 2025 ? 200_000 : 220_000);
      const itinFiler = calculateReturn({
        ...input,
        federalDependentCredits: { ...creditFacts([child]), primaryTin: "other_timely_tin" },
      }).federal;
      expect(itinFiler.dependentCredits.dependentClasses).toEqual([taxYear < 2025 ? "ctc" : "odc"]);
    }
    for (const filingStatus of FILING_STATUSES) {
      const input = { ...draft(8_000_000), filingStatus };
      const facts = creditFacts([child]);
      const result = (change: Partial<FederalDependentCreditsInput>) =>
        calculateReturn({ ...input, federalDependentCredits: { ...facts, ...change } }).federal;
      expect(result({ primaryTin: undefined }).dependentCredits.finding?.code).toBe("taxpayer_tin");
      expect(result({ spouseTin: undefined }).dependentCredits.finding?.code).toBe(filingStatus === "mfj" ? "taxpayer_tin" : undefined);
      expect(result({ specialSituations: undefined }).dependentCredits.finding?.kind).toBe("missing");
      expect(result({ specialSituations: true }).dependentCredits.finding?.kind).toBe("unsupported");
      const highForeignTax = calculateReturn({
        ...input,
        form1099Divs: [{ id: "div", payer: "Synthetic broker", box1aOrdinaryDividendsCents: 100_000, box7ForeignTaxPaidCents: 61_000 }],
      }).federal.dependentCredits;
      expect(highForeignTax.finding?.message).toMatch(/direct-credit limit/);
      expect(highForeignTax.schedule8812).toBeUndefined();
      expect(result({ dependents: [{ ...child, tin: undefined }] }).dependentCredits.finding?.code).toBe("dependent_facts");
      expect(result({ dependents: [{ ...child, meetsCitizenshipRequirement: false }] }).dependentCredits.dependentClasses).toEqual([
        "none",
      ]);
      expect(result({ primaryTin: "none" }).childTaxCreditAndOdcCents).toBe(0);
      expect(result({ primaryTin: "other_timely_tin" }).childTaxCreditAndOdcCents).toBe(filingStatus === "mfj" ? 220_000 : 50_000);
      expect(result({ primaryTin: "other_timely_tin", spouseTin: "other_timely_tin" }).childTaxCreditAndOdcCents).toBe(50_000);
      expect(result({ dependents: [{ ...child, tin: "other_timely_tin" }, other] }).childTaxCreditAndOdcCents).toBe(100_000);
      expect(result({ spouseTin: "none" }).childTaxCreditAndOdcCents).toBe(filingStatus === "mfj" ? 0 : 220_000);
    }
    for (const count of [3, 4, 5]) {
      const dependents = Array<FederalDependent>(count).fill(child);
      const low = calculateReturn(draft(600_000, dependents)).federal;
      expect(low.dependentCredits.finding).toBeUndefined();
      expect(low.dependentCredits.schedule8812?.lines[21]).toBe(0);
      expect(low.dependentCredits.schedule8812?.lines[27]).toBe(52_500);
      expect(calculateReturn(draft(10_000_000, dependents)).federal.dependentCredits.finding).toBeUndefined();
    }
    const threeChildren = { ...draft(3_700_000, [child, child, child]), filingStatus: "mfj" as const };
    expect(calculateReturn(threeChildren).federal.dependentCredits.schedule8812?.lines[27]).toBe(510_000);
    const combatPay = draft(600_000);
    const flaggedCombatPay = calculateReturn({ ...combatPay, w2s: [{ ...wage(600_000), box12: [{ code: "Q", amountCents: 100_000 }] }] })
      .federal.dependentCredits;
    expect(flaggedCombatPay.finding?.message).toMatch(/Combat pay/);
    expect(flaggedCombatPay.additionalChildTaxCreditCents).toBe(0);
    expect(flaggedCombatPay.schedule8812?.lines[14]).toBe(0);
    expect(flaggedCombatPay.schedule8812?.lines[27]).toBeUndefined();
    const raw = {
      ...draft(2_500_000),
      federalDependentCredits: { ...creditFacts([child]), ssn: "forbidden-extra", dependents: [{ ...child, name: "forbidden-extra" }] },
    };
    expect(JSON.stringify(TaxReturnInputSchema.parse(raw).federalDependentCredits)).not.toContain("forbidden-extra");
  });

  it("reconciles lines 19, 21, 22, 28, 31, and 32 when two refundable credits coexist", () => {
    const input = {
      ...draft(2_700_000),
      roundingMode: "wholeDollar" as const,
      w2s: [
        { ...wage(1_000_000), socialSecurityTaxWithheldCents: 650_000 },
        { ...wage(1_700_000), id: "w3", employer: "Second synthetic employer", socialSecurityTaxWithheldCents: 650_000 },
      ],
    };
    const { text } = mapForm1040Fields(input, calculateReturn(input));
    const fields = FORM_1040_FIELDS;
    expect(text[fields.line19ChildTaxCredit]).toBe("1,128");
    expect(text[fields.line21TotalCredits]).toBe("1,128");
    expect(text[fields.line22TaxAfterCredits]).toBe("0");
    expect(text[fields.line28AdditionalChildTaxCredit]).toBe("1,072");
    expect(text[fields.line31Schedule3Payments]).toBe("2,082");
    expect(text[fields.line32OtherPayments]).toBe("3,154");
  });
});

const template = (key: string) => `assets/forms/2025/${key}.pdf`;
const templatesAvailable = ["f1040", "f1040s8", "f1040sb", "f1040sd", "f8949"].every((key) => existsSync(template(key)));

it.skipIf(!templatesAvailable)("reads the 2025 Schedule 8812 and Form 1040 amounts back from the API filing packet", async () => {
  const input = { ...draft(2_700_000, [child, other]), roundingMode: "wholeDollar" as const };
  const call = (payload: TaxReturnInputDraft, hasSchedule: boolean) =>
    app.request(
      "/api/export/pdf",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
      { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === "f1040s8" && !hasSchedule ? undefined : readFileSync(template(key))) },
    );
  const blockedResponse = await call(input, true);
  expect(blockedResponse.status).toBe(422);
  const blocked = (await blockedResponse.json()) as { error: string; reasons: Array<{ code: string }> };
  expect(blocked.error).toBe("export_blocked_not_ready");
  expect(blocked.reasons.map((r) => r.code)).toContain("EARNED_INCOME_CREDIT_REVIEW");

  const parsed = TaxReturnInputSchema.parse(input);
  const filled = await fillOfficialIrsForms(parsed, calculateReturn(parsed), {
    f1040: readFileSync(template("f1040")),
    f1040sb: readFileSync(template("f1040sb")),
    f1040sd: readFileSync(template("f1040sd")),
    f8949: readFileSync(template("f8949")),
    f1040s8: readFileSync(template("f1040s8")),
  });
  const pdf = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
  expect(pdf.getPageCount()).toBe(4);
  const form = pdf.getForm();
  const schedule = (line: keyof typeof SCHEDULE_8812_FIELDS) => form.getTextField(`f1040s8.${SCHEDULE_8812_FIELDS[line]}`).getText();
  const f1040 = (field: string) => form.getTextField(`f1040.${field}`).getText();
  expect(schedule(4)).toBe("1");
  expect(schedule(6)).toBe("1");
  expect(schedule(8)).toBe("2,700");
  expect(schedule(12)).toBe("2,700");
  expect(schedule(14)).toBe("1,128");
  expect(schedule("16a")).toBe("1,572");
  expect(schedule("18a")).toBe("27,000");
  expect(schedule(27)).toBe("1,572");
  expect(f1040(FORM_1040_FIELDS.line19ChildTaxCredit)).toBe(schedule(14));
  expect(f1040(FORM_1040_FIELDS.line28AdditionalChildTaxCredit)).toBe(schedule(27));
  const row7 = "f1040.topmostSubform[0].Page1[0].Table_Dependents[0].Row7[0]";
  expect(form.getCheckBox(`${row7}.Dependent1[0].c1_28[0]`).isChecked()).toBe(true);
  expect(form.getCheckBox(`${row7}.Dependent1[0].c1_28[1]`).isChecked()).toBe(false);
  expect(form.getCheckBox(`${row7}.Dependent2[0].c1_29[1]`).isChecked()).toBe(true);
  expect(form.getTextField("f1040s8.topmostSubform[0].Page1[0].f1_2[0]").getText()).toBeUndefined();
  expect(form.getTextField("f1040.topmostSubform[0].Page1[0].Table_Dependents[0].Row3[0].f1_39[0]").getText()).toBeUndefined();

  const missing = await call(input, false);
  expect(missing.status).toBe(422);
  expect(await missing.json()).toMatchObject({ error: "export_blocked_not_ready", status: "draft" });

  const readyInput = {
    ...draft(7_000_000, [child, other]),
    roundingMode: "wholeDollar" as const,
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
  };
  const readyResponse = await call(readyInput, true);
  expect(readyResponse.status).toBe(200);
  const readyPdf = await PDFDocument.load(await readyResponse.arrayBuffer());
  expect(readyPdf.getPageCount()).toBe(5);

  const summary = await app.request(
    "/api/export/pdf?mode=transfer-sheet",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(readyInput) },
    { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === "f1040s8" ? undefined : readFileSync(template(key))) },
  );
  expect(summary.status).toBe(200);
  const summaryPdf = await PDFDocument.load(await summary.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
  expect(summaryPdf.getPageCount()).toBe(1);
});
