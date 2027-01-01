import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn, sumSafeCents } from "../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";
import { makeRandomReturn, makeW2, ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const base = { taxYear: 2025, filingStatus: "single", state: "none" } satisfies TaxReturnInputDraft;

function build(input: TaxReturnInputDraft) {
  return buildCalculationReceipts(input, calculateReturn(input));
}

function getReceipt(bundle: ReturnType<typeof build>, id: string) {
  const receipt = bundle.receipts.find((item) => item.id === id);
  if (!receipt) throw new Error(`Missing calculation receipt ${id}`);
  return receipt;
}

const SCHEDULE2_FICA_LINES = {
  2022: ["Schedule 2 line 13", "Schedule 2 line 17c"],
  2023: ["Schedule 2 line 13", "Schedule 2 line 17c"],
  2024: ["Schedule 2 line 13", "Schedule 2 line 17c"],
  2025: ["Schedule 2 line 13", "Schedule 2 line 17c"],
  2026: ["Schedule 2 line 17c", "Schedule 2 line 13"],
} as const;

describe("calculation receipts", () => {
  it("reconciles every line, omits identity fields, and repeats deterministically across returns", () => {
    const coverage = new Set<string>();
    runProperty({
      name: "line receipt reconciliation, privacy, and determinism",
      baseSeed: 0x3b24,
      runs: 550,
      generate: (rng): TaxReturnInputDraft => {
        const sample = makeRandomReturn(rng);
        const filingStatus = rng.pick(FILING_STATUSES);
        const state = rng.pick(CALCULATED_STATES);
        const wages = rng.pick([rng.cents(12_000, 70_000), rng.cents(240_000, 650_000)]);
        const primary = makeW2(rng, 1, "primary");
        const partYearStates: TaxReturnInputDraft["partYearStates"] = rng.bool()
          ? [
              rng.bool()
                ? { state, residency: "full_year" }
                : { state, residency: "part_year", apportionmentRatio: 0.6, residentMonths: 7, residentDays: 213 },
              { state: state === "NY" ? "CA" : "NY", residency: "nonresident", apportionmentRatio: rng.int(1, 90) / 100 },
              { state: "TX", residency: "part_year", apportionmentRatio: 0.1 },
            ]
          : undefined;
        return {
          ...sample,
          filingStatus,
          state,
          partYearStates,
          isoBargainElementCents: rng.bool(0.25) ? rng.cents(160_000, 650_000) : 0,
          itemizedDeductionsCents: 0,
          scheduleA: rng.bool() ? { mortgageInterestCents: rng.cents(40_000, 75_000) } : undefined,
          w2s: [
            {
              ...primary,
              state,
              box1WagesCents: wages,
              box2FedWithheldCents: rng.int(0, wages),
              box5MedicareWagesCents: wages,
              box16StateWagesCents: wages,
            },
            ...(sample.w2s ?? []),
          ],
        };
      },
      check: (input) => {
        const result = calculateReturn(input);
        const bundle = buildCalculationReceipts(input, result);
        const f = result.federal;
        const states = (result.stateReturns ?? [result.state]).filter(
          (row) => row.status === "calculated" || row.status === "no_income_tax",
        );
        const expected = {
          "f1040.1z": f.wagesCents,
          "f1040.7": f.scheduleD.allowableCapitalGainLossCents,
          "f1040.11": f.agiCents,
          "f1040.12": f.deductionCents,
          "f1040.15": f.taxableIncomeCents,
          "f1040.16": f.incomeTaxCents,
          "f1040.24": f.totalTaxCents,
          "f1040.34_or_37": f.refundOrOwedCents,
          ...Object.fromEntries(states.map((row) => [`state.${row.code}`, row.totalTaxCents])),
        };
        expect(bundle).toMatchObject({
          schemaVersion: "1.0",
          taxYear: input.taxYear,
          filingStatus: input.filingStatus,
          roundingMode: input.roundingMode,
        });
        expect(bundle.receipts).toHaveLength(Object.keys(expected).length);
        expect(Object.fromEntries(bundle.receipts.map(({ id, amountCents }) => [id, amountCents]))).toEqual(expected);
        for (const receipt of bundle.receipts) {
          expect(Number.isSafeInteger(receipt.amountCents)).toBe(true);
          expect(receipt.citation.length).toBeGreaterThan(0);
          expect(receipt.ruleId.length).toBeGreaterThan(0);
          expect(receipt.steps.at(-1)?.amountCents).toBe(receipt.amountCents);
          expect(receipt.inputs.every((item) => Number.isSafeInteger(item.amountCents))).toBe(true);
        }
        for (const id of ["f1040.7", "f1040.15", "f1040.16", "f1040.24", "f1040.34_or_37"]) {
          const receipt = getReceipt(bundle, id);
          expect(sumSafeCents(receipt.steps.slice(0, -1).map((step) => step.amountCents))).toBe(receipt.amountCents);
        }

        const serialized = JSON.stringify(bundle);
        expect(serialized).not.toMatch(/\b\d{3}-\d{2}-\d{4}\b|\b\d{2}-\d{7}\b/);
        for (const slip of input.w2s ?? []) {
          expect(serialized).not.toContain(slip.employer);
          expect(serialized).not.toContain(slip.id);
        }
        for (const slip of [...(input.form1099Ints ?? []), ...(input.form1099Divs ?? [])]) {
          expect(serialized).not.toContain(slip.payer);
          expect(serialized).not.toContain(slip.id);
        }
        expect(buildCalculationReceipts(input, result)).toEqual(bundle);

        coverage.add(bundle.filingStatus);
        coverage.add(String(bundle.taxYear));
        coverage.add(bundle.roundingMode);
        coverage.add(f.deductionUsed);
        coverage.add(f.scheduleD.combinedCapitalGainLossCents < 0 ? "capital loss" : "capital gain");
        if (getReceipt(bundle, "f1040.7").steps.some(({ label }) => label === "Capital loss limit")) coverage.add("capital loss limit");
        if (getReceipt(bundle, "f1040.15").steps.some(({ label }) => label === "Floor at zero")) coverage.add("taxable income floor");
        if (f.preferentialTaxCents > 0 && f.qualifiedDividendsCents > 0) coverage.add("QDCG");
        if (f.niitCents > 0) coverage.add("NIIT");
        if (f.amtCents > 0) coverage.add("AMT");
        if (states.length > 1) coverage.add("multistate");
        for (const row of states) coverage.add(row.code);
        for (const row of result.stateReturns ?? []) {
          if (row.status === "calculated") coverage.add(row.residency);
        }
      },
    });
    expect(coverage).toEqual(
      new Set([
        ...FILING_STATUSES,
        ...TAX_YEARS.map(String),
        ...ROUNDING_MODES,
        ...CALCULATED_STATES,
        "TX",
        "standard",
        "itemized",
        "capital gain",
        "capital loss",
        "capital loss limit",
        "taxable income floor",
        "AMT",
        "NIIT",
        "QDCG",
        "multistate",
        "full_year",
        "part_year",
        "nonresident",
      ]),
    );
  });

  it("uses anonymous W-2 positions, excludes spouse wages on a separate return, and reports taxable care benefits", () => {
    const w2 = { employer: "Synthetic Workplace Contact", box2FedWithheldCents: 0 };
    const input: TaxReturnInputDraft = {
      ...base,
      filingStatus: "mfs",
      roundingMode: "wholeDollar",
      w2s: [
        { ...w2, id: "987-65-4321", owner: "spouse", box1WagesCents: 2_000_000 },
        { ...w2, id: "person@example.invalid", owner: "primary", box1WagesCents: 8_000_025, box10DependentCareBenefitsCents: 100_000 },
        { ...w2, id: "synthetic-w2-with-street", employer: "967 Elm Terrace", owner: "primary", box1WagesCents: 1_000_025 },
      ],
      form1099Rs: [{ id: "fictitious 444-55-6666", payer: "Synthetic Retirement Contact", box1GrossDistributionCents: 100_000 }],
    };
    const bundle = build(input);
    const wages = getReceipt(bundle, "f1040.1z");
    expect(wages.inputs).toEqual([
      { factId: "w2.2.box1", label: "W-2 2 Box 1 wages", amountCents: 8_000_025 },
      { factId: "w2.3.box1", label: "W-2 3 Box 1 wages", amountCents: 1_000_025 },
      { factId: "f2441.taxable_benefits", label: "Taxable dependent care benefits", amountCents: 100_000 },
    ]);
    expect(wages.steps[0]?.amountCents).toBe(9_000_100);
    expect(wages.amountCents).toBe(9_100_100);
    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toMatch(/\b\d{3}-\d{2}-\d{4}\b|\b\d{2}-\d{7}\b/);
    for (const identity of [
      "987-65-4321",
      "person@example.invalid",
      "444-55-6666",
      "967 Elm Terrace",
      "Synthetic Workplace Contact",
      "Synthetic Retirement Contact",
      "synthetic-w2-with-street",
    ]) {
      expect(serialized).not.toContain(identity);
    }
  });

  it("cites the return year's Form 1040 line numbers while preserving receipt IDs", () => {
    for (const [taxYear, lines] of [
      [2024, ["7", "11", "12"]],
      [2025, ["7a", "11a", "12e"]],
    ] as const) {
      const bundle = build({ ...base, taxYear });
      for (const [index, id] of ["f1040.7", "f1040.11", "f1040.12"].entries()) {
        expect(getReceipt(bundle, id).line).toBe(lines[index]);
        expect(getReceipt(bundle, id).citation).toContain(`Form 1040, line ${lines[index]}`);
      }
    }
  });

  it("distinguishes statutory deductions, Schedule A calculations, and entered subtotals", () => {
    const standard = getReceipt(build({ taxYear: 2025, state: "none" }), "f1040.12");
    expect(standard).toMatchObject({ ruleId: "federal.deduction.standard", evidenceTier: "statutory_exact" });
    const scheduleA = getReceipt(build({ ...base, scheduleA: { mortgageInterestCents: 4_000_000 } }), "f1040.12");
    expect(scheduleA).toMatchObject({ ruleId: "federal.deduction.itemized", evidenceTier: "worksheet_verified", amountCents: 4_000_000 });
    const subtotal = getReceipt(build({ ...base, itemizedDeductionsCents: 3_000_001 }), "f1040.12");
    expect(subtotal).toMatchObject({ ruleId: "federal.deduction.itemized", evidenceTier: "estimate", amountCents: 3_000_001 });
  });

  it("preserves the negative capital loss and the signed balance convention", () => {
    const input = {
      ...base,
      k1ShortTermCapitalGainCents: -500_001,
      w2s: [{ id: "wages", employer: "Synthetic Company", owner: "primary", box1WagesCents: 8_000_001, box2FedWithheldCents: 0 }],
    } satisfies TaxReturnInputDraft;
    const unpaid = build(input);
    const gain = getReceipt(unpaid, "f1040.7");
    expect(gain.steps[0]?.amountCents).toBe(-500_001);
    expect(gain.steps[1]).toMatchObject({ label: "Capital loss limit", amountCents: 200_001, statute: "IRC § 1211(b)" });
    expect(gain.amountCents).toBe(-300_000);
    const tax = getReceipt(unpaid, "f1040.24").amountCents;
    expect(tax).toBeGreaterThan(0);
    expect(getReceipt(unpaid, "f1040.34_or_37")).toMatchObject({ line: "37", amountCents: -tax });
    expect(getReceipt(build({ ...input, fedEstimatedPaymentsCents: tax + 17 }), "f1040.34_or_37")).toMatchObject({
      line: "34",
      amountCents: 17,
    });
    expect(getReceipt(build({ ...input, fedEstimatedPaymentsCents: tax }), "f1040.34_or_37")).toMatchObject({
      line: "34 / 37",
      amountCents: 0,
    });
  });

  it("reconciles Schedule 2 tax components and subtracts nonrefundable credits", () => {
    const wages = 30_000_000;
    const bundle = build({
      ...base,
      w2s: [{ id: "high-wages", employer: "Synthetic Company", owner: "primary", box1WagesCents: wages, box2FedWithheldCents: 0 }],
      isoBargainElementCents: 60_000_000,
      scheduleCNetProfitCents: 1_000_000,
      form1099Divs: [{ id: "div", payer: "Synthetic Broker", box1aOrdinaryDividendsCents: 3_000_000, box7ForeignTaxPaidCents: 20_000 }],
      form1099Rs: [
        {
          id: "pension",
          payer: "Synthetic Retirement Plan",
          box1GrossDistributionCents: 100_000,
          box2aTaxableAmountCents: 100_000,
          box7DistributionCode: "1",
        },
      ],
      hsa: { coverage: "self", directContributionsCents: 530_000, yearEndAccountValueCents: 1_000_000 },
      form1099SAs: [{ box1GrossDistributionCents: 100_000 }],
    });
    const receipt = getReceipt(bundle, "f1040.24");
    const facts = Object.fromEntries(receipt.inputs.map(({ factId, amountCents }) => [factId, amountCents]));
    expect(facts["f6251.amt"]).toBeGreaterThan(0);
    expect(facts["f8960.tax"]).toBeGreaterThan(0);
    expect(facts["f8959.tax"]).toBeGreaterThan(0);
    expect(facts["schedule_se.tax"]).toBeGreaterThan(0);
    expect(facts["f5329.early_distribution"]).toBe(10_000);
    expect(facts["f5329.hsa_excise"]).toBe(6_000);
    expect(facts["f8889.additional_tax"]).toBe(20_000);
    expect(receipt.steps).toContainEqual(
      expect.objectContaining({ label: "Subtract Foreign tax credit", amountCents: -20_000, statute: "IRC §§ 27, 901" }),
    );
    expect(sumSafeCents(receipt.steps.slice(0, -1).map((step) => step.amountCents))).toBe(receipt.amountCents);
  });

  it("cites state apportionment and reports the resident tax net of the other-state credit", () => {
    const input: TaxReturnInputDraft = {
      ...base,
      state: "NC",
      w2s: [{ id: "wage", owner: "primary", employer: "Synthetic Company", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      partYearStates: [
        { state: "NC", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.25 },
        { state: "VA", residency: "part_year" },
      ],
    };
    const bundle = build(input);
    expect(bundle.receipts.filter(({ id }) => id.startsWith("state.")).map(({ id }) => id)).toEqual(["state.NC", "state.NY", "state.TX"]);
    const nc = getReceipt(bundle, "state.NC");
    const [, preCredit, credit] = nc.steps;
    expect(credit?.amountCents).toBeLessThan(0);
    expect(nc.amountCents).toBe((preCredit?.amountCents ?? 0) + (credit?.amountCents ?? 0));
    const ny = getReceipt(bundle, "state.NY");
    expect(ny).toMatchObject({ form: "Form IT-203", evidenceTier: "estimate" });
    expect(ny.citation).toContain("residency, income allocation");
    expect(ny.notes).toContain("Residency: nonresident.");
    expect(ny.notes).toContain("Applied apportionment ratio (shown to seven significant digits): 0.4000000.");
    expect(ny.inputs).toContainEqual({ factId: "state.NY.source_income", label: "Entered state-source income", amountCents: 4_000_000 });
  });

  it("reconciles f1040.24 with Schedule R credit and Schedule H / 1099-Q / 4137 / 8919 taxes and f1040.1z with excess elective deferrals", () => {
    runProperty({
      name: "f1040.24 Sch R + Sch 2 Part II taxes and f1040.1z excess deferrals reconcile",
      runs: 25,
      baseSeed: 0xc4_2025,
      generate: (rng) => ({
        wagesCents: rng.cents(16_700, 17_400),
        hhWagesCents: rng.cents(3_000, 8_000),
        qEarningsCents: rng.cents(500, 3_000),
        tipsCents: rng.cents(300, 1_500),
        uncollectedWagesCents: rng.cents(400, 1_500),
        extraDeferralCents: rng.cents(500, 4_000),
      }),
      check: ({ wagesCents, hhWagesCents, qEarningsCents, tipsCents, uncollectedWagesCents, extraDeferralCents }) => {
        const schRInput: TaxReturnInputDraft = {
          ...base,
          taxYear: 2024,
          primaryAge: 68,
          w2s: [{ id: "w-sr", owner: "primary", employer: "Shop", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          scheduleR: {},
        };
        const schRResult = calculateReturn(schRInput);
        const schRBundle = buildCalculationReceipts(schRInput, schRResult);
        expect(schRResult.federal.scheduleRCreditCents ?? 0).toBeGreaterThan(0);
        const schRReceipt = getReceipt(schRBundle, "f1040.24");
        expect(schRReceipt.inputs.some((item) => item.factId === "schedule_r.credit")).toBe(true);
        expect(sumSafeCents(schRReceipt.steps.slice(0, -1).map((step) => step.amountCents))).toBe(schRReceipt.amountCents);

        const fullInput: TaxReturnInputDraft = {
          ...base,
          primaryAge: 40,
          w2s: [
            {
              id: "w-1",
              owner: "primary",
              employer: "Employer One",
              box1WagesCents: 4_000_000,
              box2FedWithheldCents: 0,
              box12: [{ code: "D", amountCents: 2_350_000 }],
            },
            {
              id: "w-2",
              owner: "primary",
              employer: "Employer Two",
              box1WagesCents: 2_000_000,
              box2FedWithheldCents: 0,
              box12: [{ code: "D", amountCents: extraDeferralCents }],
            },
          ],
          scheduleH: { cashWagesCents: hhWagesCents },
          form1099Qs: [
            { box1GrossDistributionCents: qEarningsCents + 100_000, box2EarningsCents: qEarningsCents, box3BasisCents: 100_000 },
          ],
          form4137: { cashTipsReceivedCents: tipsCents },
          form8919: { reasonCode: "H", totalWagesCents: uncollectedWagesCents },
        };
        const fullResult = calculateReturn(fullInput);
        const fullBundle = buildCalculationReceipts(fullInput, fullResult);
        expect(fullResult.federal.scheduleH?.totalTaxCents ?? 0).toBeGreaterThan(0);
        expect(fullResult.federal.form1099Q?.totalAdditionalTaxCents ?? 0).toBeGreaterThan(0);
        expect(fullResult.federal.form4137?.totalTaxCents ?? 0).toBeGreaterThan(0);
        expect(fullResult.federal.form8919?.totalTaxCents ?? 0).toBeGreaterThan(0);
        expect(fullResult.federal.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0).toBe(extraDeferralCents);

        const tax24 = getReceipt(fullBundle, "f1040.24");
        const taxFacts = new Set(tax24.inputs.map((item) => item.factId));
        expect(taxFacts.has("schedule_h.tax")).toBe(true);
        expect(taxFacts.has("f1099q.additional_tax")).toBe(true);
        expect(taxFacts.has("f4137.tax")).toBe(true);
        expect(taxFacts.has("f8919.tax")).toBe(true);
        expect(sumSafeCents(tax24.steps.slice(0, -1).map((step) => step.amountCents))).toBe(tax24.amountCents);

        const wages1z = getReceipt(fullBundle, "f1040.1z");
        expect(wages1z.inputs.some((item) => item.factId === "f1040.1h.excess_deferrals")).toBe(true);
        expect(sumSafeCents(wages1z.steps.slice(0, -1).map((step) => step.amountCents))).toBe(wages1z.amountCents);
      },
    });
  });

  it("reconciles f1040.34_or_37 with Form 2210 penalties, letIrsCalculatePenalty, and rounding modes", () => {
    const modesSeen = new Set<string>();
    runProperty({
      name: "f1040.34_or_37 post-penalty balance reconciliation",
      runs: 60,
      baseSeed: 0x2210_3437,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        withheldCents: rng.int(0, 12_000) * 100 + rng.int(0, 99),
        latePaymentCents: rng.int(10_000, 32_000) * 100 + rng.int(0, 99),
        letIrsCalculatePenalty: rng.int(0, 3) === 0,
      }),
      check: ({ roundingMode, withheldCents, latePaymentCents, letIrsCalculatePenalty }) => {
        const input: TaxReturnInputDraft = {
          ...base,
          roundingMode,
          w2s: [
            { id: "w2-p", owner: "primary", employer: "Synthetic Co", box1WagesCents: 140_000_37, box2FedWithheldCents: withheldCents },
          ],
          fedEstimatedPaymentsCents: latePaymentCents,
          form2210: {
            priorYearTaxCents: 40_000_00,
            priorYearAgiCents: 180_000_00,
            letIrsCalculatePenalty: letIrsCalculatePenalty ? true : undefined,
            penaltyTiming: { estimatedPayments: [{ date: "2026-01-14", amountCents: latePaymentCents }], asOfDate: "2026-04-15" },
          },
        };
        const result = calculateReturn(input);
        const bundle = buildCalculationReceipts(input, result);
        const receipt = getReceipt(bundle, "f1040.34_or_37");
        expect(sumSafeCents(receipt.steps.slice(0, -1).map((step) => step.amountCents))).toBe(receipt.amountCents);

        const penaltyFact = receipt.inputs.find((item) => item.factId === "f2210.penalty");
        const penaltyStep = receipt.steps.find((step) => step.statute === "IRC § 6654");
        const estimatedCents = result.federal.form2210?.estimatedPenaltyCents ?? 0;
        if (letIrsCalculatePenalty || estimatedCents === 0) {
          expect(penaltyFact?.amountCents).toBe(0);
          expect(penaltyStep).toBeUndefined();
          expect(receipt.citation).not.toContain("38");
        } else {
          expect(Math.abs((penaltyFact?.amountCents ?? 0) - estimatedCents)).toBeLessThanOrEqual(50);
          expect(penaltyStep?.amountCents).toBe(0 - (penaltyFact?.amountCents ?? 0));
          expect(penaltyFact?.label).toBe("Estimated tax penalty (Form 1040, line 38; Form 2210, line 19)");
          expect(penaltyStep?.label).toBe("Subtract estimated tax penalty (Form 1040, line 38; Form 2210, line 19)");
          expect(receipt.citation).toContain("38");
        }

        if (letIrsCalculatePenalty) modesSeen.add("letIrs");
        else if (penaltyFact && penaltyFact.amountCents > 0 && receipt.amountCents > 0) modesSeen.add("refund-35a");
        else if (penaltyFact && penaltyFact.amountCents > 0 && receipt.amountCents < 0) modesSeen.add("owed-with-penalty");
        modesSeen.add(roundingMode);
      },
    });
    expect(modesSeen.has("cents")).toBe(true);
    expect(modesSeen.has("wholeDollar")).toBe(true);
    expect(modesSeen.has("letIrs")).toBe(true);
    expect(modesSeen.has("refund-35a")).toBe(true);
    expect(modesSeen.has("owed-with-penalty")).toBe(true);
  });

  it("pins the balance receipt sign and Form 1040 line for each overpayment and penalty scenario", () => {
    const probeInput: TaxReturnInputDraft = {
      ...base,
      roundingMode: "cents",
      w2s: [{ id: "w2-flip", owner: "primary", employer: "Synthetic Co", box1WagesCents: 140_000_00, box2FedWithheldCents: 0 }],
      fedEstimatedPaymentsCents: 25_000_00,
      form2210: {
        priorYearTaxCents: 40_000_00,
        priorYearAgiCents: 180_000_00,
        penaltyTiming: { estimatedPayments: [{ date: "2026-01-14", amountCents: 25_000_00 }], asOfDate: "2026-04-15" },
      },
    };
    const probeResult = calculateReturn(probeInput);
    const scenarios = [
      { paidOverTaxCents: 50_000, penaltyCents: 0, letIrs: false, line: "34", label: "Overpayment", amountCents: 50_000 },
      { paidOverTaxCents: 50_000, penaltyCents: 28_820, letIrs: false, line: "35a", label: "Overpayment", amountCents: 21_180 },
      { paidOverTaxCents: 50_000, penaltyCents: 28_820, letIrs: true, line: "34", label: "Overpayment", amountCents: 50_000 },
      { paidOverTaxCents: 10_100, penaltyCents: 28_820, letIrs: false, line: "37", label: "Amount owed", amountCents: -18_720 },
      { paidOverTaxCents: -10_000, penaltyCents: 0, letIrs: false, line: "37", label: "Amount owed", amountCents: -10_000 },
      { paidOverTaxCents: -10_000, penaltyCents: 28_820, letIrs: false, line: "37", label: "Amount owed", amountCents: -38_820 },
      { paidOverTaxCents: 0, penaltyCents: 0, letIrs: false, line: "34 / 37", label: "No balance", amountCents: 0 },
      { paidOverTaxCents: 28_820, penaltyCents: 28_820, letIrs: false, line: "34 / 37", label: "No balance", amountCents: 0 },
    ];
    for (const { paidOverTaxCents, penaltyCents, letIrs, line, label, amountCents } of scenarios) {
      const form2210 = probeResult.federal.form2210;
      if (!form2210) throw new Error("Missing Form 2210 result");
      const federal = {
        ...probeResult.federal,
        totalPaymentsCents: sumSafeCents([probeResult.federal.totalTaxCents, paidOverTaxCents]),
        refundOrOwedCents: paidOverTaxCents,
        form2210: { ...form2210, estimatedPenaltyCents: penaltyCents, letIrsCalculatePenalty: letIrs ? (true as const) : undefined },
      };
      const receipt = getReceipt(buildCalculationReceipts(probeInput, { ...probeResult, federal }), "f1040.34_or_37");
      expect(receipt).toMatchObject({ line, label, amountCents });
      expect(sumSafeCents(receipt.steps.slice(0, -1).map((step) => step.amountCents))).toBe(amountCents);
      const penaltySteps = receipt.steps.filter((step) => step.statute === "IRC § 6654").map((step) => step.amountCents);
      expect(penaltySteps).toEqual(penaltyCents > 0 && !letIrs ? [-penaltyCents] : []);
    }
  });

  it("includes IRC 1341 credits in f1040.34_or_37 payment facts and labels Schedule 2 uncollected FICA by tax year", () => {
    runProperty({
      name: "IRC 1341 payment facts and year-aware Schedule 2 uncollected FICA labels",
      runs: 30,
      baseSeed: 0x1341_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        creditCents: rng.cents(1_500, 6_000),
        uncollectedFicaCents: rng.cents(50, 800),
      }),
      check: ({ taxYear, roundingMode, creditCents, uncollectedFicaCents }) => {
        const input: TaxReturnInputDraft = {
          ...base,
          taxYear,
          roundingMode,
          w2s: [
            {
              id: "w2-1341",
              owner: "primary",
              employer: "Synthetic Co",
              box1WagesCents: 8_000_000,
              box2FedWithheldCents: 1_000_000,
              box12: [{ code: "A", amountCents: uncollectedFicaCents }],
            },
          ],
          irc1341Repayment: { repaidAmountCents: creditCents + 500_000, priorYearTaxReductionCents: creditCents },
        };
        const result = calculateReturn(input);
        const bundle = buildCalculationReceipts(input, result);
        const f = result.federal;
        const ircCredit = f.irc1341?.schedule3Line13zCreditCents ?? 0;
        expect(ircCredit).toBeGreaterThan(0);

        const balanceReceipt = getReceipt(bundle, "f1040.34_or_37");
        const ircFact = balanceReceipt.inputs.find((item) => item.factId === "irc1341.credit");
        expect(ircFact?.amountCents).toBe(ircCredit);
        const paymentFactsSum = sumSafeCents(
          balanceReceipt.inputs
            .filter((item) => item.factId !== "f1040.24" && item.factId !== "f2210.penalty")
            .map((item) => item.amountCents),
        );
        expect(paymentFactsSum).toBe(f.totalPaymentsCents);
        const paymentStep = balanceReceipt.steps.find((step) => step.label === "Total payments and refundable credits");
        expect(paymentStep?.statute).toContain("IRC § 1341");
        expect(sumSafeCents(balanceReceipt.steps.slice(0, -1).map((step) => step.amountCents))).toBe(balanceReceipt.amountCents);

        const taxReceipt = getReceipt(bundle, "f1040.24");
        const [expectedLine, unexpectedLine] = SCHEDULE2_FICA_LINES[taxYear];
        const ficaFact = taxReceipt.inputs.find((item) => item.factId === "schedule2.line13_uncollected_fica");
        expect(ficaFact?.label).toContain(expectedLine);
        expect(ficaFact?.label).not.toContain(unexpectedLine);
        expect(taxReceipt.steps.some((step) => step.label.includes(expectedLine))).toBe(true);
        expect(taxReceipt.steps.some((step) => step.label.includes(unexpectedLine))).toBe(false);
        expect(sumSafeCents(taxReceipt.steps.slice(0, -1).map((step) => step.amountCents))).toBe(taxReceipt.amountCents);
      },
    });
  });
});
