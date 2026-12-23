import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { FORM_8606_FIELDS, form8606Ratio, formatIrsDollarString } from "../../src/export/federal/irs-field-maps.js";
import {
  loadSupportingTemplates,
  planSupportingForms,
  type SupportingIrsFormKey,
  triggeredSupportingForms,
} from "../../src/export/federal/supporting-forms.js";
import {
  buildCarryforwardFromReturn,
  CarryforwardImportError,
  mergeCarryforwardIntoTaxInput,
  parsePriorYearCarryforward,
} from "../../src/parsers/carryforward.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, sumSafeCents } from "../../src/tax/engine.js";
import type { Form8606Result } from "../../src/tax/form-8606.js";
import {
  buildCarryforwardExport,
  carryforwardFromResult,
  importCarryforwardJson,
  parseCarryforwardPayload,
} from "../../src/workspace/carryforward.js";
import { ROUNDING_MODES, runAsyncProperty, runProperty, type SeededRng } from "../helpers/property-harness.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const TEMPLATE_KEYS = ["f1040", "f1040sb", "f1040sd", "f8949", "f8606"] as const;
const HAS_TEMPLATES = TEMPLATE_KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));

function ownerIra(rng: SeededRng, owner: "primary" | "spouse") {
  return {
    form: {
      nondeductibleBasisCents: rng.cents(500, 7_000),
      priorBasisCents: rng.cents(0, 5_000),
      yearEndTraditionalIraValueCents: rng.cents(1_000, 25_000),
    },
    rows: [
      {
        id: `${owner}-conv`,
        payer: "Custodian",
        owner,
        box1GrossDistributionCents: rng.cents(2_000, 12_000),
        iraSepSimple: true,
        isRothConversion: true,
      },
      {
        id: `${owner}-dist`,
        payer: "Custodian",
        owner,
        box1GrossDistributionCents: rng.cents(50, 4_000),
        iraSepSimple: true,
        box7DistributionCode: "7",
      },
    ] as const,
  };
}

function expectedForm8606Lines(form: Form8606Result, mode: "cents" | "wholeDollar"): Record<string, string> {
  const F = FORM_8606_FIELDS;
  const fmt = (cents: number) => formatIrsDollarString(cents, mode);
  const ratio = form8606Ratio(form.totalBasisCents, form.totalIraValueCents);
  const nontaxable = sumSafeCents([form.nontaxableConversionCents, form.nontaxableDistributionCents]);
  return {
    [F.line1Contributions]: fmt(form.nondeductibleBasisCents),
    [F.line2PriorBasis]: fmt(form.priorBasisCents),
    [F.line3TotalBasis]: fmt(form.totalBasisCents),
    [F.line5Basis]: fmt(form.totalBasisCents),
    [F.line6YearEndValue]: fmt(form.yearEndTraditionalIraValueCents),
    [F.line7Distributions]: fmt(form.traditionalIraDistributionsCents),
    [F.line8Conversions]: fmt(form.rothConversionCents),
    [F.line9Total]: fmt(form.totalIraValueCents),
    [F.line10Whole]: ratio.whole,
    [F.line10Decimal]: ratio.decimal,
    [F.line11NontaxableConversion]: fmt(form.nontaxableConversionCents),
    [F.line12NontaxableDistribution]: fmt(form.nontaxableDistributionCents),
    [F.line13Nontaxable]: fmt(nontaxable),
    [F.line14RemainingBasis]: fmt(form.remainingBasisCarryforwardCents),
    [F.line15aTaxableDistribution]: fmt(form.taxableTraditionalIraDistributionsCents),
    [F.line15cTaxableDistribution]: fmt(form.taxableTraditionalIraDistributionsCents),
    [F.line16Conversion]: fmt(form.rothConversionCents),
    [F.line17ConversionBasis]: fmt(form.nontaxableConversionCents),
    [F.line18TaxableConversion]: fmt(form.taxableConversionCents),
  };
}

describe("Spouse Form 8606 PDF export and carryforward JSON", () => {
  it("triggers primary-only, spouse-only, and MFJ both-spouses supporting forms accurately", () => {
    runProperty({
      name: "Form 8606 trigger matrix",
      runs: 60,
      baseSeed: 0x8606_e100,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        primary: ownerIra(rng, "primary"),
        spouse: ownerIra(rng, "spouse"),
        nonJointStatus: rng.pick(["single", "mfs", "hoh"] as const),
      }),
      check: ({ roundingMode, primary, spouse, nonJointStatus }) => {
        const base = { taxYear: 2025 as const, state: "none" as const, roundingMode };

        const primaryOnlyInput: TaxReturnInputDraft = {
          ...base,
          filingStatus: "mfj",
          form8606: primary.form,
          form1099Rs: [...primary.rows],
        };
        const primaryOnlyResult = calculateReturn(primaryOnlyInput);
        const primaryTriggered = triggeredSupportingForms(primaryOnlyInput, primaryOnlyResult);
        expect(primaryTriggered.includes("f8606")).toBe(true);
        expect(primaryTriggered.includes("f8606_spouse")).toBe(false);

        const spouseOnlyInput: TaxReturnInputDraft = {
          ...base,
          filingStatus: "mfj",
          spouseForm8606: spouse.form,
          form1099Rs: [...spouse.rows],
        };
        const spouseOnlyResult = calculateReturn(spouseOnlyInput);
        const spouseTriggered = triggeredSupportingForms(spouseOnlyInput, spouseOnlyResult);
        expect(spouseTriggered.includes("f8606")).toBe(false);
        expect(spouseTriggered.includes("f8606_spouse")).toBe(true);

        const bothInput: TaxReturnInputDraft = {
          ...base,
          filingStatus: "mfj",
          form8606: primary.form,
          spouseForm8606: spouse.form,
          form1099Rs: [...primary.rows, ...spouse.rows],
        };
        const bothResult = calculateReturn(bothInput);
        const bothTriggered = triggeredSupportingForms(bothInput, bothResult);
        expect(bothTriggered.includes("f8606")).toBe(true);
        expect(bothTriggered.includes("f8606_spouse")).toBe(true);

        const nonJointInput: TaxReturnInputDraft = {
          ...base,
          filingStatus: nonJointStatus,
          form8606: primary.form,
          spouseForm8606: spouse.form,
          form1099Rs: [...primary.rows, ...spouse.rows],
        };
        const nonJointResult = calculateReturn(nonJointInput);
        const nonJointTriggered = triggeredSupportingForms(nonJointInput, nonJointResult);
        expect(nonJointTriggered.includes("f8606")).toBe(true);
        expect(nonJointTriggered.includes("f8606_spouse")).toBe(false);

        const missingPlan = planSupportingForms(spouseOnlyInput, spouseOnlyResult, {});
        expect(missingPlan.manualSteps.some((step) => step.code === "FORM_8606_SPOUSE_LINE_4B")).toBe(true);
      },
    });
  });

  it.skipIf(!HAS_TEMPLATES)(
    "fills independent primary and spouse Form 8606 PDFs using the f8606 template",
    async () => {
      const templates = Object.fromEntries(
        TEMPLATE_KEYS.map((key) => [key, new Uint8Array(readFileSync(resolve(FORMS_DIR, `${key}.pdf`)))]),
      ) as OfficialIrsTemplates;

      await runAsyncProperty({
        name: "MFJ Form 8606 AcroForm read-back",
        runs: 4,
        baseSeed: 0x8606_a001,
        generate: (rng) => ({ roundingMode: rng.pick(ROUNDING_MODES), primary: ownerIra(rng, "primary"), spouse: ownerIra(rng, "spouse") }),
        check: async ({ roundingMode, primary, spouse }) => {
          const input: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            roundingMode,
            form8606: primary.form,
            spouseForm8606: spouse.form,
            form1099Rs: [...primary.rows, ...spouse.rows],
          };
          const result = calculateReturn(input);
          const requestedKeys: SupportingIrsFormKey[] = [];
          const supporting = await loadSupportingTemplates(input, result, async (key) => {
            requestedKeys.push(key);
            return templates[key];
          });
          expect(requestedKeys.filter((key) => key === "f8606")).toHaveLength(1);
          expect(requestedKeys.includes("f8606_spouse")).toBe(false);

          const filled = await fillOfficialIrsForms(input, result, { ...supporting, ...templates });
          expect(filled.attachedForms.includes("f8606")).toBe(true);
          expect(filled.attachedForms.includes("f8606_spouse")).toBe(true);
          expect(filled.forms.f8606 instanceof Uint8Array).toBe(true);
          expect(filled.forms.f8606_spouse instanceof Uint8Array).toBe(true);

          const mergedForm = (await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
          const primaryExpected = expectedForm8606Lines(result.federal.form8606!, roundingMode);
          const spouseExpected = expectedForm8606Lines(result.federal.spouseForm8606!, roundingMode);
          for (const [field, text] of Object.entries(primaryExpected)) {
            expect(mergedForm.getTextField(`f8606.${field}`).getText()).toBe(text);
          }
          for (const [field, text] of Object.entries(spouseExpected)) {
            expect(mergedForm.getTextField(`f8606_spouse.${field}`).getText()).toBe(text);
          }

          const spouseOnlyInput: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            roundingMode,
            spouseForm8606: spouse.form,
            form1099Rs: [...spouse.rows],
          };
          const spouseOnlyResult = calculateReturn(spouseOnlyInput);
          const spouseFilled = await fillOfficialIrsForms(spouseOnlyInput, spouseOnlyResult, templates);
          expect(spouseFilled.attachedForms).toEqual(["f8606_spouse"]);
          expect(spouseFilled.forms.f8606).toBeUndefined();
          expect(spouseFilled.forms.f8606_spouse instanceof Uint8Array).toBe(true);
        },
      });
    },
    60_000,
  );

  it("round-trips both primary and spouse Form 8606 basis through carryforward JSON", () => {
    runProperty({
      name: "carryforward JSON spouse Form 8606 round-trip",
      runs: 60,
      baseSeed: 0x8606_cf01,
      generate: (rng) => ({
        primary: ownerIra(rng, "primary"),
        spouse: ownerIra(rng, "spouse"),
        bad: rng.pick([-1, 1.5, "100", Number.MAX_SAFE_INTEGER + 1]),
      }),
      check: ({ primary, spouse, bad }) => {
        const priorInput: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          roundingMode: "cents",
          form8606: primary.form,
          spouseForm8606: spouse.form,
          form1099Rs: [...primary.rows, ...spouse.rows],
        };
        const priorResult = calculateReturn(priorInput);
        const primaryBasis = Math.max(0, priorResult.federal.form8606?.remainingBasisCarryforwardCents ?? 0);
        const spouseBasis = Math.max(0, priorResult.federal.spouseForm8606?.remainingBasisCarryforwardCents ?? 0);

        const exported = buildCarryforwardExport(priorResult);
        const parsed = parsePriorYearCarryforward(exported.json);
        const uiCarryforward = carryforwardFromResult(priorResult);
        expect(parsed.carryforward).toEqual(uiCarryforward);
        expect(parsed.carryforward).toEqual(buildCarryforwardFromReturn(priorResult));
        expect(parsed.carryforward.traditionalIraBasisCarryforwardCents ?? 0).toBe(primaryBasis);
        expect(parsed.carryforward.spouseForm8606BasisCarryforwardCents ?? 0).toBe(spouseBasis);
        expect("spouseForm8606BasisCarryforwardCents" in parsed.carryforward).toBe(spouseBasis > 0);
        expect(parseCarryforwardPayload(JSON.parse(exported.json))).toEqual({
          carryforward: parsed.carryforward,
          warnings: parsed.warnings,
        });

        const nextBase: TaxReturnInputDraft = { taxYear: 2026, filingStatus: "mfj", state: "none", roundingMode: "cents" };
        const imported = importCarryforwardJson(nextBase, exported.json);
        expect(imported.ok).toBe(true);
        if (!imported.ok) return;
        expect(imported.nextInput.form8606?.priorBasisCents ?? 0).toBe(primaryBasis);
        expect(imported.nextInput.spouseForm8606?.priorBasisCents ?? 0).toBe(spouseBasis);
        expect(TaxReturnInputSchema.safeParse(imported.nextInput).success).toBe(true);

        const serverMerged = mergeCarryforwardIntoTaxInput(nextBase, parsed.carryforward);
        expect(serverMerged.form8606?.priorBasisCents ?? 0).toBe(primaryBasis);
        expect(serverMerged.spouseForm8606?.priorBasisCents ?? 0).toBe(spouseBasis);

        expect(() => parsePriorYearCarryforward({ schemaVersion: 1, spouseForm8606BasisCarryforwardCents: bad })).toThrow(
          CarryforwardImportError,
        );
        expect(importCarryforwardJson(nextBase, JSON.stringify({ schemaVersion: 1, spouseForm8606BasisCarryforwardCents: bad })).ok).toBe(
          false,
        );
      },
    });
  });

  it("preserves explicit spouse basis, honors explicit zero, and skips spouse import on non-joint returns", () => {
    const withSpouseBasis = JSON.stringify({ schemaVersion: 1, priorTaxYear: 2025, spouseForm8606BasisCarryforwardCents: 450_000 });
    const withExplicitZero = JSON.stringify({ schemaVersion: 1, priorTaxYear: 2025, spouseForm8606BasisCarryforwardCents: 0 });

    expect(parsePriorYearCarryforward(withExplicitZero).carryforward.spouseForm8606BasisCarryforwardCents).toBe(0);
    expect(parseCarryforwardPayload(JSON.parse(withExplicitZero)).carryforward.spouseForm8606BasisCarryforwardCents).toBe(0);

    const singleBase: TaxReturnInputDraft = { taxYear: 2026, filingStatus: "single", state: "none", roundingMode: "cents" };
    const singleImported = importCarryforwardJson(singleBase, withSpouseBasis);
    expect(singleImported.ok).toBe(true);
    if (singleImported.ok) expect(singleImported.nextInput.spouseForm8606).toBeUndefined();
    const singleMerged = mergeCarryforwardIntoTaxInput(singleBase, parsePriorYearCarryforward(withSpouseBasis).carryforward);
    expect(singleMerged.spouseForm8606).toBeUndefined();

    const mfjWithExplicit: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "none",
      roundingMode: "cents",
      spouseForm8606: { priorBasisCents: 120_000 },
    };
    const preserveUi = importCarryforwardJson(mfjWithExplicit, withSpouseBasis);
    expect(preserveUi.ok).toBe(true);
    if (preserveUi.ok) expect(preserveUi.nextInput.spouseForm8606?.priorBasisCents).toBe(120_000);
    const preserveServer = mergeCarryforwardIntoTaxInput(mfjWithExplicit, parsePriorYearCarryforward(withSpouseBasis).carryforward);
    expect(preserveServer.spouseForm8606?.priorBasisCents).toBe(120_000);

    const clearUi = importCarryforwardJson(mfjWithExplicit, withExplicitZero);
    expect(clearUi.ok).toBe(true);
    if (clearUi.ok) expect(clearUi.nextInput.spouseForm8606?.priorBasisCents).toBe(0);
    const clearServer = mergeCarryforwardIntoTaxInput(mfjWithExplicit, parsePriorYearCarryforward(withExplicitZero).carryforward, {
      overwriteNonZero: true,
    });
    expect(clearServer.spouseForm8606?.priorBasisCents).toBe(0);
  });
});
