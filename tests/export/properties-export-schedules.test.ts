import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsFormKey, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import {
  FORM_1040_FIELDS,
  FORM_2210_FIELDS,
  FORM_2441_FIELDS,
  FORM_6251_FIELDS,
  FORM_6252_FIELDS,
  FORM_8283_SECTION_A_ROWS,
  FORM_8606_FIELDS,
  FORM_8815_FIELDS,
  FORM_8839_FIELDS,
  FORM_8880_FIELDS,
  FORM_8889_FIELDS,
  FORM_8959_FIELDS,
  FORM_8960_FIELDS,
  FORM_8995A_FIELDS,
  type FormFieldValues,
  mapForm1040Fields,
  SCHEDULE_1_FIELDS,
  SCHEDULE_1A_FIELDS,
  SCHEDULE_2_FIELDS,
  SCHEDULE_3_FIELDS,
  SCHEDULE_A_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import {
  planSupportingForms,
  SUPPORTING_FORM_KEYS,
  SUPPORTING_FORMS,
  type SupportingIrsFormKey,
  supportingTemplateKey,
  triggeredSupportingForms,
} from "../../src/export/federal/supporting-forms.js";
import { packetReadiness } from "../../src/export/filing-pack.js";
import { app } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runAsyncProperty, runProperty, type SeededRng } from "../helpers/property-harness.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const CORE_KEYS = ["f1040", "f1040sb", "f1040sd", "f8949", "f1040s8"] as const;
const ALL_KEYS: readonly OfficialIrsFormKey[] = [...CORE_KEYS, ...SUPPORTING_FORM_KEYS];
const templateName = (key: OfficialIrsFormKey): string =>
  SUPPORTING_FORM_KEYS.includes(key as SupportingIrsFormKey) ? supportingTemplateKey(key as SupportingIrsFormKey) : key;
const HAS_ALL_TEMPLATES = ALL_KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${templateName(key)}.pdf`)));
const PRESENT = new Uint8Array([1]);
const PRESENT_TEMPLATES = Object.fromEntries(SUPPORTING_FORM_KEYS.map((key) => [key, PRESENT]));

function amount(text: string | undefined): bigint {
  if (text === undefined || text === "") return 0n;
  const negative = text.startsWith("-") || text.startsWith("(");
  const [whole, fraction = ""] = text.replace(/[-(),]/g, "").split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt(`${fraction}00`.slice(0, 2));
  return negative ? -cents : cents;
}

function scheduleReturn(rng: SeededRng): TaxReturnInputDraft {
  const status = rng.pick(["single", "mfj", "hoh", "mfs"] as const);
  const wages = rng.pick([45_000_00, 160_000_00, 265_000_00]) + rng.int(0, 99_99);
  const dividends = rng.int(1, 40_000_00);
  return {
    taxYear: 2025,
    filingStatus: status,
    roundingMode: rng.pick(ROUNDING_MODES),
    state: "none",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic",
        box1WagesCents: wages,
        box2FedWithheldCents: rng.int(0, 40_000_00),
        box3SsWagesCents: Math.min(wages, 176_100_00),
        socialSecurityTaxWithheldCents: Math.round(Math.min(wages, 176_100_00) * 0.062),
        box5MedicareWagesCents: wages,
        box6MedicareWithheldCents: rng.bool() ? Math.round(wages * 0.0145) + rng.int(0, 900_00) : 0,
        ...(rng.bool(0.15) ? { box10DependentCareBenefitsCents: rng.int(100_00, 6_000_00) } : {}),
      },
      ...(rng.bool(0.2)
        ? [
            {
              id: "w2",
              owner: "primary" as const,
              employer: "Second",
              box1WagesCents: 90_000_00,
              box2FedWithheldCents: 0,
              box3SsWagesCents: 90_000_00,
              socialSecurityTaxWithheldCents: 5_580_00,
            },
          ]
        : []),
    ],
    form1099Ints: rng.bool()
      ? [
          {
            id: "i",
            payer: "Bank",
            box1InterestCents: rng.int(1, 60_000_00),
            ...(rng.bool(0.3) ? { box2EarlyWithdrawalPenaltyCents: rng.int(1, 500_00) } : {}),
          },
        ]
      : [],
    form1099Divs: rng.bool()
      ? [
          {
            id: "d",
            payer: "Fund",
            box1aOrdinaryDividendsCents: dividends,
            box1bQualifiedDividendsCents: rng.int(0, dividends),
            box7ForeignTaxPaidCents: rng.bool(0.3) ? rng.int(1, 500_00) : 0,
          },
        ]
      : [],
    form1099Necs: rng.bool(0.3)
      ? [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: rng.int(1_000_00, 90_000_00) }]
      : [],
    form1099Rs: rng.bool(0.2)
      ? [{ id: "r", payer: "Plan", box1GrossDistributionCents: rng.int(1, 20_000_00), box7DistributionCode: "1" }]
      : [],
    isoBargainElementCents: rng.bool(0.25) ? rng.int(1, 400_000_00) : 0,
    priorYearAmtCreditCents: rng.bool(0.1) ? rng.int(1, 20_000_00) : 0,
    ...(rng.bool(0.35)
      ? {
          scheduleA: {
            stateAndLocalTaxesCents: rng.int(0, 50_000_00),
            mortgageInterestCents: rng.int(0, 30_000_00),
            charitableCashCents: rng.int(0, 10_000_00),
            charitableNonCashCents: rng.int(0, 3_000_00),
            medicalExpensesCents: rng.pick([0, rng.int(1, 40_000_00)]),
            otherItemizedCents: rng.pick([0, rng.int(1, 2_000_00)]),
          },
        }
      : rng.bool(0.08)
        ? { itemizedDeductionsCents: rng.int(30_000_00, 60_000_00) }
        : {}),
    ...(rng.bool(0.25)
      ? {
          hsa: {
            coverage: rng.pick(["self", "family"] as const),
            directContributionsCents: rng.int(1, 4_000_00),
            age55OrOlder: rng.bool(0.3),
            ...(status === "mfj" && rng.bool(0.4)
              ? {
                  spouseCoverage: rng.pick(["self", "family"] as const),
                  spouseDirectContributionsCents: rng.int(100_00, 3_000_00),
                  spouseAge55OrOlder: rng.bool(0.3),
                }
              : {}),
          },
        }
      : {}),
    ...(rng.bool(0.2)
      ? {
          form2210: {
            priorYearTaxCents: rng.int(5_000_00, 40_000_00),
            priorYearAgiCents: rng.int(80_000_00, 200_000_00),
            ...(rng.bool(0.5)
              ? {
                  quarterlyEstimatedPaymentsCents: [
                    rng.int(0, 2_000_00),
                    rng.int(0, 2_000_00),
                    rng.int(0, 2_000_00),
                    rng.int(0, 2_000_00),
                  ] as [number, number, number, number],
                }
              : {}),
          },
        }
      : {}),
    adjustmentsToIncomeCents: rng.bool(0.15) ? rng.int(1, 5_000_00) : 0,
    scheduleEOrdinaryIncomeCents: rng.bool(0.15) ? rng.int(-20_000_00, 30_000_00) : 0,
    ...(rng.bool(0.2)
      ? {
          form8606: {
            nondeductibleBasisCents: 7_000_00,
            priorBasisCents: rng.pick([0, rng.int(1, 20_000_00)]),
            rothConversionCents: rng.int(0, 7_500_00),
            yearEndTraditionalIraValueCents: rng.pick([0, rng.int(1, 50_000_00)]),
            traditionalIraDistributionsCents: rng.pick([0, rng.int(1, 5_000_00)]),
          },
        }
      : {}),
    dependentCareExpensesCents: rng.bool(0.25) ? rng.int(1, 8_000_00) : 0,
    dependentCareQualifyingPersons: rng.int(0, 2),
    ...(rng.bool(0.3)
      ? {
          obbbDeductions: {
            qualifiedTipsCents: rng.pick([0, rng.int(1, 30_000_00)]),
            qualifiedOvertimeCents: rng.pick([0, rng.int(1, 30_000_00)]),
            primaryAge65OrOlder: rng.bool(),
            spouseAge65OrOlder: rng.bool(),
            qualifiedAutoLoanInterestCents: rng.pick([0, rng.int(1, 12_000_00)]),
          },
        }
      : {}),
  };
}

type Plan = ReturnType<typeof planSupportingForms>;

function attachedText(plan: Plan, key: SupportingIrsFormKey): Record<string, string> | undefined {
  return plan.attach.find((form) => form.key === key)?.values.text;
}

function checkCrossForm(result: TaxCalculationResult, f1040: FormFieldValues, plan: Plan): void {
  const line = (name: string) => amount(f1040.text[name]);
  const F = FORM_1040_FIELDS;
  const pairs: Array<[SupportingIrsFormKey, string, bigint]> = [
    ["f1040s1", SCHEDULE_1_FIELDS.line10AdditionalIncome, line(F.line8OtherIncome)],
    ["f1040s1", SCHEDULE_1_FIELDS.line26Adjustments, line(F.line10Adjustments)],
    ["f1040sa", SCHEDULE_A_FIELDS.line17Total, line(F.line12eDeduction)],
    ["f1040s1a", SCHEDULE_1A_FIELDS.line38Total, line(F.line13bScheduleOneADeductions)],
    ["f1040s2", SCHEDULE_2_FIELDS.line3PartOneTotal, line(F.line17Schedule2Part1)],
    ["f1040s2", SCHEDULE_2_FIELDS.line21TotalOtherTaxes, line(F.line23OtherTaxes)],
    ["f1040s3", SCHEDULE_3_FIELDS.line8NonrefundableCredits, line(F.line20Schedule3Credits)],
    ["f1040s3", SCHEDULE_3_FIELDS.line15OtherPayments, line(F.line31Schedule3Payments)],
    ["f8959", FORM_8959_FIELDS.line24TotalWithholding, line(F.line25cOtherWithholding)],
  ];
  for (const [key, field, expected] of pairs) {
    const text = attachedText(plan, key);
    if (text) expect(`${key} ${field} ${amount(text[field])}`).toBe(`${key} ${field} ${expected}`);
  }
  const s1 = attachedText(plan, "f1040s1");
  const s2 = attachedText(plan, "f1040s2");
  const s3 = attachedText(plan, "f1040s3");
  const links: Array<[SupportingIrsFormKey, string, Record<string, string> | undefined, string]> = [
    ["f6251", FORM_6251_FIELDS.line11Amt, s2, SCHEDULE_2_FIELDS.line2Amt],
    ["f8959", FORM_8959_FIELDS.line18TotalTax, s2, SCHEDULE_2_FIELDS.line11AdditionalMedicareTax],
    ["f8960", FORM_8960_FIELDS.line17Tax, s2, SCHEDULE_2_FIELDS.line12NetInvestmentIncomeTax],
    ["f2441", FORM_2441_FIELDS.line11Credit, s3, SCHEDULE_3_FIELDS.line2DependentCareCredit],
  ];
  for (const [key, field, target, targetField] of links) {
    const text = attachedText(plan, key);
    if (text && target) expect(`${key} ${amount(text[field])}`).toBe(`${key} ${amount(target[targetField])}`);
  }
  const f8889 = plan.attach.find((form) => form.key === "f8889")?.values;
  if (f8889 && s1) {
    const dedSum =
      amount(f8889.text[FORM_8889_FIELDS.line13Deduction]) +
      (f8889.extraCopies ?? []).reduce((sum, copy) => sum + amount(copy.values.text[FORM_8889_FIELDS.line13Deduction]), 0n);
    expect(dedSum).toBe(amount(s1[SCHEDULE_1_FIELDS.line13HsaDeduction]));
  }
  const f2210 = attachedText(plan, "f2210");
  if (f2210) {
    expect(amount(f2210[FORM_2210_FIELDS.line1TaxAfterCredits])).toBe(line(F.line22TaxAfterCredits));
    expect(amount(f2210[FORM_2210_FIELDS.line2OtherTaxes])).toBe(line(F.line23OtherTaxes));
  }
  expect(amount(f1040.text[F.line24TotalTax])).toBe(BigInt(result.federal.totalTaxCents));
}

describe("conditional supporting schedules", () => {
  it("attaches every triggered schedule that reconciles with Form 1040 and keeps a manual step for the rest", () => {
    runProperty({
      name: "supporting schedule reconciliation",
      runs: 400,
      baseSeed: 41_000,
      generate: scheduleReturn,
      check: (input) => {
        const result = calculateReturn(input);
        const triggered = triggeredSupportingForms(input, result);
        const plan = planSupportingForms(input, result, PRESENT_TEMPLATES);
        const diverged = new Set(plan.manualSteps.filter((step) => /was not attached/.test(step.message)).map((step) => step.message));
        for (const key of triggered) {
          const label = SUPPORTING_FORMS[key].label;
          const kept = [...diverged].some((message) => message.startsWith(`${label} was not attached`));
          expect(`${key}:${plan.attached.has(key) !== kept}`).toBe(`${key}:true`);
        }
        expect([...plan.attached].every((key) => triggered.includes(key))).toBe(true);
        const f1040 = mapForm1040Fields(input, result, plan.attached);
        checkCrossForm(result, f1040, plan);
        const decimals = /\.\d\d$/;
        const counts = new Set<string>([
          FORM_8606_FIELDS.line10Whole,
          FORM_8606_FIELDS.line10Decimal,
          FORM_2441_FIELDS.line8Decimal,
          FORM_8880_FIELDS.line9DecimalRate,
          FORM_8995A_FIELDS.line24PhaseInPercentage,
          FORM_6252_FIELDS.line19GrossProfitRatio,
          FORM_8815_FIELDS.line7RatioWhole,
          FORM_8815_FIELDS.line7RatioDecimal,
          FORM_8815_FIELDS.line12RatioWhole,
          FORM_8815_FIELDS.line12RatioDecimal,
          FORM_8839_FIELDS.line9RatioWhole,
          FORM_8839_FIELDS.line9RatioDecimal,
          SCHEDULE_1A_FIELDS.tips.steps,
          SCHEDULE_1A_FIELDS.overtime.steps,
          SCHEDULE_1A_FIELDS.autoLoan.steps,
          "topmostSubform[0].Page1[0].Table_Line1b[0].RowA[0].f1_6[0]",
          "topmostSubform[0].Page1[0].Table_Line1b[0].RowB[0].f1_7[0]",
          "topmostSubform[0].Page1[0].Table_Line1b[0].RowC[0].f1_8[0]",
          ...FORM_8283_SECTION_A_ROWS.map((row) => row.dateContributed),
        ]);
        for (const form of plan.attach) {
          for (const [name, text] of Object.entries(form.values.text)) {
            if (counts.has(name) || !/^-?[\d,]+(\.\d\d)?$/.test(text)) continue;
            expect(`${form.key} ${name} ${decimals.test(text)}`).toBe(`${form.key} ${name} ${input.roundingMode === "cents"}`);
          }
        }
        const codes = packetReadiness(input, result, { attachedForms: [...plan.attached], manualSteps: plan.manualSteps }).manualSteps.map(
          (step) => step.code,
        );
        if (plan.attached.has("f1040s1a")) expect(codes).not.toContain("SCHEDULE_1A_LINE_13B");
        if (plan.attached.has("f1040s2") && plan.attached.has("f6251")) expect(codes).not.toContain("SCHEDULE_2_LINE_17");
        if (plan.attached.has("f1040s3")) expect(codes).not.toContain("SCHEDULE_3_LINE_31");
        if (plan.attached.has("f8889")) expect(codes).not.toContain("FORM_8889_HSA_DETAILS");
        if (result.federal.amtCents > 0 && !plan.attached.has("f6251")) expect(codes).toContain("SCHEDULE_2_LINE_17");
        if (result.federal.obbbDeductionsCents > 0 && !plan.attached.has("f1040s1a")) expect(codes).toContain("SCHEDULE_1A_LINE_13B");
      },
    });
  });

  it("keeps a simple W-2-only return free of supporting schedules", () => {
    runProperty({
      name: "W-2 only minimal packet",
      runs: 120,
      baseSeed: 42_000,
      generate: (rng: SeededRng) => {
        const wages = rng.int(1, 199_999_99);
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
          roundingMode: rng.pick(ROUNDING_MODES),
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w",
              owner: "primary",
              employer: "Synthetic",
              box1WagesCents: wages,
              box2FedWithheldCents: rng.int(0, wages),
              box6MedicareWithheldCents: Math.floor(wages * 0.0145),
            },
          ],
        };
        return input;
      },
      check: (input) => {
        const result = calculateReturn(input);
        expect(triggeredSupportingForms(input, result)).toEqual([]);
        const plan = planSupportingForms(input, result, PRESENT_TEMPLATES);
        expect([plan.attach, plan.manualSteps]).toEqual([[], []]);
      },
    });
  });
});

describe.skipIf(!HAS_ALL_TEMPLATES)("official 2025 supporting AcroForms", () => {
  let templates: OfficialIrsTemplates;
  beforeAll(() => {
    templates = Object.fromEntries(
      ALL_KEYS.map((key) => [key, new Uint8Array(readFileSync(resolve(FORMS_DIR, `${templateName(key)}.pdf`)))]),
    ) as OfficialIrsTemplates;
  });

  it("reads back every attached supporting form field from the merged packet in both rounding modes", async () => {
    await runAsyncProperty({
      name: "supporting AcroForm read-back",
      runs: 8,
      baseSeed: 43_000,
      generate: scheduleReturn,
      check: async (input) => {
        const result = calculateReturn(input);
        const filled = await fillOfficialIrsForms(input, result, templates);
        expect(filled.warnings.filter((warning) => /missing AcroForm|expected PDF/.test(warning))).toEqual([]);
        const plan = planSupportingForms(input, result, templates);
        expect(filled.attachedForms).toEqual(SUPPORTING_FORM_KEYS.filter((key) => plan.attached.has(key)));
        const form = (await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
        for (const attached of plan.attach) {
          for (const [name, text] of Object.entries(attached.values.text)) {
            expect(`${attached.key}.${name}=${form.getTextField(`${attached.key}.${name}`).getText()}`).toBe(
              `${attached.key}.${name}=${text}`,
            );
          }
          for (const [name, checked] of Object.entries(attached.values.checkboxes)) {
            expect(form.getCheckBox(`${attached.key}.${name}`).isChecked()).toBe(checked);
          }
          for (const copy of attached.values.extraCopies ?? []) {
            const copyPrefix = `${attached.key}_${copy.suffix}`;
            for (const [name, text] of Object.entries(copy.values.text)) {
              expect(`${copyPrefix}.${name}=${form.getTextField(`${copyPrefix}.${name}`).getText()}`).toBe(`${copyPrefix}.${name}=${text}`);
            }
            for (const [name, checked] of Object.entries(copy.values.checkboxes)) {
              expect(form.getCheckBox(`${copyPrefix}.${name}`).isChecked()).toBe(checked);
            }
          }
        }
        const names = form.getFields().map((field) => field.getName());
        for (const key of SUPPORTING_FORM_KEYS) {
          expect(names.some((name) => name.startsWith(`${key}.`))).toBe(plan.attached.has(key));
        }
      },
    });
  }, 120_000);

  it("attaches triggered schedules through the PDF export route and keeps unavailable ones manual", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [1, 2].map((i) => ({
        id: `w${i}`,
        owner: "primary" as const,
        employer: `Employer ${i}`,
        box1WagesCents: 100_000_00,
        box2FedWithheldCents: 0,
        socialSecurityTaxWithheldCents: 6_200_00,
      })),
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    };
    const request = (skip: OfficialIrsFormKey | undefined) =>
      app.request(
        "/api/export/pdf",
        { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
        { LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => (key === skip ? undefined : templates[key]) },
      );
    const attached = (
      await PDFDocument.load(await (await request(undefined)).arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest })
    ).getForm();
    expect(attached.getTextField(`f1040s3.${SCHEDULE_3_FIELDS.line15OtherPayments}`).getText()).toBe("1,482");
    expect(attached.getTextField(`f1040.${FORM_1040_FIELDS.line31Schedule3Payments}`).getText()).toBe("1,482");
    const withoutSchedule3 = await request("f1040s3");
    expect(withoutSchedule3.status).toBe(422);
    expect(withoutSchedule3.headers.get("Content-Disposition")).toBeNull();
    expect(await withoutSchedule3.json()).toMatchObject({
      error: "export_blocked_not_ready",
      reasons: [{ code: "SUPPORTING_TEMPLATE_MISSING_F1040S3" }],
    });
    const result = calculateReturn(input);
    expect(
      packetReadiness(input, result, { attachedForms: ["f1040s3"], manualSteps: [] }).manualSteps.map((step) => step.code),
    ).not.toContain("SCHEDULE_3_LINE_31");
    expect(packetReadiness(input, result, { attachedForms: [], manualSteps: [] }).manualSteps.map((step) => step.code)).toContain(
      "SCHEDULE_3_LINE_31",
    );
  });

  it("produces the same minimal packet for a W-2-only return with or without supporting templates", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 72_000_00, box2FedWithheldCents: 8_000_00 }],
    };
    const result = calculateReturn(input);
    const core = Object.fromEntries(CORE_KEYS.map((key) => [key, templates[key]])) as OfficialIrsTemplates;
    const [full, minimal] = await Promise.all([fillOfficialIrsForms(input, result, templates), fillOfficialIrsForms(input, result, core)]);
    expect(full.attachedForms).toEqual([]);
    expect((await PDFDocument.load(full.pdf, { parseSpeed: ParseSpeeds.Fastest })).getPageCount()).toBe(
      (await PDFDocument.load(minimal.pdf, { parseSpeed: ParseSpeeds.Fastest })).getPageCount(),
    );
    expect(full.warnings).toEqual(minimal.warnings);
  });
});
