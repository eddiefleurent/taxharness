import { isDeepStrictEqual } from "node:util";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

export const MAX_TOOLS_LIST_BYTES = 2_200;
export const MIN_SAVINGS_PCT = 60;
export const MIN_TOP1_RECALL_PCT = 90;
export const META_TOOLS = ["taxharness_tool_search", "taxharness_tool_call", "taxharness_code_execute"] as const;
const EXPECTED_CHAIN_CALLS = [
  "taxharness_calculate",
  "taxharness_validate",
  "taxharness_filing_plan",
  "taxharness_scenario_plan",
  "taxharness_fill_wallet_basis",
] as const;

const FIXTURE = {
  employer: "Quillfeather Robotics Holdings",
  payer: "Marrowgate Private Brokerage",
  account: "ZQ-99817263",
  tin: "987-65-4321",
  wages: 150_000_00,
  withheld: 30_000_00,
  interest: 1_200_00,
  ordDiv: 3_000_00,
  qualDiv: 2_000_00,
  stGain: 1_000_00,
  ltGain: 5_000_00,
  stdDed2025Single: 15_750_00,
  floor24Single: 103_350_00,
  baseTax24Single: 17_651_00,
  niitThresholdSingle: 200_000_00,
} as const;

export const WALLET_RAW_ACCOUNT_DIGITS = "88442211";
const WALLET = {
  broker: "Coinbase",
  accountId: `ACCT-${WALLET_RAW_ACCOUNT_DIGITS}`,
  dti: "4H95J0R2X",
  acqQtyMicro: 400_000,
  acqBasisCents: 2_000_000,
  disp1QtyMicro: 250_000,
  disp1ProceedsCents: 2_250_000,
  disp2QtyMicro: 350_000,
  disp2ProceedsCents: 3_500_000,
} as const;

export const FROZEN_INTENTS = [
  { id: "ingest_w2_1099", query: "ingest W-2 and 1099 files", expected: "taxharness_ingest_files" },
  { id: "submit_w2", query: "submit extracted W-2 data", expected: "taxharness_submit_extraction" },
  { id: "check_gaps", query: "check missing tax breaks and gaps", expected: "taxharness_check_gaps" },
  { id: "explain_line", query: "explain a line on form 1040", expected: "taxharness_explain_line" },
  { id: "what_if", query: "compare what-if scenarios", expected: "taxharness_diff_returns" },
  { id: "filing_packet", query: "export filing packet pdf", expected: "taxharness_filing_packet" },
  { id: "calculate", query: "calculate federal and state refund", expected: "taxharness_calculate" },
  { id: "validate", query: "validate return input", expected: "taxharness_validate" },
  { id: "workspace_open", query: "open workspace", expected: "taxharness_workspace_open" },
  { id: "filing_plan", query: "filing plan instructions", expected: "taxharness_filing_plan" },
  { id: "crypto_basis", query: "crypto 1099-DA wallet cost basis", expected: "taxharness_fill_wallet_basis" },
  { id: "wash_sales", query: "wash sale 8949 capital loss", expected: "taxharness_inspect_wash_sales" },
  { id: "amend_1040x", query: "amend 1040-X return", expected: "taxharness_amend_return" },
  { id: "txf_export", query: "export TXF for TurboTax", expected: "taxharness_txf" },
  { id: "equity_comp", query: "reconcile RSU equity comp W-2 1099-B", expected: "taxharness_reconcile_equity_comp" },
  { id: "scenario_plan", query: "what if tax scenario plan marginal rate", expected: "taxharness_scenario_plan" },
  { id: "roth_conversion_cliff", query: "roth conversion cliff headroom", expected: "taxharness_scenario_plan" },
  { id: "mfj_vs_mfs", query: "married filing jointly vs separately comparison", expected: "taxharness_scenario_plan" },
  { id: "irmaa_cliff", query: "Medicare IRMAA cliff MAGI headroom", expected: "taxharness_scenario_plan" },
  { id: "1099da_import", query: "import 1099-DA CSV", expected: "taxharness_ingest_files" },
  { id: "standalone_1099_int_div", query: "import standalone 1099-INT and 1099-DIV CSV", expected: "taxharness_ingest_files" },
  { id: "wallet_basis_shortfall", query: "1099-DA crypto wallet cost basis shortfall", expected: "taxharness_fill_wallet_basis" },
] as const;

export const CONSOLIDATED_CSV = [
  "1099-INT,Account Number,Payer Name,Interest Income,Recipient TIN",
  `1099-INT,${FIXTURE.account},${FIXTURE.payer},1200.00,${FIXTURE.tin}`,
  "1099-DIV,Account Number,Payer Name,Total Ordinary Dividends,Qualified Dividends",
  `1099-DIV,${FIXTURE.account},${FIXTURE.payer},3000.00,2000.00`,
  "1099-B,Account,Security Description,Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered",
  `1099-B,${FIXTURE.account},Alpha Fund,AAAA,2025-01-06,2025-06-02,4000.00,3000.00,Short Term,Yes`,
  `1099-B,${FIXTURE.account},Beta Fund,BBBB,2022-03-01,2025-07-01,12000.00,7000.00,Long Term,Yes`,
].join("\n");

export const BENCH_WORKSPACE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "TX",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
} as const;

export const BENCH_W2 = {
  payerOrEmployerName: FIXTURE.employer,
  box1Wages: "150,000.00",
  box2FedWithheld: "30,000.00",
  box3SsWages: "150,000.00",
  box4SsWithheld: "9,300.00",
  box5MedicareWages: "150,000.00",
  box6MedicareWithheld: "2,175.00",
} as const;

export const BENCH_SCENARIOS = [
  { id: "roth-25k", kind: "roth_conversion" as const, amountCents: 2_500_000 },
  { id: "roth-45k", kind: "roth_conversion" as const, amountCents: 4_500_000 },
] as const;

const cryptoDisposal = (id: string, dateSold: string, qtyMicro: number, proceedsCents: number) => ({
  id,
  source: "crypto" as const,
  broker: WALLET.broker,
  accountId: WALLET.accountId,
  description: "Bitcoin",
  symbol: WALLET.dti,
  quantity: qtyMicro / 1_000_000,
  term: "long" as const,
  covered: false,
  reportedOn1099B: true,
  dateSold,
  proceedsCents,
  costBasisCents: 0,
});

export const WALLET_BASIS_INPUT: TaxReturnInputDraft = {
  ...BENCH_WORKSPACE_INPUT,
  federalDependentCredits: { dependents: [] },
  capitalLots: [
    cryptoDisposal("da-btc-1", "2025-05-01", WALLET.disp1QtyMicro, WALLET.disp1ProceedsCents),
    cryptoDisposal("da-btc-2", "2025-09-10", WALLET.disp2QtyMicro, WALLET.disp2ProceedsCents),
  ],
  capitalAcquisitions: [
    {
      id: "acq-btc-1",
      broker: WALLET.broker,
      accountId: WALLET.accountId,
      description: "Bitcoin",
      symbol: WALLET.dti,
      dateAcquired: "2024-02-10",
      quantity: WALLET.acqQtyMicro / 1_000_000,
      costBasisCents: WALLET.acqBasisCents,
    },
  ],
};

export const RAW_BENCH_CALLS: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["taxharness_calculate", { workspace: "eval-2025" }],
  ["taxharness_validate", { workspace: "eval-2025" }],
  ["taxharness_filing_plan", { workspace: "eval-2025" }],
  ["taxharness_scenario_plan", { workspace: "eval-2025", scenarios: [...BENCH_SCENARIOS] }],
  ["taxharness_fill_wallet_basis", { input: WALLET_BASIS_INPUT, method: "fifo" }],
];

export const CHAIN_SCRIPT = [
  'const calc = await taxharness.call("taxharness_calculate", { workspace: "eval-2025" });',
  'const val = await taxharness.call("taxharness_validate", { workspace: "eval-2025" });',
  'const plan = await taxharness.call("taxharness_filing_plan", { workspace: "eval-2025" });',
  `const scen = await taxharness.call("taxharness_scenario_plan", { workspace: "eval-2025", scenarios: ${JSON.stringify(BENCH_SCENARIOS)} });`,
  `const wallet = await taxharness.call("taxharness_fill_wallet_basis", { input: ${JSON.stringify(WALLET_BASIS_INPUT)}, method: "fifo" });`,
  "const sf = wallet.shortfalls?.[0];",
  "return {",
  "  agiCents: calc.federal.agiCents, taxableIncomeCents: calc.federal.taxableIncomeCents,",
  "  totalTaxCents: calc.federal.totalTaxCents, totalPaymentsCents: calc.federal.totalPaymentsCents,",
  "  refundOrOwedCents: calc.federal.refundOrOwedCents, validationOk: val.ok,",
  "  validationIssues: (val.issues ?? []).length, invariants: (calc.invariants ?? []).map((i) => i.code),",
  "  warnings: (calc.warnings ?? []).map((i) => i.code), filingReadiness: plan.readinessStatus ?? calc.filingReadiness ?? null,",
  "  blockingReasons: (plan.blockingReasons ?? []).map((i) => i.code), optionCount: Array.isArray(plan.options) ? plan.options.length : 0,",
  "  scenarios: (scen.scenarios ?? []).map(({ id, agiDeltaCents, federalTaxDeltaCents, marginalEffectiveRateBps, cliffsTriggered }) => ({",
  "    id, agiDeltaCents, federalTaxDeltaCents, marginalEffectiveRateBps, cliffsTriggered,",
  "  })),",
  "  walletBasis: {",
  "    basisAddedCents: wallet.basisAddedCents, assignmentCount: wallet.assignmentCount, shortfallCount: wallet.shortfallCount,",
  "    shortfallMicroUnits: sf?.microUnits ?? 0, shortfallProceedsCents: sf?.proceedsCents ?? 0,",
  "    shortfallWallet: sf?.wallet ?? null, shortfallAssetKey: sf?.assetKey ?? null,",
  "  },",
  "};",
].join("\n");

export function computeIndependentOracle() {
  const agiCents = FIXTURE.wages + FIXTURE.interest + FIXTURE.ordDiv + FIXTURE.stGain + FIXTURE.ltGain;
  const taxableIncomeCents = agiCents - FIXTURE.stdDed2025Single;
  const preferentialCents = FIXTURE.qualDiv + FIXTURE.ltGain;
  const ordinaryCents = taxableIncomeCents - preferentialCents;
  const totalTaxCents = FIXTURE.baseTax24Single + ((ordinaryCents - FIXTURE.floor24Single) * 24) / 100 + (preferentialCents * 15) / 100;
  return {
    agiCents,
    taxableIncomeCents,
    totalTaxCents,
    totalPaymentsCents: FIXTURE.withheld,
    refundOrOwedCents: FIXTURE.withheld - totalTaxCents,
  };
}

export function computeRothScenarioOracle(amountCents: number) {
  const baseAgiCents = FIXTURE.wages + FIXTURE.interest + FIXTURE.ordDiv + FIXTURE.stGain + FIXTURE.ltGain;
  const netInvestmentIncomeCents = FIXTURE.interest + FIXTURE.ordDiv + FIXTURE.stGain + FIXTURE.ltGain;
  const ordinaryDeltaCents = Math.round((amountCents * 24) / 100 / 100) * 100;
  const niitExcessCents = Math.max(0, baseAgiCents + amountCents - FIXTURE.niitThresholdSingle);
  const niitTaxCents = Math.round((Math.min(netInvestmentIncomeCents, niitExcessCents) * 38) / 1_000 / 100) * 100;
  const federalTaxDeltaCents = ordinaryDeltaCents + niitTaxCents;
  return {
    agiDeltaCents: amountCents,
    federalTaxDeltaCents,
    marginalEffectiveRateBps: Math.round((federalTaxDeltaCents * 10_000) / amountCents),
    cliffsTriggered: niitExcessCents > 0 ? ["niit_threshold"] : [],
  };
}

export function computeScenarioPlanOracle() {
  return BENCH_SCENARIOS.map((spec) => ({ id: spec.id, ...computeRothScenarioOracle(spec.amountCents) }));
}

export function computeWalletBasisOracle() {
  const matchedDisp1Micro = Math.min(WALLET.disp1QtyMicro, WALLET.acqQtyMicro);
  const matchedDisp2Micro = Math.min(WALLET.disp2QtyMicro, WALLET.acqQtyMicro - matchedDisp1Micro);
  const shortfallMicroUnits = WALLET.disp2QtyMicro - matchedDisp2Micro;
  const disp1BasisCents = Math.round((WALLET.acqBasisCents * matchedDisp1Micro) / WALLET.acqQtyMicro);
  const disp2BasisCents = Math.round((WALLET.acqBasisCents * matchedDisp2Micro) / WALLET.acqQtyMicro);
  return {
    basisAddedCents: disp1BasisCents + disp2BasisCents,
    assignmentCount: 2,
    shortfallCount: 1,
    shortfallMicroUnits,
    shortfallProceedsCents: Math.round((WALLET.disp2ProceedsCents * shortfallMicroUnits) / WALLET.disp2QtyMicro),
    shortfallWallet: `${WALLET.broker} ****${WALLET_RAW_ACCOUNT_DIGITS.slice(-4)}`,
    shortfallAssetKey: WALLET.dti,
  };
}

export function verifyBenchOracles(
  s: {
    agiCents: number;
    taxableIncomeCents: number;
    totalTaxCents: number;
    totalPaymentsCents: number;
    refundOrOwedCents: number;
    validationOk: boolean;
    validationIssues: number;
    invariants: string[];
    blockingReasons: string[];
    filingReadiness: string | null;
    scenarios: unknown[];
    walletBasis: unknown;
  },
  calls: ReadonlyArray<{ name: string; ok: boolean }>,
  rawChainPayload: string,
) {
  const baseOracle = computeIndependentOracle();
  const scenarioOracle = computeScenarioPlanOracle();
  const walletOracle = computeWalletBasisOracle();
  const baseNums = {
    agiCents: s.agiCents,
    taxableIncomeCents: s.taxableIncomeCents,
    totalTaxCents: s.totalTaxCents,
    totalPaymentsCents: s.totalPaymentsCents,
    refundOrOwedCents: s.refundOrOwedCents,
  };
  const exactOracleMatch =
    isDeepStrictEqual(baseNums, baseOracle) &&
    s.validationOk &&
    s.validationIssues === 0 &&
    s.invariants.length === 0 &&
    s.blockingReasons.length === 0 &&
    s.filingReadiness === "ready" &&
    isDeepStrictEqual(s.scenarios, scenarioOracle) &&
    isDeepStrictEqual(s.walletBasis, walletOracle) &&
    !rawChainPayload.includes(WALLET_RAW_ACCOUNT_DIGITS) &&
    isDeepStrictEqual(
      calls,
      EXPECTED_CHAIN_CALLS.map((name) => ({ name, ok: true })),
    );
  return { exactOracleMatch, oracle: { base: baseOracle, scenarios: scenarioOracle, walletBasis: walletOracle } };
}
