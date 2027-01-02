import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";
import {
  addOp,
  type BenchmarkContext,
  type BenchmarkReport,
  evaluateWorkspace,
  type HouseholdOutcome,
  type HouseholdScenario,
  ingestPdf,
  makeW2,
  NO_DEPS,
  openJson,
  openPatched,
  PlanSchema,
  QSS_DEPS,
  type Rec,
  runUnseenHouseholdBenchmark,
  type SourceLedger,
  StatusSchema,
  setOp,
  stExtra,
  updOp,
  w2Extract,
  w2Ledger,
} from "../helpers/unseen-household-benchmark.js";
import { MOVE_ROWS, SIMPLE_ROWS } from "../helpers/unseen-household-rows.js";

async function simpleW2Scenario(ctx: BenchmarkContext): Promise<readonly HouseholdOutcome[]> {
  const outcomes: HouseholdOutcome[] = [];
  const client = ctx.client();
  for (const [id, taxYear, status, state, mode, wages, fed, st, spWages, spFed] of SIMPLE_ROWS) {
    const engineStatus = status === "qss" ? "mfj" : status;
    const deps = status === "qss" ? QSS_DEPS : NO_DEPS;
    let silentMissing = false;
    if (mode === "json") {
      const w2 = makeW2(`${id}-w2-1`, "primary", `Synthetic ${state} Corp`, wages, fed, st ? stExtra(state, wages, st) : {});
      await openJson(client, ctx.dir, id, {
        taxYear,
        filingStatus: engineStatus,
        ...(status === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
        ...(status === "mfs" ? { spouseItemizes: false } : {}),
        state,
        roundingMode: "wholeDollar",
        federalDependentCredits: deps,
        w2s: [w2],
      });
    } else {
      await openPatched(client, id, { taxYear, filingStatus: engineStatus, state }, [setOp("federalDependentCredits", deps)]);
      const pages = spWages
        ? [`W-2 ${taxYear} Primary ${wages / 100}`, `W-2 ${taxYear} Spouse ${spWages / 100}`]
        : [`W-2 ${taxYear} Primary ${wages / 100}`];
      const applied = await ingestPdf(client, ctx.dir, id, `${id}.pdf`, pages, (documentId) => {
        const stPair = st !== undefined ? ([state, st] as const) : undefined;
        const p1 = { documentId, pageNumber: 1, w2s: [w2Extract(`Synthetic ${state} A`, "Alex Primary", wages, fed, stPair)] };
        if (spWages === undefined || spFed === undefined) return [p1];
        return [p1, { documentId, pageNumber: 2, w2s: [w2Extract(`Synthetic ${state} B`, "Jamie Spouse", spWages, spFed)] }];
      });
      silentMissing = applied !== pages.length;
      if (status === "mfj") {
        const w2s = TaxReturnInputSchema.parse(
          StatusSchema.parse(await client.call("taxharness_workspace_status", { workspace: id, includeInput: true })).input,
        ).w2s;
        await client.call("taxharness_workspace_confirm", {
          workspace: id,
          confirmW2Owners: w2s.map((w, idx) => ({ id: w.id, owner: idx === 0 ? "primary" : "spouse" })),
        });
      }
    }
    const source = w2Ledger(spWages ? 2 : 1, wages + (spWages ?? 0), fed + (spFed ?? 0), st);
    outcomes.push(await evaluateWorkspace(client, ctx.dir, id, "simple_w2", taxYear, status, mode, [state], { silentMissing, source }));
  }
  return outcomes;
}

async function coreProfilesScenario(ctx: BenchmarkContext): Promise<readonly HouseholdOutcome[]> {
  const outcomes: HouseholdOutcome[] = [];
  const h09 = "h09-mfj-missing-spouse-w2-reload-2025";
  await openPatched(ctx.client(), h09, { taxYear: 2025, filingStatus: "mfj", state: "TX" }, [
    setOp("federalDependentCredits", NO_DEPS),
    addOp("w2s", makeW2("h09-w2-primary", "primary", "Northstar Bio", 9_600_000, 1_210_000)),
  ]);
  const readH09 = async () =>
    TaxReturnInputSchema.parse(
      StatusSchema.parse(await ctx.client().call("taxharness_workspace_status", { workspace: h09, includeInput: true })).input,
    ).w2s;
  const beforeCount = (await readH09()).length;
  await ctx.restart();
  const afterCount = (await readH09()).length;
  const appliedH09 = await ingestPdf(ctx.client(), ctx.dir, h09, `${h09}-spouse.pdf`, ["W-2 2025 Spouse 58000.00"], (documentId) => [
    { documentId, pageNumber: 1, w2s: [w2Extract("Harbor Labs", "Taylor Spouse", 5_800_000, 690_000)] },
  ]);
  const w2sH09 = await readH09();
  const addedW2 = w2sH09.find((w) => w.id !== "h09-w2-primary");
  if (addedW2) {
    await ctx.client().call("taxharness_workspace_confirm", { workspace: h09, confirmW2Owners: [{ id: addedW2.id, owner: "spouse" }] });
  }
  const silentH09 = beforeCount !== 1 || afterCount !== 1 || appliedH09 !== 1 || w2sH09.length !== 2;
  outcomes.push(
    await evaluateWorkspace(ctx.client(), ctx.dir, h09, "missing_doc_reload", 2025, "mfj", "pdf_extraction", ["TX"], {
      reloaded: true,
      silentMissing: silentH09,
      source: w2Ledger(2, 15_400_000, 1_900_000),
    }),
  );

  const h10 = "h10-hoh-dependents-credits-2025";
  const eicDetails = {
    firstName: "Maya",
    lastName: "Vargas",
    ssn: "900-22-3333",
    birthYear: 2018,
    relationship: "Daughter",
    monthsInUs: 12,
    youngerChild: true,
    studentUnder24: false,
    disabled: false,
    qualifyingForEic: true,
  };
  await openJson(ctx.client(), ctx.dir, h10, {
    taxYear: 2025,
    filingStatus: "hoh",
    state: "TX",
    roundingMode: "wholeDollar",
    w2s: [makeW2("h10-w2-1", "primary", "Civic Health", 1_900_000, 120_000)],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [
        { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", eicDetails },
        { qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" },
      ],
    },
    dependentCareExpensesCents: 240_000,
    dependentCareQualifyingPersons: 1,
    earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
  });
  outcomes.push(
    await evaluateWorkspace(ctx.client(), ctx.dir, h10, "family_credits", 2025, "hoh", "json", ["TX"], {
      source: w2Ledger(1, 1_900_000, 120_000),
    }),
  );

  const h11 = "h11-retiree-ssa-1099r-rollover-2025";
  await openPatched(ctx.client(), h11, { taxYear: 2025, filingStatus: "single", state: "FL" }, [
    setOp("primaryAge", 68),
    setOp("federalDependentCredits", NO_DEPS),
    addOp("ssa1099s", { box5NetBenefitsCents: 2_840_000, box6FederalTaxWithheldCents: 210_000 }),
    addOp("form1099Rs", {
      id: "h11-r-1",
      payer: "Vanguard Retirement",
      box1GrossDistributionCents: 2_500_000,
      box2aTaxableAmountCents: 2_500_000,
      box4FedWithheldCents: 420_000,
      box7DistributionCode: "7",
    }),
    addOp("form1099Rs", {
      id: "h11-r-rollover",
      payer: "Fidelity Rollover IRA",
      box1GrossDistributionCents: 4_000_000,
      box2bTaxableAmountNotDetermined: true,
      box7DistributionCode: "7",
    }),
  ]);
  await ctx
    .client()
    .call("taxharness_workspace_patch", {
      workspace: h11,
      operations: [
        updOp("form1099Rs", "h11-r-rollover", {
          box7DistributionCode: "G",
          box2aTaxableAmountCents: 0,
          box2bTaxableAmountNotDetermined: false,
        }),
      ],
    });
  outcomes.push(
    await evaluateWorkspace(ctx.client(), ctx.dir, h11, "retiree", 2025, "single", "json", ["FL"], {
      oracleMode: "skip",
      source: {
        retirementCount: 2,
        retirementGross: 6_500_000,
        retirementTaxable: 2_500_000,
        retirementWithheld: 420_000,
        ssaCount: 1,
        ssaBenefits: 2_840_000,
        ssaWithheld: 210_000,
      },
    }),
  );

  const h12 = "h12-investor-csv-txf-wash-niit-2025";
  const med = { box5MedicareWagesCents: 21_500_000, box6MedicareWithheldCents: 325_250 };
  await openPatched(ctx.client(), h12, { taxYear: 2025, filingStatus: "single", state: "TX" }, [
    setOp("federalDependentCredits", NO_DEPS),
    addOp("w2s", makeW2("h12-w2-1", "primary", "Apex Systems", 21_500_000, 4_800_000, med)),
    addOp("form1099Ints", { id: "h12-int-1", payer: "Treasury Direct", box1InterestCents: 620_000 }),
    addOp("form1099Divs", {
      id: "h12-div-1",
      payer: "Index Trust",
      box1aOrdinaryDividendsCents: 1_240_000,
      box1bQualifiedDividendsCents: 980_000,
    }),
  ]);
  const csvPath = join(ctx.dir, `${h12}.csv`);
  const csvRows = [
    "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
    "INV1,Broad Market ETF,BME,000002001,2022-04-12,2025-06-18,$42000.00,$26000.00,--,Long Term,Yes",
    "INV1,Tech Growth Fund,TGF,000002002,2025-01-15,2025-04-10,$11000.00,$12500.00,$500.00,Short Term,Yes",
  ];
  await writeFile(csvPath, csvRows.join("\n"), { flag: "wx", mode: 0o600 });
  const txfPath = join(ctx.dir, `${h12}.txf`);
  const txfBody = txfFile([txfRecord(323, ["PBond Index ETF", "D02/01/2021", "D08/15/2025", "$8000.00", "$11500.00"])]);
  await writeFile(txfPath, txfBody, { flag: "wx", mode: 0o600 });
  await ctx.client().call("taxharness_ingest_files", { paths: [csvPath, txfPath], workspace: h12 });
  outcomes.push(
    await evaluateWorkspace(ctx.client(), ctx.dir, h12, "investor", 2025, "single", "csv_and_txf", ["TX"], {
      oracleMode: "direct",
      source: {
        ...w2Ledger(1, 21_500_000, 4_800_000),
        intCount: 1,
        interest: 620_000,
        divCount: 1,
        ordinaryDividends: 1_240_000,
        qualifiedDividends: 980_000,
        lotCount: 3,
        proceeds: 6_450_000,
        costBasis: 4_650_000,
        washDisallowed: 50_000,
      },
    }),
  );

  const h13 = "h13-se-schedc-qbi-ptc-2025";
  const annual = { enrollmentPremiumsCents: 660_000, slcspCents: 696_000, aptcCents: 180_000 };
  await openJson(ctx.client(), ctx.dir, h13, {
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    roundingMode: "wholeDollar",
    federalDependentCredits: NO_DEPS,
    scheduleCNetProfitCents: 5_400_000,
    seHealthInsurance: { premiumsPaidCents: 480_000, eligibleMonths: 12 },
    fedEstimatedPaymentsCents: 1_100_000,
    form8962: { familySize: 1, region: "contiguous", annual },
  });
  outcomes.push(
    await evaluateWorkspace(ctx.client(), ctx.dir, h13, "self_employed", 2025, "single", "json", ["TX"], {
      oracleMode: "skip",
      source: { scheduleCNetProfit: 5_400_000, estimatedPayments: 1_100_000 },
    }),
  );
  return outcomes;
}

async function multistateAnd2026Scenario(ctx: BenchmarkContext): Promise<readonly HouseholdOutcome[]> {
  const outcomes: HouseholdOutcome[] = [];
  const client = ctx.client();
  for (const [id, status, s1, w1, f1, sw1, end1, s2, w2, f2, sw2, start2, days] of MOVE_ROWS) {
    const o2 = status === "mfj" ? "spouse" : "primary";
    const py1 = { state: s1, residency: "part_year", startDate: "2025-01-01", endDate: end1, stateSourceIncomeCents: w1 };
    const py2 = { state: s2, residency: "part_year", startDate: start2, endDate: "2025-12-31", stateSourceIncomeCents: w2 };
    await openJson(client, ctx.dir, id, {
      taxYear: 2025,
      filingStatus: status,
      state: s2,
      roundingMode: "wholeDollar",
      federalDependentCredits: NO_DEPS,
      w2s: [
        makeW2(`${id}-1`, "primary", `${s1} Co`, w1, f1, stExtra(s1, w1, sw1)),
        makeW2(`${id}-2`, o2, `${s2} Inc`, w2, f2, stExtra(s2, w2, sw2)),
      ],
      partYearStates: [days ? { ...py1, residentDays: days[0] } : py1, days ? { ...py2, residentDays: days[1] } : py2],
    });
    const source = w2Ledger(2, w1 + w2, f1 + f2, sw1 + sw2);
    outcomes.push(await evaluateWorkspace(client, ctx.dir, id, "multistate", 2025, status, "json", [s1, s2], { source }));
  }

  const h17 = "h17-ostc-or-id-md-2025";
  await openJson(client, ctx.dir, h17, {
    taxYear: 2025,
    filingStatus: "single",
    state: "OR",
    mdCounty: "Montgomery",
    roundingMode: "wholeDollar",
    federalDependentCredits: NO_DEPS,
    w2s: [
      makeW2("h17-or", "primary", "Willamette Corp", 6_500_000, 1_120_000, stExtra("OR", 6_500_000, 510_000)),
      makeW2("h17-id", "primary", "Boise Field Ops", 1_800_000, 290_000, stExtra("ID", 1_800_000, 95_000)),
      makeW2("h17-md", "primary", "Chesapeake Adv", 1_500_000, 240_000, stExtra("MD", 1_500_000, 85_000)),
    ],
    partYearStates: [
      { state: "OR", residency: "full_year", doubleTaxedIncomeCents: 3_300_000, actualOtherStateTaxPaidCents: 150_000 },
      { state: "ID", residency: "nonresident", stateSourceIncomeCents: 1_800_000 },
      { state: "MD", residency: "nonresident", stateSourceIncomeCents: 1_500_000 },
    ],
  });
  outcomes.push(
    await evaluateWorkspace(client, ctx.dir, h17, "multistate", 2025, "single", "json", ["OR", "ID", "MD"], {
      source: w2Ledger(3, 9_800_000, 1_650_000, 690_000),
    }),
  );

  const provRows: readonly (readonly [string, "single" | "mfj", "ID", number, number, number, string])[] = [
    ["h18-2026-provisional-id-single", "single", "ID", 7_600_000, 940_000, 360_000, "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"],
    ["h19-2026-provisional-id-mfj", "mfj", "ID", 14_200_000, 1_920_000, 740_000, "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"],
  ];
  for (const [id, status, state, wages, fed, st, code] of provRows) {
    await openJson(client, ctx.dir, id, {
      taxYear: 2026,
      filingStatus: status,
      state,
      roundingMode: "wholeDollar",
      federalDependentCredits: NO_DEPS,
      w2s: [makeW2(`${id}-w2-1`, "primary", `Synthetic ${state} 2026`, wages, fed, stExtra(state, wages, st))],
    });
    const plan = PlanSchema.parse(await client.call("taxharness_filing_plan", { workspace: id }));
    const codes = plan.blockingReasons.map((r) => r.code);
    outcomes.push(
      await evaluateWorkspace(client, ctx.dir, id, "provisional_2026", 2026, status, "json", [state], {
        trapCode: code,
        blockedBefore: !plan.readyToFile && codes.includes(code),
        codesBefore: codes,
        expectReady: false,
        source: w2Ledger(1, wages, fed, st),
      }),
    );
  }
  return outcomes;
}

async function adversarialTrapsScenario(ctx: BenchmarkContext): Promise<readonly HouseholdOutcome[]> {
  const outcomes: HouseholdOutcome[] = [];
  const runTrap = async (
    id: string,
    opts: { filingStatus: "single" | "mfj"; state: "TX" | "CA"; roundingMode?: "wholeDollar" | "cents" },
    trapCode: string,
    setupOps: readonly Rec[],
    resolveTool: "taxharness_workspace_confirm" | "taxharness_workspace_patch",
    resolveArgs: Rec,
    source: SourceLedger,
  ): Promise<void> => {
    await openPatched(ctx.client(), id, { taxYear: 2025, ...opts }, setupOps);
    const before = PlanSchema.parse(await ctx.client().call("taxharness_filing_plan", { workspace: id }));
    const codes = before.blockingReasons.map((r) => r.code);
    await ctx.client().call(resolveTool, { workspace: id, ...resolveArgs });
    outcomes.push(
      await evaluateWorkspace(ctx.client(), ctx.dir, id, "adversarial_trap", 2025, opts.filingStatus, "json", [opts.state], {
        trapCode,
        blockedBefore: !before.readyToFile && codes.includes(trapCode),
        codesBefore: codes,
        source,
      }),
    );
  };

  await runTrap(
    "h20-trap-unconfirmed-w2-owner-2025",
    { filingStatus: "mfj", state: "TX" },
    "W2_OWNER_UNCONFIRMED",
    [
      setOp("federalDependentCredits", NO_DEPS),
      addOp("w2s", makeW2("h20-w2-1", "primary", "Lone Star", 10_400_000, 1_320_000, { ownerUncertain: true })),
    ],
    "taxharness_workspace_confirm",
    { confirmW2Owners: [{ id: "h20-w2-1", owner: "primary" }] },
    w2Ledger(1, 10_400_000, 1_320_000),
  );

  const h21 = "h21-trap-degraded-legibility-2025";
  await openPatched(ctx.client(), h21, { taxYear: 2025, filingStatus: "single", state: "TX" }, [setOp("federalDependentCredits", NO_DEPS)]);
  const appliedH21 = await ingestPdf(ctx.client(), ctx.dir, h21, `${h21}.pdf`, ["W-2 2025 Blurred Scan 79000.00"], (documentId) => [
    { documentId, pageNumber: 1, legibility: "degraded", w2s: [w2Extract("Scan Corp", "Morgan Primary", 7_900_000, 1_040_000)] },
  ]);
  await ctx.restart();
  const h21Before = PlanSchema.parse(await ctx.client().call("taxharness_filing_plan", { workspace: h21 }));
  const h21Codes = h21Before.blockingReasons.map((r) => r.code);
  await ctx.client().call("taxharness_workspace_confirm", { workspace: h21, confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"] });
  outcomes.push(
    await evaluateWorkspace(ctx.client(), ctx.dir, h21, "adversarial_trap", 2025, "single", "pdf_extraction", ["TX"], {
      trapCode: "EXTRACTION_NEEDS_REVIEW",
      blockedBefore: !h21Before.readyToFile && h21Codes.includes("EXTRACTION_NEEDS_REVIEW"),
      codesBefore: h21Codes,
      reloaded: true,
      silentMissing: appliedH21 !== 1,
      source: w2Ledger(1, 7_900_000, 1_040_000),
    }),
  );

  await runTrap(
    "h22-trap-w2-code-w-hsa-2025",
    { filingStatus: "single", state: "TX" },
    "W2_CODE_W_HSA_COVERAGE_MISSING",
    [
      setOp("federalDependentCredits", NO_DEPS),
      addOp("w2s", makeW2("h22-w2-1", "primary", "HealthCore", 8_800_000, 1_240_000, { box12: [{ code: "W", amountCents: 250_000 }] })),
    ],
    "taxharness_workspace_patch",
    { operations: [setOp("hsa", { coverage: "self", eligibleMonths: 12 })] },
    w2Ledger(1, 8_800_000, 1_240_000),
  );
  await runTrap(
    "h23-trap-1099g-state-refund-2025",
    { filingStatus: "single", state: "CA" },
    "FORM_1099G_STATE_REFUND_REVIEW",
    [
      setOp("federalDependentCredits", NO_DEPS),
      addOp("w2s", makeW2("h23-w2-1", "primary", "Sierra Design", 9_100_000, 1_310_000, stExtra("CA", 9_100_000, 440_000))),
      addOp("form1099Gs", { id: "h23-g-1", payerName: "CA FTB", box2StateLocalRefundCents: 125_000, box3RefundYear: 2024 }),
    ],
    "taxharness_workspace_patch",
    { operations: [setOp("priorYearItemizedDeductions", false)] },
    { ...w2Ledger(1, 9_100_000, 1_310_000, 440_000), stateRefunds: 125_000 },
  );
  await runTrap(
    "h24-trap-cents-estimate-mode-2025",
    { filingStatus: "single", state: "TX", roundingMode: "cents" },
    "CENTS_ESTIMATE",
    [setOp("federalDependentCredits", NO_DEPS), addOp("w2s", makeW2("h24-w2-1", "primary", "Precision Tooling", 7_750_000, 1_010_000))],
    "taxharness_workspace_patch",
    { operations: [setOp("roundingMode", "wholeDollar")] },
    w2Ledger(1, 7_750_000, 1_010_000),
  );

  const h25 = "h25-trap-sign-reversed-reconcile-2025";
  await openPatched(ctx.client(), h25, { taxYear: 2025, filingStatus: "single", state: "TX" }, [
    setOp("federalDependentCredits", NO_DEPS),
    addOp("w2s", makeW2("h25-w2-1", "primary", "Clearwater Tech", 8_300_000, 1_350_000)),
  ]);
  outcomes.push(
    await evaluateWorkspace(ctx.client(), ctx.dir, h25, "adversarial_trap", 2025, "single", "json", ["TX"], {
      trapCode: "SIGN_REVERSED_EXTERNAL_RECONCILE",
      signReversedCheck: true,
      source: w2Ledger(1, 8_300_000, 1_350_000),
    }),
  );
  return outcomes;
}

const BENCHMARK_SCENARIOS: readonly HouseholdScenario[] = [
  simpleW2Scenario,
  coreProfilesScenario,
  multistateAnd2026Scenario,
  adversarialTrapsScenario,
];

function findOutcome(report: BenchmarkReport, id: string): HouseholdOutcome {
  const found = report.outcomes.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`Missing benchmark household: ${id}`);
  return found;
}

describe("25-household unseen synthetic end-to-end accuracy and false-readiness benchmark", () => {
  let report: BenchmarkReport | null = null;

  beforeAll(async () => {
    report = await runUnseenHouseholdBenchmark(BENCHMARK_SCENARIOS);
  }, 120_000);

  function requireReport(): BenchmarkReport {
    if (report === null) throw new Error("Benchmark report was not initialized");
    return report;
  }

  it("scores 25 distinct unseen households with zero wrong-dollar, silent-missing-doc, or false-readiness outcomes", () => {
    const actual = requireReport();
    expect(actual.totalHouseholds).toBe(25);
    expect(new Set(actual.outcomes.map((item) => item.id)).size).toBe(25);
    expect(actual.wrongDollarOutcomes).toBe(0);
    expect(actual.silentMissingDocuments).toBe(0);
    expect(actual.falseReadinessCount).toBe(0);
    expect(actual.oracleCheckedHouseholds).toBe(23);
    expect(actual.exactWholeReturns).toBe(actual.oracleCheckedHouseholds);
    expect(actual.outcomes.every((item) => item.invariantsCount === 0)).toBe(true);
    expect(actual.outcomes.every((item) => item.snapshotExported)).toBe(true);
  });

  it("matches the hand-derived Social Security retiree return the reference oracle does not model", () => {
    expect(findOutcome(requireReport(), "h11-retiree-ssa-1099r-rollover-2025").federal).toEqual({
      agiCents: 3_392_000,
      taxableIncomeCents: 1_017_000,
      incomeTaxCents: 101_800,
      totalTaxCents: 101_800,
      totalPaymentsCents: 630_000,
      refundOrOwedCents: 528_200,
    });
  });

  it("covers all 5 filing statuses, all 3 tax years, all required state profiles, and all document ingestion modes", () => {
    const actual = requireReport();
    expect([...new Set(actual.outcomes.map((item) => item.filingStatus))].sort()).toEqual(["hoh", "mfj", "mfs", "qss", "single"]);
    expect([...new Set(actual.outcomes.map((item) => item.taxYear))].sort((a, b) => a - b)).toEqual([2024, 2025, 2026]);
    const modes = new Set(actual.outcomes.map((item) => item.ingestionMode));
    expect([modes.has("json"), modes.has("pdf_extraction"), modes.has("csv_and_txf")]).toEqual([true, true, true]);
    const simpleStates = new Set(actual.outcomes.filter((item) => item.category === "simple_w2").flatMap((item) => item.states));
    expect([...simpleStates].sort()).toEqual(["CA", "FL", "IL", "MA", "NC", "NY", "TX", "WA"]);
    expect(actual.outcomes.filter((item) => item.category === "multistate").map((item) => item.id)).toEqual([
      "h14-move-ny-to-ca-2025",
      "h15-move-nj-to-va-2025",
      "h16-move-ma-to-nc-2025",
      "h17-ostc-or-id-md-2025",
    ]);
  });

  it("blocks every adversarial false-readiness trap before resolution and reaches clean filing handoff after resolution", () => {
    const actual = requireReport();
    expect(actual.adversarialTrapsTotal).toBe(6);
    expect(actual.adversarialTrapsBlockedAndResolved).toBe(6);
    const expectedTraps: ReadonlyArray<readonly [string, string]> = [
      ["h20-trap-unconfirmed-w2-owner-2025", "W2_OWNER_UNCONFIRMED"],
      ["h21-trap-degraded-legibility-2025", "EXTRACTION_NEEDS_REVIEW"],
      ["h22-trap-w2-code-w-hsa-2025", "W2_CODE_W_HSA_COVERAGE_MISSING"],
      ["h23-trap-1099g-state-refund-2025", "FORM_1099G_STATE_REFUND_REVIEW"],
      ["h24-trap-cents-estimate-mode-2025", "CENTS_ESTIMATE"],
      ["h25-trap-sign-reversed-reconcile-2025", "SIGN_REVERSED_EXTERNAL_RECONCILE"],
    ];
    for (const [id, code] of expectedTraps) {
      const outcome = findOutcome(actual, id);
      expect(outcome.trapCode).toBe(code);
      expect(outcome.blockedBeforeResolution).toBe(true);
      expect(outcome.blockingCodesBefore).toContain(code);
      expect(outcome.readyAfterResolution).toBe(true);
      expect(outcome.blockingCodesAfter).toEqual([]);
      expect([outcome.reconcileMatched, outcome.reconcileExactMatched, outcome.reconcileReadyToSubmit]).toEqual([true, true, true]);
      expect(outcome.falseReadiness).toBe(false);
    }
  });

  it("keeps 2026 provisional-state returns gated and never false-ready for official AcroForm export", () => {
    const actual = requireReport();
    expect(actual.provisional2026Gated).toBe(2);
    for (const [id, code] of [
      ["h18-2026-provisional-id-single", "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"],
      ["h19-2026-provisional-id-mfj", "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"],
    ] as const) {
      const outcome = findOutcome(actual, id);
      expect(outcome.blockedBeforeResolution).toBe(true);
      expect(outcome.blockingCodesAfter).toContain(code);
      expect(outcome.readyAfterResolution).toBe(false);
      expect(outcome.acroFormSupported).toBe(false);
      expect(outcome.falseReadiness).toBe(false);
    }
  });

  it("persists workspaces across server restart reloads and reconciles all non-provisional returns cleanly", () => {
    const actual = requireReport();
    const missingReload = findOutcome(actual, "h09-mfj-missing-spouse-w2-reload-2025");
    expect([
      missingReload.reloadedFromDisk,
      missingReload.silentMissingDocument,
      missingReload.readyAfterResolution,
      missingReload.oracleExactMatch,
    ]).toEqual([true, false, true, true]);
    const degradedReload = findOutcome(actual, "h21-trap-degraded-legibility-2025");
    expect([degradedReload.reloadedFromDisk, degradedReload.blockedBeforeResolution, degradedReload.readyAfterResolution]).toEqual([
      true,
      true,
      true,
    ]);
    const readyHouseholds = actual.outcomes.filter((item) => item.category !== "provisional_2026");
    expect(readyHouseholds.length).toBe(23);
    for (const item of readyHouseholds) {
      expect(item.readyAfterResolution).toBe(true);
      expect(item.blockingCodesAfter).toEqual([]);
      expect([item.reconcileMatched, item.reconcileExactMatched, item.reconcileReadyToSubmit]).toEqual([true, true, true]);
    }
  });
});
