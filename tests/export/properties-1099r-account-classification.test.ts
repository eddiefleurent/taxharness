import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS, mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { FORM_8915F_FIELDS, mapForm8915FFields } from "../../src/export/federal/f8915f-fields.js";
import { ExportReconciliationError, reconcileOfficialPdfFields, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { mapNyIt112rFields, NY_IT112R_FIELDS } from "../../src/export/states/ny-it112r-field-map.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type AccountType = "roth_ira" | "simple_ira" | "traditional_ira" | "non_ira_plan";

interface ClassificationScenario {
  code: string;
  iraSepSimple: boolean;
  isRothConversion: boolean;
  accountType: AccountType;
  isIra: boolean;
  isRoth: boolean;
  isSimple: boolean;
}

const SCENARIOS: readonly ClassificationScenario[] = [
  { code: "J", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "Q", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "T", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "1J", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "4J", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "8J", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "PJ", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "1 - J", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "4 - J", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "1-J", iraSepSimple: false, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  {
    code: "J - Early Roth",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "roth_ira",
    isIra: true,
    isRoth: true,
    isSimple: false,
  },
  {
    code: "1J (Early Roth)",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "roth_ira",
    isIra: true,
    isRoth: true,
    isSimple: false,
  },
  {
    code: "Q: Qualified Roth",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "roth_ira",
    isIra: true,
    isRoth: true,
    isSimple: false,
  },
  { code: "J", iraSepSimple: true, isRothConversion: false, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "1J", iraSepSimple: false, isRothConversion: true, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "Q", iraSepSimple: true, isRothConversion: true, accountType: "roth_ira", isIra: true, isRoth: true, isSimple: false },
  { code: "S", iraSepSimple: false, isRothConversion: false, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "1S", iraSepSimple: false, isRothConversion: false, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "2S", iraSepSimple: false, isRothConversion: false, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "1/S", iraSepSimple: false, isRothConversion: false, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "1 - S", iraSepSimple: false, isRothConversion: false, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "2 - S", iraSepSimple: false, isRothConversion: false, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "1-S", iraSepSimple: false, isRothConversion: false, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  {
    code: "1S (SIMPLE IRA)",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "simple_ira",
    isIra: true,
    isRoth: false,
    isSimple: true,
  },
  {
    code: "2S - SIMPLE exception",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "simple_ira",
    isIra: true,
    isRoth: false,
    isSimple: true,
  },
  { code: "S", iraSepSimple: true, isRothConversion: false, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "1S", iraSepSimple: false, isRothConversion: true, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "2S", iraSepSimple: true, isRothConversion: true, accountType: "simple_ira", isIra: true, isRoth: false, isSimple: true },
  { code: "B", iraSepSimple: false, isRothConversion: false, accountType: "non_ira_plan", isIra: false, isRoth: false, isSimple: false },
  { code: "1B", iraSepSimple: false, isRothConversion: false, accountType: "non_ira_plan", isIra: false, isRoth: false, isSimple: false },
  { code: "4B", iraSepSimple: false, isRothConversion: false, accountType: "non_ira_plan", isIra: false, isRoth: false, isSimple: false },
  {
    code: "1 - B",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "non_ira_plan",
    isIra: false,
    isRoth: false,
    isSimple: false,
  },
  {
    code: "4 - B",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "non_ira_plan",
    isIra: false,
    isRoth: false,
    isSimple: false,
  },
  {
    code: "B - Designated Roth",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "non_ira_plan",
    isIra: false,
    isRoth: false,
    isSimple: false,
  },
  {
    code: "1B (Designated Roth 401k)",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "non_ira_plan",
    isIra: false,
    isRoth: false,
    isSimple: false,
  },
  { code: "B", iraSepSimple: true, isRothConversion: false, accountType: "traditional_ira", isIra: true, isRoth: false, isSimple: false },
  { code: "1B", iraSepSimple: false, isRothConversion: true, accountType: "traditional_ira", isIra: true, isRoth: false, isSimple: false },
  { code: "4B", iraSepSimple: true, isRothConversion: true, accountType: "traditional_ira", isIra: true, isRoth: false, isSimple: false },
  { code: "1", iraSepSimple: false, isRothConversion: false, accountType: "non_ira_plan", isIra: false, isRoth: false, isSimple: false },
  { code: "2", iraSepSimple: false, isRothConversion: false, accountType: "non_ira_plan", isIra: false, isRoth: false, isSimple: false },
  { code: "7", iraSepSimple: false, isRothConversion: false, accountType: "non_ira_plan", isIra: false, isRoth: false, isSimple: false },
  {
    code: "1 - 2",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "non_ira_plan",
    isIra: false,
    isRoth: false,
    isSimple: false,
  },
  {
    code: "7 - Normal distribution",
    iraSepSimple: false,
    isRothConversion: false,
    accountType: "non_ira_plan",
    isIra: false,
    isRoth: false,
    isSimple: false,
  },
  { code: "1", iraSepSimple: true, isRothConversion: false, accountType: "traditional_ira", isIra: true, isRoth: false, isSimple: false },
  { code: "2", iraSepSimple: true, isRothConversion: false, accountType: "traditional_ira", isIra: true, isRoth: false, isSimple: false },
  { code: "7", iraSepSimple: true, isRothConversion: false, accountType: "traditional_ira", isIra: true, isRoth: false, isSimple: false },
  {
    code: "1 - 2",
    iraSepSimple: true,
    isRothConversion: false,
    accountType: "traditional_ira",
    isIra: true,
    isRoth: false,
    isSimple: false,
  },
  {
    code: "7 - Normal distribution",
    iraSepSimple: true,
    isRothConversion: false,
    accountType: "traditional_ira",
    isIra: true,
    isRoth: false,
    isSimple: false,
  },
  { code: "1", iraSepSimple: false, isRothConversion: true, accountType: "traditional_ira", isIra: true, isRoth: false, isSimple: false },
  { code: "2", iraSepSimple: true, isRothConversion: true, accountType: "traditional_ira", isIra: true, isRoth: false, isSimple: false },
];

function fieldCents(text: Record<string, string>, field: string): number {
  const raw = text[field];
  if (!raw) return 0;
  return Math.round(Number(raw.replaceAll(",", "")) * 100);
}

function txfCodeTotals(txf: string): Map<number, number> {
  const totals = new Map<number, number>();
  for (const chunk of txf.split("\r\n^\r\n").slice(1)) {
    const trimmed = chunk.replace(/\r\n\^$/, "").trim();
    if (!trimmed) continue;
    let code = 0;
    let amount = 0;
    for (const line of trimmed.split("\r\n")) {
      if (line.startsWith("N")) code = Number(line.slice(1));
      else if (line.startsWith("$")) amount = Math.round(Number(line.slice(1)) * 100);
    }
    if (code > 0) totals.set(code, (totals.get(code) ?? 0) + amount);
  }
  return totals;
}

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 900_000 }],
    ...overrides,
  };
}

describe("1099-R unified account classification across federal 1040, 8915-F, NY IT-112-R, TXF, and engine", () => {
  it("routes single-code, multi-code, and labeled Box 7 forms per explicit ground-truth scenarios across all exports", () => {
    runProperty({
      name: "1099-R bucket routing across 1040 (2025/2026), 8915-F, NY IT-112-R, and TXF",
      runs: 80,
      baseSeed: 0x1099_7001,
      generate: (rng) => ({
        scenario: rng.pick(SCENARIOS),
        taxYear: rng.pick([2025, 2026] as const),
        grossDollars: rng.int(3_000, 18_000),
        taxableRatio: rng.pick([1, 0.5] as const),
        fedWithheldDollars: rng.int(100, 1_000),
        stateWithheldDollars: rng.int(50, 500),
      }),
      check: ({ scenario, taxYear, grossDollars, taxableRatio, fedWithheldDollars, stateWithheldDollars }) => {
        const grossCents = grossDollars * 100;
        const taxableCents = Math.round(grossDollars * taxableRatio) * 100;
        const fedWithheldCents = fedWithheldDollars * 100;
        const stateWithheldCents = stateWithheldDollars * 100;
        const isIra = scenario.isIra;

        const input = TaxReturnInputSchema.parse(
          baseReturn({
            taxYear,
            state: "NY",
            form1099Rs: [
              {
                id: "r1",
                payer: "Custodian",
                box1GrossDistributionCents: grossCents,
                box2aTaxableAmountCents: taxableCents,
                box4FedWithheldCents: fedWithheldCents,
                stateWithheldCents,
                box7DistributionCode: scenario.code,
                iraSepSimple: scenario.iraSepSimple,
                isRothConversion: scenario.isRothConversion,
              },
            ],
          }),
        );
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const f1040Fields = taxYear === 2026 ? mapForm10402026Fields(input, result) : mapForm1040Fields(input, result);
        const F1040 = taxYear === 2026 ? FORM_1040_2026_FIELDS : FORM_1040_FIELDS;
        if (isIra) {
          expect(fieldCents(f1040Fields.text, F1040.line4bIraTaxable)).toBe(taxableCents);
          expect(fieldCents(f1040Fields.text, F1040.line4aIraDistributions)).toBe(grossCents > taxableCents ? grossCents : 0);
          expect(fieldCents(f1040Fields.text, F1040.line5aPensionsAnnuities)).toBe(0);
          expect(fieldCents(f1040Fields.text, F1040.line5bPensionsTaxable)).toBe(0);
        } else {
          expect(fieldCents(f1040Fields.text, F1040.line5bPensionsTaxable)).toBe(taxableCents);
          expect(fieldCents(f1040Fields.text, F1040.line5aPensionsAnnuities)).toBe(grossCents > taxableCents ? grossCents : 0);
          expect(fieldCents(f1040Fields.text, F1040.line4aIraDistributions)).toBe(0);
          expect(fieldCents(f1040Fields.text, F1040.line4bIraTaxable)).toBe(0);
        }
        reconcileOfficialPdfFields(input, result, { form1040: f1040Fields });

        const nyFields = mapNyIt112rFields(input, result.state, result);
        const expectedDollars = Math.round(taxableCents / 100);
        if (isIra) {
          expect(Number(nyFields.text[NY_IT112R_FIELDS.iraA] ?? "0")).toBe(expectedDollars);
          expect(nyFields.text[NY_IT112R_FIELDS.pensionsA]).toBeUndefined();
        } else {
          expect(Number(nyFields.text[NY_IT112R_FIELDS.pensionsA] ?? "0")).toBe(expectedDollars);
          expect(nyFields.text[NY_IT112R_FIELDS.iraA]).toBeUndefined();
        }

        const txf = exportTxf(input, result);
        reconcileTxfExport(input, result, txf);
        const totals = txfCodeTotals(txf);
        const [grossCode, taxableCode, fedCode, stateCode] = scenario.isSimple
          ? [623, 624, 625, 626]
          : scenario.isIra
            ? [477, 478, 532, 533]
            : [475, 476, 529, 530];
        expect(totals.get(grossCode)).toBe(grossCents);
        expect(totals.get(taxableCode)).toBe(taxableCents);
        expect(totals.get(fedCode)).toBe(-fedWithheldCents);
        expect(totals.get(stateCode)).toBe(-stateWithheldCents);
      },
    });
  });

  it("routes Form 8915-F Part I Lines 2-4, Part II/III, Roth warning, and disasterDeferredIraIncomeCents accurately", () => {
    const cases: ReadonlyArray<{ code: string; bucket: AccountType }> = [
      { code: "J", bucket: "roth_ira" },
      { code: "Q", bucket: "roth_ira" },
      { code: "T", bucket: "roth_ira" },
      { code: "1J", bucket: "roth_ira" },
      { code: "4J", bucket: "roth_ira" },
      { code: "8J", bucket: "roth_ira" },
      { code: "PJ", bucket: "roth_ira" },
      { code: "1S", bucket: "simple_ira" },
      { code: "2S", bucket: "simple_ira" },
      { code: "B", bucket: "non_ira_plan" },
      { code: "1B", bucket: "non_ira_plan" },
    ];
    const F = FORM_8915F_FIELDS;

    for (const { code, bucket } of cases) {
      const input = TaxReturnInputSchema.parse(
        baseReturn({
          form1099Rs: [
            {
              id: `r-${code}`,
              payer: "Disaster Plan",
              box1GrossDistributionCents: 900_000,
              box2aTaxableAmountCents: 900_000,
              box7DistributionCode: code,
              iraSepSimple: false,
              qualifiedDisasterRecoveryDistribution: true,
              disasterId: "DR-4827-NC",
            },
          ],
        }),
      );
      const result = calculateReturn(input);
      const mapped = mapForm8915FFields(input, result);
      expect(mapped.divergence).toBeUndefined();

      if (bucket === "roth_ira") {
        expect(fieldCents(mapped.text, F.line4ColA)).toBe(900_000);
        expect(fieldCents(mapped.text, F.line4ColB)).toBe(900_000);
        expect(fieldCents(mapped.text, F.line2ColA)).toBe(0);
        expect(fieldCents(mapped.text, F.line3ColA)).toBe(0);
        expect(mapped.checkboxes[F.line8No]).toBe(true);
        expect(mapped.checkboxes[F.line16Yes]).toBe(true);
        expect(mapped.checkboxes[F.line17Yes]).toBe(true);
        expect(mapped.manualSteps.some((step) => step.code === "FORM_8915F_ROTH_FORM_8606_PART3")).toBe(true);
        expect(result.federal.form5329?.primaryDisasterDeferredIraCents).toBe(600_000);
      } else if (bucket === "simple_ira") {
        expect(fieldCents(mapped.text, F.line3ColA)).toBe(900_000);
        expect(fieldCents(mapped.text, F.line3ColB)).toBe(900_000);
        expect(fieldCents(mapped.text, F.line2ColA)).toBe(0);
        expect(fieldCents(mapped.text, F.line4ColA)).toBe(0);
        expect(mapped.checkboxes[F.line8No]).toBe(true);
        expect(mapped.checkboxes[F.line16Yes]).toBe(true);
        expect(mapped.manualSteps.some((step) => step.code === "FORM_8915F_ROTH_FORM_8606_PART3")).toBe(false);
        expect(result.federal.form5329?.primaryDisasterDeferredIraCents).toBe(600_000);
      } else {
        expect(fieldCents(mapped.text, F.line2ColA)).toBe(900_000);
        expect(fieldCents(mapped.text, F.line2ColB)).toBe(900_000);
        expect(fieldCents(mapped.text, F.line3ColA)).toBe(0);
        expect(fieldCents(mapped.text, F.line4ColA)).toBe(0);
        expect(mapped.checkboxes[F.line8Yes]).toBe(true);
        expect(mapped.checkboxes[F.line16No]).toBe(true);
        expect(mapped.manualSteps.some((step) => step.code === "FORM_8915F_ROTH_FORM_8606_PART3")).toBe(false);
        expect(result.federal.form5329?.primaryDisasterDeferredIraCents).toBe(0);
      }
      reconcileOfficialPdfFields(input, result, { supportingForms: { f8915f: [mapped] } });
    }
  });

  it("accrues the 25% SIMPLE early-distribution penalty for multi-code 1S and excludes Roth IRA from QCD eligibility", () => {
    const simpleInput = TaxReturnInputSchema.parse(
      baseReturn({
        primaryAge: 45,
        form1099Rs: [
          {
            id: "r-1s",
            payer: "SIMPLE Custodian",
            box1GrossDistributionCents: 1_000_000,
            box2aTaxableAmountCents: 1_000_000,
            box7DistributionCode: "1S",
            iraSepSimple: false,
          },
        ],
      }),
    );
    const simpleResult = calculateReturn(simpleInput);
    expect(simpleResult.federal.earlyDistributionPenaltyCents).toBe(250_000);
    expect(simpleResult.federal.form5329?.primary.partOne.twentyFivePercentBaseCents).toBe(1_000_000);
    expect(simpleResult.federal.form5329?.primary.partOne.tenPercentBaseCents).toBe(0);

    const rothQcdInput = TaxReturnInputSchema.parse(
      baseReturn({
        primaryAge: 72,
        qcd: { primary: { distributionCents: 500_000, age70HalfOrOlder: true } },
        form1099Rs: [
          {
            id: "r-roth-qcd",
            payer: "Roth Custodian",
            box1GrossDistributionCents: 1_000_000,
            box2aTaxableAmountCents: 1_000_000,
            box7DistributionCode: "J",
            iraSepSimple: false,
          },
        ],
      }),
    );
    const rothQcdResult = calculateReturn(rothQcdInput);
    expect(rothQcdResult.federal.individualBreaks?.qcd?.excludedQcdCents ?? 0).toBe(0);
    expect(rothQcdResult.federal.taxableIraAndPensionCents).toBe(1_000_000);
  });

  it("fails all three runtime reconcilers when Roth, SIMPLE, or designated Roth distributions are mutated into the wrong bucket", () => {
    const mutationCases: ReadonlyArray<{ code: string; label: string; bucket: AccountType }> = [
      { code: "J", label: "roth", bucket: "roth_ira" },
      { code: "1J", label: "roth-multi", bucket: "roth_ira" },
      { code: "1S", label: "simple-multi", bucket: "simple_ira" },
      { code: "B", label: "designated-roth", bucket: "non_ira_plan" },
      { code: "1B", label: "designated-roth-multi", bucket: "non_ira_plan" },
    ];

    for (const { code, bucket } of mutationCases) {
      const input = TaxReturnInputSchema.parse(
        baseReturn({
          form1099Rs: [
            {
              id: `m-${code}`,
              payer: "Test Plan",
              box1GrossDistributionCents: 900_000,
              box2aTaxableAmountCents: 900_000,
              box4FedWithheldCents: 90_000,
              stateWithheldCents: 45_000,
              box7DistributionCode: code,
              iraSepSimple: false,
              qualifiedDisasterRecoveryDistribution: true,
              disasterId: "DR-4827-NC",
            },
          ],
        }),
      );
      const result = calculateReturn(input);

      const f1040 = mapForm1040Fields(input, result);
      const F1040 = FORM_1040_FIELDS;
      const swapped1040 = {
        ...f1040,
        text: {
          ...f1040.text,
          [F1040.line4aIraDistributions]: f1040.text[F1040.line5aPensionsAnnuities] ?? "",
          [F1040.line4bIraTaxable]: f1040.text[F1040.line5bPensionsTaxable] ?? "",
          [F1040.line5aPensionsAnnuities]: f1040.text[F1040.line4aIraDistributions] ?? "",
          [F1040.line5bPensionsTaxable]: f1040.text[F1040.line4bIraTaxable] ?? "",
        },
      };
      expect(() => reconcileOfficialPdfFields(input, result, { form1040: swapped1040 })).toThrow(ExportReconciliationError);

      const f8915f = mapForm8915FFields(input, result);
      const F8915 = FORM_8915F_FIELDS;
      const mutated8915f =
        bucket === "non_ira_plan"
          ? {
              ...f8915f,
              text: {
                ...f8915f.text,
                [F8915.line2ColA]: "",
                [F8915.line2ColB]: "",
                [F8915.line4ColA]: f8915f.text[F8915.line2ColA] ?? "",
                [F8915.line4ColB]: f8915f.text[F8915.line2ColB] ?? "",
              },
              checkboxes: {
                ...f8915f.checkboxes,
                [F8915.line8Yes]: false,
                [F8915.line8No]: true,
                [F8915.line16Yes]: true,
                [F8915.line16No]: false,
              },
            }
          : {
              ...f8915f,
              text: {
                ...f8915f.text,
                [F8915.line2ColA]: f8915f.text[bucket === "roth_ira" ? F8915.line4ColA : F8915.line3ColA] ?? "",
                [F8915.line2ColB]: f8915f.text[bucket === "roth_ira" ? F8915.line4ColB : F8915.line3ColB] ?? "",
                [bucket === "roth_ira" ? F8915.line4ColA : F8915.line3ColA]: "",
                [bucket === "roth_ira" ? F8915.line4ColB : F8915.line3ColB]: "",
              },
              checkboxes: {
                ...f8915f.checkboxes,
                [F8915.line8Yes]: true,
                [F8915.line8No]: false,
                [F8915.line16Yes]: false,
                [F8915.line16No]: true,
              },
            };
      expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f8915f: [mutated8915f] } })).toThrow(
        ExportReconciliationError,
      );

      const txf = exportTxf(input, result);
      const mutatedTxf =
        bucket === "simple_ira"
          ? txf.replace("N623", "N475").replace("N624", "N476").replace("N625", "N529").replace("N626", "N530")
          : bucket === "roth_ira"
            ? txf.replace("N477", "N475").replace("N478", "N476").replace("N532", "N529").replace("N533", "N530")
            : txf.replace("N475", "N477").replace("N476", "N478").replace("N529", "N532").replace("N530", "N533");
      expect(mutatedTxf).not.toBe(txf);
      expect(() => reconcileTxfExport(input, result, mutatedTxf)).toThrow(ExportReconciliationError);
    }
  });
});
