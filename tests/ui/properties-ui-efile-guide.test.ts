import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { describeTxfCoverage, type TxfCategoryId } from "../../src/export/filing-plan/filing-plan-txf.js";
import { buildFilingTransferSheet, formatUsd } from "../../src/export/transfer-sheet.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema, US_STATE_CODES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { EFileGuide } from "../../src/ui/review/EFileGuide.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";
import { activeStateCodes, formSteps, guideStates, txfManualSteps } from "../../src/ui/shared/return-guide.js";
import { makeRandomReturn, runProperty, type SeededRng } from "../helpers/property-harness.js";

const FORM_KEYS = [
  "form-1099-r",
  "form-1099-nec",
  "form-1099-misc",
  "schedule-a",
  "schedule-1-a",
  "form-2441",
  "form-6251",
  "form-8801",
] as const;

function guideReturn(rng: SeededRng): TaxReturnInputDraft {
  const base = makeRandomReturn(rng);
  const state = rng.pick(US_STATE_CODES as readonly StateCode[]);
  const multi = rng.bool(0.35);
  const other = rng.pick(US_STATE_CODES.filter((code) => code !== state) as StateCode[]);
  return {
    ...base,
    taxYear: 2025,
    roundingMode: "cents",
    state: rng.bool(0.1) ? "none" : state,
    ...(multi
      ? {
          partYearStates: [
            { state: state as (typeof US_STATE_CODES)[number], residency: "part_year", apportionmentRatio: 0.5 },
            { state: other as (typeof US_STATE_CODES)[number], residency: "part_year", apportionmentRatio: 0.5 },
          ],
        }
      : {}),
    form1099Rs: rng.bool(0.4)
      ? [{ id: "r1", payer: "IRA Co", box1GrossDistributionCents: rng.cents(1, 20_000), box7DistributionCode: "7", iraSepSimple: true }]
      : [],
    form8606: rng.bool(0.3)
      ? { nondeductibleBasisCents: rng.cents(0, 7_000), yearEndTraditionalIraValueCents: rng.cents(0, 90_000) }
      : undefined,
    form1099Necs: rng.bool(0.4) ? [{ id: "n1", payer: "Client", box1NonemployeeCompensationCents: rng.cents(1, 40_000) }] : [],
    form1099Miscs: rng.bool(0.4) ? [{ id: "m1", payer: "Payer", box3OtherIncomeCents: rng.cents(1, 4_000) }] : [],
    itemizedDeductionsCents: 0,
    scheduleA: rng.bool(0.4)
      ? {
          stateAndLocalTaxesCents: rng.cents(0, 40_000),
          mortgageInterestCents: rng.cents(0, 40_000),
          charitableCashCents: rng.cents(0, 9_000),
        }
      : undefined,
    obbbDeductions: rng.bool(0.4) ? { qualifiedTipsCents: rng.cents(0, 9_000), qualifiedOvertimeCents: rng.cents(0, 9_000) } : undefined,
    dependentCareExpensesCents: rng.bool(0.4) ? rng.cents(1, 6_000) : 0,
    dependentCareQualifyingPersons: rng.int(0, 2),
    isoBargainElementCents: rng.bool(0.3) ? rng.cents(1, 400_000) : 0,
    priorYearAmtCreditCents: rng.bool(0.3) ? rng.cents(1, 30_000) : 0,
  };
}

function stepKeys(markup: string): string[] {
  return [...markup.matchAll(/data-step="([^"]+)"/g)].map((match) => match[1]!);
}

describe("dynamic state labels and e-file guide", () => {
  it("Property EG-1: activeStateCodes lists the resident state first and nothing for no state", () => {
    expect(
      activeStateCodes({
        state: "VA",
        partYearStates: [
          { state: "VA", residency: "part_year" },
          { state: "NC", residency: "part_year" },
        ],
      })[0],
    ).toBe("VA");
    expect(activeStateCodes({ state: "none" })).toEqual([]);
  });

  it("Property EG-2: EFileGuide renders each active form and state step with matching dollar amounts and leaks no inactive states", () => {
    const renderGuide = (input: TaxReturnInputDraft) => {
      const result = calculateReturn(input);
      const markup = renderToStaticMarkup(createElement(EFileGuide, { input, result }));
      const balance = result.federal.refundOrOwedCents;
      expect(markup).toContain(balance < 0 ? "Federal amount owed" : balance > 0 ? "Federal refund" : "Federal balance");
      expect(markup).toContain("Federal total tax");
      expect(markup).not.toContain("does not send your data anywhere");
      const sheet = renderToStaticMarkup(createElement(TransferSheetTable, { lines: buildFilingTransferSheet(result), input, result }));
      return { result, markup, sheet, keys: stepKeys(markup) };
    };
    const w2 = (state: string, box17StateWithheldCents = 0) => ({
      id: "w1",
      owner: "primary" as const,
      employer: "Acme",
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 2_000_000,
      state,
      box17StateWithheldCents,
    });

    const fedOnly = renderGuide({ taxYear: 2025, roundingMode: "cents", state: "none", w2s: [w2("")] });
    expect(fedOnly.keys).toEqual([]);
    expect(fedOnly.markup).toContain(formatUsd(fedOnly.result.federal.wagesCents));
    expect(fedOnly.sheet).toContain("federal amount");
    expect(fedOnly.sheet).not.toContain("federal and ");

    const full = renderGuide({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NC",
      w2s: [w2("NC", 420_000)],
      form1099Rs: [{ id: "r1", payer: "IRA Co", box1GrossDistributionCents: 1_500_000, box7DistributionCode: "7", iraSepSimple: true }],
      form8606: { nondeductibleBasisCents: 300_000, yearEndTraditionalIraValueCents: 4_500_000 },
      form1099Necs: [{ id: "n1", payer: "Client", box1NonemployeeCompensationCents: 2_000_000 }],
      form1099Miscs: [{ id: "m1", payer: "Payer", box3OtherIncomeCents: 250_000 }],
      scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 2_500_000, charitableCashCents: 500_000 },
      obbbDeductions: { qualifiedTipsCents: 400_000, qualifiedOvertimeCents: 300_000 },
      dependentCareExpensesCents: 600_000,
      dependentCareQualifyingPersons: 2,
      isoBargainElementCents: 25_000_000,
    });
    expect(full.keys).toEqual([
      "form-1099-r",
      "form-1099-nec",
      "form-1099-misc",
      "schedule-a",
      "schedule-1-a",
      "form-2441",
      "form-6251",
      "state-NC",
    ]);
    expect(full.markup).toContain(formatUsd(full.result.federal.taxableIraAndPensionCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.form8606!.totalBasisCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.scheduleCNetProfitCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.seTaxCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.otherIncomeCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.deductionCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.obbbDeductions!.totalDeductionCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.form2441!.creditCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.form6251!.isoBargainElementCents));
    expect(full.markup).toContain(formatUsd(full.result.federal.amtCents));
    expect(full.markup).toContain(formatUsd(full.result.state.withholdingCents));
    expect(full.sheet).toContain("federal and NC amount");

    const amtCredit = renderGuide({ taxYear: 2025, roundingMode: "cents", state: "TX", w2s: [w2("TX")], priorYearAmtCreditCents: 500_000 });
    expect(amtCredit.keys).toEqual(["form-8801"]);
    expect(amtCredit.markup).toContain(formatUsd(amtCredit.result.federal.priorYearAmtCreditUsedCents));
    expect(amtCredit.markup).toContain(formatUsd(amtCredit.result.federal.amtCreditCarryforwardOutCents));

    const multi = renderGuide({
      taxYear: 2025,
      roundingMode: "cents",
      state: "NC",
      partYearStates: [
        { state: "NC", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "VA", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [w2("NC", 200_000)],
    });
    expect(multi.keys).toEqual(["state-NC", "state-VA"]);
    expect(multi.markup).toContain("other-state credit");
    expect(multi.sheet).toContain("federal and NC, VA amount");

    runProperty({
      name: "efile guide invariants",
      runs: 60,
      baseSeed: 0xef11_0002,
      generate: guideReturn,
      check: (input) => {
        const { result, markup, sheet, keys } = renderGuide(input);
        const inputStates = new Set<string>([
          ...(input.state && input.state !== "none" ? [input.state] : []),
          ...(input.partYearStates ?? []).map((entry) => entry.state),
        ]);
        const renderedStates = keys.filter((key) => key.startsWith("state-")).map((key) => key.slice("state-".length));
        for (const code of renderedStates) expect(inputStates.has(code), code).toBe(true);
        for (const code of US_STATE_CODES) {
          if (!inputStates.has(code)) expect(markup).not.toContain(`data-step="state-${code}"`);
        }
        if (renderedStates.length > 1) expect(markup).toContain("other-state credit");
        expect(markup).toContain(formatUsd(result.federal.wagesCents));
        expect(markup).toContain(formatUsd(result.federal.agiCents));
        expect(markup).not.toContain("undefined");
        expect(markup).not.toContain("NaN");
        expect(sheet).not.toContain("undefined");
        expect(sheet).not.toContain("NaN");
        if (inputStates.size === 0) expect(sheet).toContain("federal amount");
      },
    });
  });

  it("covers every form section at least once across a fixed combination matrix", () => {
    const seen = new Set<string>();
    let multiState = 0;
    runProperty({
      name: "efile coverage",
      runs: 150,
      baseSeed: 0xef11_0003,
      generate: guideReturn,
      check: (input) => {
        const result = calculateReturn(input);
        for (const step of formSteps(input, result)) seen.add(step.key);
        if (guideStates(input, result).length > 1) multiState += 1;
      },
    });
    expect([...seen].sort()).toEqual([...FORM_KEYS].sort());
    expect(multiState).toBeGreaterThan(10);
  });

  it("Property EG-3: describeTxfCoverage and EFileGuide desktop TXF tab match exportTxf output and split partial manual forms", () => {
    const CODE_TO_CATEGORY: Readonly<Record<number, TxfCategoryId>> = {
      460: "w2",
      461: "w2",
      462: "w2",
      463: "w2",
      464: "w2",
      480: "w2",
      506: "w2",
      507: "w2",
      508: "w2",
      509: "w2",
      510: "w2",
      511: "w2",
      265: "form_1099_int",
      287: "form_1099_int",
      288: "form_1099_int",
      289: "form_1099_int",
      616: "form_1099_int",
      286: "form_1099_div",
      487: "form_1099_div",
      488: "form_1099_div",
      615: "form_1099_div",
      649: "form_1099_div",
      683: "form_1099_div",
      321: "form_8949",
      323: "form_8949",
      711: "form_8949",
      712: "form_8949",
      713: "form_8949",
      714: "form_8949",
      475: "form_1099_r",
      476: "form_1099_r",
      477: "form_1099_r",
      478: "form_1099_r",
      529: "form_1099_r",
      530: "form_1099_r",
      532: "form_1099_r",
      533: "form_1099_r",
      623: "form_1099_r",
      624: "form_1099_r",
      625: "form_1099_r",
      626: "form_1099_r",
      561: "form_1099_nec",
      293: "schedule_c",
      295: "schedule_c",
      296: "schedule_c",
      302: "schedule_c",
      303: "schedule_c",
      273: "schedule_a",
      275: "schedule_a",
      276: "schedule_a",
      280: "schedule_a",
      283: "schedule_a",
      485: "schedule_a",
      535: "schedule_a",
      325: "schedule_e",
      326: "schedule_e",
      327: "schedule_e",
      328: "schedule_e",
      329: "schedule_e",
      330: "schedule_e",
      331: "schedule_e",
      332: "schedule_e",
      333: "schedule_e",
      334: "schedule_e",
      335: "schedule_e",
      336: "schedule_e",
      337: "schedule_e",
      338: "schedule_e",
      339: "schedule_e",
      341: "schedule_e",
      502: "schedule_e",
      448: "k1",
      453: "k1",
      454: "k1",
      260: "form_1099_g",
      479: "form_1099_g",
      606: "form_1099_g",
      555: "form_1099_misc",
      556: "form_1099_misc",
      557: "form_1099_misc",
      559: "form_1099_misc",
      560: "form_1099_misc",
      563: "form_1099_misc",
      674: "form_1099_misc",
      266: "ssa_1099",
      483: "ssa_1099",
      611: "ssa_1099",
      612: "ssa_1099",
      636: "form_1098_e",
    };

    function categoriesFromTxf(txf: string): Set<TxfCategoryId> {
      const found = new Set<TxfCategoryId>();
      const records = txf.split("\r\n^\r\n");
      for (const rec of records) {
        const codeMatch = /(?:^|\r\n)N(\d+)(?:\r\n|$)/.exec(rec);
        if (!codeMatch) continue;
        const code = Number(codeMatch[1]);
        if (code === 558) {
          found.add(rec.includes("1099-MISC") ? "form_1099_misc" : "form_1099_nec");
          continue;
        }
        const category = CODE_TO_CATEGORY[code];
        if (!category) throw new Error(`Unmapped TXF code N${code}`);
        found.add(category);
      }
      return found;
    }

    function txfReturn(rng: SeededRng): TaxReturnInputDraft {
      const base = guideReturn(rng);
      const useLumpSumA = !base.scheduleA && rng.bool(0.35);
      return {
        ...base,
        itemizedDeductionsCents: useLumpSumA ? rng.cents(30_000, 60_000) : 0,
        form1099Gs: rng.bool(0.4) ? [{ id: "g1", payerName: "State UI", box1UnemploymentCents: rng.cents(100, 8_000) }] : [],
        ssa1099s: rng.bool(0.4) ? [{ recipient: "primary", box5NetBenefitsCents: rng.cents(500, 30_000) }] : [],
        form1098Es: rng.bool(0.4) ? [{ id: "e1", lenderName: "Lender", box1StudentLoanInterestCents: rng.cents(100, 2_500) }] : [],
        scheduleEProperties: rng.bool(0.4) ? [{ address: "123 Oak St", rentsReceivedCents: rng.cents(500, 25_000) }] : [],
        k1s: rng.bool(0.4) ? [{ entityName: "Fund LP", nonpassiveIncomeCents: rng.cents(500, 15_000) }] : [],
        passiveActivities: rng.bool(0.35) ? [{ name: "Passive LP", currentIncomeOrLossCents: rng.cents(100, 5_000) }] : [],
      };
    }

    const seenCategories = new Set<TxfCategoryId>();
    runProperty({
      name: "txf manifest and desktop guide parity",
      runs: 80,
      baseSeed: 0xef11_0004,
      generate: txfReturn,
      check: (draft) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed);
        const emitted = categoriesFromTxf(txf);
        const coverage = describeTxfCoverage(draft, result);
        for (const cat of coverage.categories) seenCategories.add(cat);

        expect([...coverage.categories].sort()).toEqual([...emitted].sort());
        expect(coverage.hasRecords).toBe(emitted.size > 0);

        const markup = renderToStaticMarkup(createElement(EFileGuide, { input: draft, result }));
        const introMatch = /data-testid="txf-coverage-intro">([^<]+)</.exec(markup);
        const reviewMatch = /data-testid="txf-review-step">([\s\S]*?)<\/li>/.exec(markup);
        const manualMatch = /data-testid="txf-manual-step">([\s\S]*?)<\/li>/.exec(markup);
        expect(introMatch).not.toBeNull();
        expect(reviewMatch).not.toBeNull();

        for (const label of coverage.formLabels) {
          expect(introMatch![1]).toContain(label);
          expect(reviewMatch![1]).toContain(label);
        }

        const manualSteps = txfManualSteps(draft, result, coverage);
        const manualKeys = new Set(manualSteps.map((s) => s.key));
        if (emitted.has("form_1099_r") && !result.federal.form8606) {
          expect(manualKeys.has("form-1099-r")).toBe(false);
        }
        if (emitted.has("form_1099_r") && result.federal.form8606) {
          expect(manualKeys.has("form-1099-r")).toBe(false);
          expect(manualKeys.has("form-8606")).toBe(true);
        }
        if (emitted.has("form_1099_nec")) expect(manualKeys.has("form-1099-nec")).toBe(false);
        if (emitted.has("form_1099_misc")) expect(manualKeys.has("form-1099-misc")).toBe(false);
        if (emitted.has("schedule_a")) expect(manualKeys.has("schedule-a")).toBe(false);
        if (result.federal.deductionUsed === "itemized" && !draft.scheduleA) {
          expect(manualKeys.has("schedule-a")).toBe(true);
        }
        if ((emitted.has("schedule_e") || emitted.has("k1")) && (draft.passiveActivities?.length ?? 0) === 0) {
          expect(manualKeys.has("schedule-e")).toBe(false);
        }
        if ((emitted.has("schedule_e") || emitted.has("k1")) && (draft.passiveActivities?.length ?? 0) > 0) {
          expect(manualKeys.has("schedule-e")).toBe(false);
          expect(manualKeys.has("form-8582")).toBe(true);
        }

        if (manualSteps.length === 0) {
          expect(manualMatch).toBeNull();
        } else {
          expect(manualMatch).not.toBeNull();
          const manualText = manualMatch![1]!.replaceAll("&amp;", "&");
          for (const step of manualSteps) expect(manualText).toContain(step.title);
        }
      },
    });

    for (const expected of ["schedule_e", "k1", "form_1099_g", "form_1099_misc", "ssa_1099", "form_1098_e"] as const) {
      expect(seenCategories.has(expected), expected).toBe(true);
    }
  });

  it("Property EG-4: txfManualSteps and EFileGuide surface targeted 1099-R exclusion and Form 8582 steps when modifiers apply", () => {
    function oracleUsd(cents: number): string {
      const abs = Math.abs(cents);
      const dollars = Math.floor(abs / 100);
      const rem = String(abs % 100).padStart(2, "0");
      return `${cents < 0 ? "-" : ""}$${dollars.toLocaleString("en-US")}.${rem}`;
    }

    runProperty({
      name: "txf manual steps for 1099-R modifiers and Form 8582 passive loss disallowance",
      runs: 40,
      baseSeed: 0xef11_0005,
      generate: (rng) => {
        const use8606 = rng.bool(0.3);
        const useQcd = !use8606 && rng.bool(0.5);
        const usePso = rng.bool(0.5);
        const useDisaster = !use8606 && rng.bool(0.5);
        const usePal = rng.bool(0.55);
        const qcdCents = useQcd ? rng.int(2_000, 10_000) * 100 : 0;
        const psoCents = usePso ? rng.int(1_000, 3_000) * 100 : 0;
        const disasterGrossCents = 1_500_000;
        const disasterDeferredCents = useDisaster ? 1_000_000 : 0;
        const palDisallowedCents = usePal ? rng.int(5_000, 25_000) * 100 : 0;
        const rentCents = 1_200_000;
        const form1099Rs: NonNullable<TaxReturnInputDraft["form1099Rs"]> = [
          {
            id: "r-ira",
            owner: "primary",
            payer: "IRA Custodian",
            box1GrossDistributionCents: 3_000_000,
            box2aTaxableAmountCents: 3_000_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: true,
          },
          {
            id: "r-pen",
            owner: "primary",
            payer: "Municipal Pension",
            box1GrossDistributionCents: 2_000_000,
            box2aTaxableAmountCents: 2_000_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
            ...(usePso ? { retiredPublicSafetyOfficer: true, publicSafetyHealthInsurancePremiumsCents: psoCents } : {}),
          },
        ];
        if (useDisaster) {
          form1099Rs.push({
            id: "r-dis",
            owner: "primary",
            payer: "Plan Disaster",
            box1GrossDistributionCents: disasterGrossCents,
            box2aTaxableAmountCents: disasterGrossCents,
            box4FedWithheldCents: 0,
            box7DistributionCode: "1",
            iraSepSimple: false,
            qualifiedDisasterRecoveryDistribution: true,
          });
        }
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          primaryAge: useQcd ? 74 : 55,
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w2-hi",
              owner: "primary",
              employer: "Acme",
              box1WagesCents: 22_000_000,
              box2FedWithheldCents: 3_000_000,
              box3SsWagesCents: 17_610_000,
            },
          ],
          form1099Rs,
          ...(useQcd ? { qcd: { primary: { distributionCents: qcdCents, age70HalfOrOlder: true } } } : {}),
          ...(use8606
            ? {
                form8606: {
                  priorBasisCents: 400_000,
                  nondeductibleBasisCents: 0,
                  rothConversionCents: 0,
                  yearEndTraditionalIraValueCents: 500_000,
                },
              }
            : {}),
          scheduleEProperties: [
            { address: "100 Rental Ln", rentsReceivedCents: rentCents, repairsCents: usePal ? rentCents + palDisallowedCents : 300_000 },
          ],
        };
        return { draft, use8606, qcdCents, psoCents, disasterDeferredCents, palDisallowedCents };
      },
      check: ({ draft, use8606, qcdCents, psoCents, disasterDeferredCents, palDisallowedCents }) => {
        const result = calculateReturn(draft);
        const coverage = describeTxfCoverage(draft, result);
        const manualSteps = txfManualSteps(draft, result, coverage);
        const byKey = new Map(manualSteps.map((s) => [s.key, s]));

        expect(byKey.has("form-8606")).toBe(use8606);
        const hasNon8606 = qcdCents > 0 || psoCents > 0 || disasterDeferredCents > 0;
        expect(byKey.has("form-1099-r")).toBe(hasNon8606);
        if (qcdCents > 0) expect(byKey.get("form-1099-r")?.body).toContain(oracleUsd(qcdCents));
        if (psoCents > 0) expect(byKey.get("form-1099-r")?.body).toContain(oracleUsd(psoCents));
        if (disasterDeferredCents > 0) expect(byKey.get("form-1099-r")?.body).toContain(oracleUsd(disasterDeferredCents));

        expect(byKey.has("form-8582")).toBe(palDisallowedCents > 0);
        if (palDisallowedCents > 0) {
          expect(byKey.get("form-8582")?.body).toContain(oracleUsd(palDisallowedCents));
        }

        const markup = renderToStaticMarkup(createElement(EFileGuide, { input: draft, result }));
        const manualMatch = /data-testid="txf-manual-step">([\s\S]*?)<\/li>/.exec(markup);
        if (manualSteps.length === 0) {
          expect(manualMatch).toBeNull();
        } else {
          expect(manualMatch).not.toBeNull();
          const text = manualMatch![1]!.replaceAll("&amp;", "&");
          for (const step of manualSteps) {
            expect(text).toContain(step.title);
            expect(text).toContain(step.body);
          }
          if (qcdCents > 0) expect(text).toContain(oracleUsd(qcdCents));
          if (psoCents > 0) expect(text).toContain(oracleUsd(psoCents));
          if (disasterDeferredCents > 0) expect(text).toContain(oracleUsd(disasterDeferredCents));
          if (palDisallowedCents > 0) expect(text).toContain(oracleUsd(palDisallowedCents));
        }
      },
    });
  });

  it("surfaces Form 8582 step and disallowed amount in EFileGuide for structured K-1-only passive loss", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-k1-pal",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 20_000_000,
          box2FedWithheldCents: 3_000_000,
          box3SsWagesCents: 17_610_000,
        },
      ],
      scheduleK1s: [
        {
          id: "k1-pal-1",
          entityName: "Passive LP",
          form: "1065",
          owner: "primary",
          limitedPartner: true,
          materialParticipation: false,
          ordinaryBusinessCents: -800_000,
        },
      ],
    };
    const result = calculateReturn(draft);
    expect(result.federal.passiveLossDisallowedCents).toBe(800_000);
    const coverage = describeTxfCoverage(draft, result);
    expect(coverage.categories).toContain("k1");
    expect(coverage.coveredFormStepKeys).not.toContain("schedule-e");
    const manualSteps = txfManualSteps(draft, result, coverage);
    const form8582Steps = manualSteps.filter((s) => s.key === "form-8582");
    expect(form8582Steps).toHaveLength(1);
    expect(form8582Steps[0]?.body).toContain("$8,000.00");
    const markup = renderToStaticMarkup(createElement(EFileGuide, { input: draft, result }));
    const manualMatch = /data-testid="txf-manual-step">([\s\S]*?)<\/li>/.exec(markup);
    expect(manualMatch).not.toBeNull();
    const text = manualMatch![1]!.replaceAll("&amp;", "&");
    expect(text).toContain("Passive activities (Form 8582)");
    expect(text).toContain("$8,000.00");
  });
});
