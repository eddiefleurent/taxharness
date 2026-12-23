import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { form982Triggered } from "../../src/export/federal/f982-fields.js";
import { fillOfficialIrsForms, mapForm982Fields, mapSchedule1Fields, type OfficialIrsTemplates } from "../../src/export/index.js";
import { reconcileBusinessInvestorBreaks } from "../../src/export/reconcile/runtime-reconcile-breaks.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runAsyncProperty, runProperty, type SeededRng } from "../helpers/property-harness.js";

const FORM_DIR = resolve("assets/forms/2025");
const TEMPLATE_KEYS = ["f1040", "f1040s1", "f1040s2", "f982"] as const;
const HAS_TEMPLATES = TEMPLATE_KEYS.every((key) => existsSync(resolve(FORM_DIR, `${key}.pdf`)));

const PAGE1 = "topmostSubform[0].Page1[0]";
const WIDGET = {
  line2: `${PAGE1}.f1_3[0]`,
  line4: `${PAGE1}.f1_4[0]`,
  line5: `${PAGE1}.f1_5[0]`,
  line6: `${PAGE1}.f1_6[0]`,
  line7: `${PAGE1}.f1_7[0]`,
  line8: `${PAGE1}.f1_8[0]`,
  line9: `${PAGE1}.f1_9[0]`,
  line10a: `${PAGE1}.f1_10[0]`,
  line10b: `${PAGE1}.f1_11[0]`,
  line11a: `${PAGE1}.f1_12[0]`,
  line11b: `${PAGE1}.f1_13[0]`,
  line11c: `${PAGE1}.f1_14[0]`,
  line12: `${PAGE1}.f1_15[0]`,
  line13: `${PAGE1}.f1_16[0]`,
} as const;
const SCHEDULE_1_LINE_8A = `${PAGE1}.Line8a_ReadOrder[0].f1_13[0]`;

type WidgetLine = keyof typeof WIDGET;

interface Scenario {
  elect: boolean;
  realProperty: boolean;
  farm: boolean;
  nol: number;
  gbc: number;
  mtc: number;
  capLoss: number;
  basis: number;
  residence: number;
  passive: number;
  foreign: number;
}

function money(rng: SeededRng): number {
  return rng.bool(0.3) ? 0 : rng.int(1, 9_000) * 100;
}

function scenario(rng: SeededRng): Scenario {
  const basis = money(rng);
  return {
    elect: rng.bool(),
    realProperty: rng.bool(),
    farm: rng.bool(0.3),
    nol: money(rng),
    gbc: money(rng),
    mtc: money(rng),
    capLoss: money(rng),
    basis: basis === 0 ? 100 : basis,
    residence: money(rng),
    passive: money(rng),
    foreign: money(rng),
  };
}

function draft(s: Scenario): Partial<TaxReturnInputDraft> {
  return {
    form982: {
      canceledDebtCents: 90_000_00,
      liabilitiesBeforeDischargeCents: 200_000_00,
      assetsFmvBeforeDischargeCents: 100_000_00,
      insolvency: true,
      qualifiedRealPropertyBusiness: s.realProperty,
      qualifiedFarmIndebtedness: s.farm,
      electBasisReductionFirst: s.elect,
      nolReductionCents: s.nol,
      generalBusinessCreditReductionCents: s.gbc,
      minimumTaxCreditReductionCents: s.mtc,
      capitalLossCarryoverReductionCents: s.capLoss,
      basisReductionCents: s.basis,
      principalResidenceBasisReductionCents: s.residence,
      passiveActivityLossReductionCents: s.passive,
      foreignTaxCreditReductionCents: s.foreign,
    },
  };
}

function build(extra: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 150_000_00, box2FedWithheldCents: 20_000_00 }],
    ...extra,
  });
  return { input, result: calculateReturn(input) };
}

function dollars(cents: number): string {
  return cents === 0 ? "" : (cents / 100).toLocaleString("en-US");
}

function expectedLines(s: Scenario): Record<WidgetLine, number> {
  const basisFirst = s.elect;
  const basisLine4 = !s.elect && s.realProperty;
  const basisLine10a = !s.elect && !s.realProperty;
  return {
    line2: 90_000_00,
    line4: basisLine4 ? s.basis : 0,
    line5: basisFirst ? s.basis : 0,
    line6: s.nol,
    line7: s.gbc,
    line8: s.mtc,
    line9: s.capLoss,
    line10a: basisLine10a ? s.basis : 0,
    line10b: s.residence,
    line11a: 0,
    line11b: 0,
    line11c: 0,
    line12: s.passive,
    line13: s.foreign,
  };
}

const WIDGET_LINES: readonly WidgetLine[] = [
  "line2",
  "line4",
  "line5",
  "line6",
  "line7",
  "line8",
  "line9",
  "line10a",
  "line10b",
  "line11a",
  "line11b",
  "line11c",
  "line12",
  "line13",
];

function templates(): OfficialIrsTemplates {
  const out: OfficialIrsTemplates = {};
  for (const key of TEMPLATE_KEYS) out[key] = new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
  return out;
}

async function readTexts(bytes: Uint8Array | undefined, fields: readonly string[]): Promise<string[]> {
  if (!bytes) throw new Error("missing filled PDF");
  const form = (await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest })).getForm();
  return fields.map((name) => {
    const field = form.getField(name);
    if (!(field instanceof PDFTextField)) throw new Error(`not a text field: ${name}`);
    return field.getText() ?? "";
  });
}

describe("Form 982 Part II reductions land on the official 2025 lines", () => {
  it.skipIf(!HAS_TEMPLATES)(
    "reads every populated reduction back from its printed line before flattening",
    async () => {
      const tpl = templates();
      await runAsyncProperty({
        name: "form 982 widget routing",
        runs: 12,
        baseSeed: 982_001,
        generate: scenario,
        check: async (s) => {
          const { input, result } = build(draft(s));
          const filled = await fillOfficialIrsForms(input, result, tpl, { strict: true, flatten: false });
          const texts = await readTexts(
            filled.forms?.f982,
            WIDGET_LINES.map((line) => WIDGET[line]),
          );
          const want = expectedLines(s);
          WIDGET_LINES.forEach((line, i) => {
            expect(texts[i], line).toBe(dollars(want[line]));
          });
        },
      });
    },
    60_000,
  );

  it("flags any reduction written to the wrong widget or dropped", () => {
    runProperty({
      name: "form 982 reconcile strictness",
      runs: 60,
      baseSeed: 982_101,
      generate: (rng) => ({ s: scenario(rng), victim: rng.int(0, 1000) }),
      check: ({ s, victim }) => {
        const { input, result } = build(draft(s));
        const mapped = mapForm982Fields(input, result);
        const clean: ExportReconciliationIssue[] = [];
        reconcileBusinessInvestorBreaks(result, { f982: mapped }, clean);
        expect(clean).toEqual([]);
        const populated = Object.entries(mapped.text).filter(([name, text]) => text !== "" && name !== WIDGET.line2);
        const pick = populated[victim % populated.length];
        if (!pick) throw new Error("no populated reduction");
        const [name, text] = pick;
        const dropped: ExportReconciliationIssue[] = [];
        reconcileBusinessInvestorBreaks(result, { f982: { ...mapped, text: { ...mapped.text, [name]: "" } } }, dropped);
        expect(dropped.some((issue) => issue.field === name && issue.code === "line_mismatch")).toBe(true);
        const farmWidget = [WIDGET.line11a, WIDGET.line11b, WIDGET.line11c][victim % 3] ?? WIDGET.line11a;
        const misrouted: ExportReconciliationIssue[] = [];
        const moved = { ...mapped.text, [name]: "", [farmWidget]: text };
        reconcileBusinessInvestorBreaks(result, { f982: { ...mapped, text: moved } }, misrouted);
        expect(misrouted.some((issue) => issue.field === farmWidget)).toBe(true);
        expect(misrouted.some((issue) => issue.field === name)).toBe(true);
      },
    });
  });

  it("handles solvent 1e principal residence export and fences solvent 1c and 1d elections", () => {
    const solvent1e = build({
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
      form982: {
        canceledDebtCents: 50_000_00,
        liabilitiesBeforeDischargeCents: 100_000_00,
        assetsFmvBeforeDischargeCents: 300_000_00,
        insolvency: false,
        qualifiedPrincipalResidence: true,
        principalResidenceBasisReductionCents: 50_000_00,
      },
    });
    expect(form982Triggered(solvent1e.input, solvent1e.result)).toBe(true);
    expect(solvent1e.result.federal.form982?.appliedExclusion).toBe("principal_residence");
    expect(solvent1e.result.federal.form982?.excludedCanceledDebtCents).toBe(50_000_00);
    expect(solvent1e.result.federal.form982?.taxableCanceledDebtCents).toBe(0);
    const mapped1e = mapForm982Fields(solvent1e.input, solvent1e.result);
    expect(mapped1e.checkboxes[`${PAGE1}.c1_5[0]`]).toBe(true);
    expect(mapped1e.text[WIDGET.line2]).toBe("50,000");
    expect(mapped1e.text[WIDGET.line10b]).toBe("50,000");
    const clean1e: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(solvent1e.result, { f982: mapped1e }, clean1e);
    expect(clean1e).toEqual([]);
    expect(filingReadiness(solvent1e.input, solvent1e.result).status).toBe("ready");

    for (const unsupported of [
      { qualifiedFarmIndebtedness: true, qualifiedRealPropertyBusiness: false },
      { qualifiedFarmIndebtedness: false, qualifiedRealPropertyBusiness: true },
    ] as const) {
      const solventUnsupported = build({
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
        form982: {
          canceledDebtCents: 50_000_00,
          liabilitiesBeforeDischargeCents: 100_000_00,
          assetsFmvBeforeDischargeCents: 300_000_00,
          insolvency: false,
          ...unsupported,
        },
      });
      expect(solventUnsupported.result.warnings.some((w) => w.code === "FORM_982_UNSUPPORTED_EXCLUSION")).toBe(true);
      expect(filingReadiness(solventUnsupported.input, solventUnsupported.result).status).toBe("draft");
    }
  });
});

describe("Schedule 1 line 8a prints a positive magnitude inside the printed parentheses", () => {
  const nolDraft = (carryCents: number): Partial<TaxReturnInputDraft> => ({
    nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: carryCents },
  });

  it.skipIf(!HAS_TEMPLATES)(
    "reads a sign-free amount from the 8a widget",
    async () => {
      const tpl = templates();
      await runAsyncProperty({
        name: "schedule 1 line 8a readback",
        runs: 10,
        baseSeed: 8_001,
        generate: (rng) => rng.int(100, 40_000) * 100,
        check: async (carry) => {
          const { input, result } = build(nolDraft(carry));
          const filled = await fillOfficialIrsForms(input, result, tpl, { strict: true, flatten: false });
          const [text] = await readTexts(filled.forms?.f1040s1, [SCHEDULE_1_LINE_8A]);
          expect(text).toBe(dollars(carry));
          expect(text).not.toMatch(/[-()]/);
        },
      });
    },
    60_000,
  );

  it("reconciler rejects signed or parenthesised 8a text and accepts the positive magnitude", () => {
    runProperty({
      name: "schedule 1 line 8a reconcile",
      runs: 40,
      baseSeed: 8_101,
      generate: (rng) => rng.int(100, 40_000) * 100,
      check: (carry) => {
        const { input, result } = build(nolDraft(carry));
        const mapped = mapSchedule1Fields(input, result);
        expect(mapped.text[SCHEDULE_1_LINE_8A]).toBe(dollars(carry));
        const clean: ExportReconciliationIssue[] = [];
        reconcileSupportingForms(result, { f1040s1: mapped }, clean);
        expect(clean).toEqual([]);
        for (const bad of [`-${dollars(carry)}`, `(${dollars(carry)})`, dollars(carry + 100), ""]) {
          const issues: ExportReconciliationIssue[] = [];
          reconcileSupportingForms(result, { f1040s1: { ...mapped, text: { ...mapped.text, [SCHEDULE_1_LINE_8A]: bad } } }, issues);
          expect(issues.some((issue) => issue.field === SCHEDULE_1_LINE_8A && issue.code === "line_mismatch")).toBe(true);
        }
      },
    });
  });
});
