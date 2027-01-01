import { buildCapitalLotContext, computeWashSaleEligibleIds, unsoldParsedBuys } from "../../src/tax/capital-lot-context.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { assignWalletBasis, isMissingBasisDisposal } from "../../src/tax/crypto-1099da-lots.ts";
import { reconcileForm1099DA } from "../../src/tax/form-1099-da-reconcile.ts";
import { calculateHomeSaleExclusion } from "../../src/tax/home-sale-exclusion.ts";
import { applyOpportunityZones, opportunityZoneDeadlineWarnings } from "../../src/tax/opportunity-zones.ts";
import { applyQsbsToLots } from "../../src/tax/qsbs.ts";
import { walletMatcher } from "../../src/tax/wallet-account-alignment.ts";
import { run as scheduleDNetting } from "./schedule_d_sync.js";
import { run as washRollover } from "./wash_rollover_sync.js";

function usdCents(message) {
  return [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)].map(([, d, c]) => Number(`${d.replaceAll(",", "")}${c}`));
}

function present(row) {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
}

function toLot(lot, index, source) {
  return {
    id: `lot-${index}`,
    source,
    broker: "Broker",
    description: "Lot",
    term: source === "crypto" ? "short" : "long",
    covered: true,
    washSaleDisallowedCents: 0,
    ...present(lot),
  };
}

const toAcquisition = (row) => ({ broker: "Broker", description: "Lot", ...present(row) });

function evalQsbs(c) {
  const lots = c.lots.map((lot, index) => toLot(lot, index, "1099-b"));
  const { lots: adjusted, summary, warnings } = applyQsbsToLots(lots, c.status, c.taxYear, makeLineMath(c.mode));
  return {
    warningCodes: warnings.map((warning) => warning.code),
    lots: adjusted.map((lot) => ({ adjustmentCents: lot.adjustmentCents ?? null, adjustmentCode: lot.adjustmentCode ?? null })),
    summary: summary ?? null,
  };
}

const HOME_SALE_DEFAULTS = {
  sellingExpensesCents: 0,
  unrecapturedSection1250GainCents: 0,
  priorExclusionWithinTwoYears: false,
  spousePriorExclusionWithinTwoYears: false,
  partialExclusionReason: "none",
  soldWithinTwoYearsOfSpouseDeath: false,
  survivingSpouseMetJointRequirementsBeforeDeath: false,
  incapableOfSelfCareInLicensedFacility: false,
  careFacilityMonths: 0,
  spouseIncapableOfSelfCareInLicensedFacility: false,
  spouseCareFacilityMonths: 0,
  nonqualifiedUseDays: 0,
};

function evalHomeSale(c) {
  const surviving = c.status === "qss";
  const params = taxParamsFor(2025, surviving ? "mfj" : c.status, surviving);
  const sale = c.sale ? { ...HOME_SALE_DEFAULTS, ...present(c.sale) } : undefined;
  const evaluation = calculateHomeSaleExclusion(sale, params, makeLineMath(c.mode));
  return {
    result: evaluation?.result ?? null,
    warnings: (evaluation?.warnings ?? []).map((w) => ({ code: w.code, cents: usdCents(w.message)[0] ?? -1 })),
  };
}

const OZ_LOT_KEYS = [
  "id",
  "description",
  "term",
  "proceedsCents",
  "costBasisCents",
  "adjustmentCents",
  "adjustmentCode",
  "dateAcquired",
  "owner",
  "covered",
  "reportedOn1099B",
  "washSaleDisallowedCents",
];

function ozWarning(w) {
  const cents = usdCents(w.message);
  const missing = /missing valid (.*?)\. The Form 8949/.exec(w.message)?.[1];
  return {
    code: w.code,
    ...(cents.length > 0 ? { cents } : {}),
    ...(missing !== undefined ? { missing } : {}),
    ...(w.code === "QOF_INCLUSION_REPORT_ON_8949" ? { matched: w.message.includes("matched to existing Form 8949") } : {}),
    ...(w.target ? { target: w.target.section } : {}),
  };
}

const project = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));

function evalOpportunityZones(c) {
  const lots = c.lots.map((lot, index) => toLot(lot, index, "1099-b"));
  const oz = c.oz
    ? { beginningHoldings: [], currentYearDeferrals: [], inclusionEvents: [], endingHoldings: [], ...c.oz }
    : undefined;
  const out = applyOpportunityZones(lots, oz, makeLineMath(c.mode), c.taxYear);
  return {
    lots: out.lots.map((lot) => project(lot, OZ_LOT_KEYS)),
    result: out.result ?? null,
    warnings: out.warnings.map(ozWarning),
    deadline: opportunityZoneDeadlineWarnings(out.result, c.taxYear).map(ozWarning),
  };
}

function evalReconcile(c) {
  return reconcileForm1099DA(c.lots.map((lot, index) => toLot(lot, index, "crypto")));
}

const PARSED_KEYS = ["acquiredDay", "units", "accountKey", "ledgerAccountKey", "securityKey", "isIra", "identified"];

function evalLotContext(c) {
  const lots = c.lots.map((lot, index) => toLot(lot, index, "1099-b"));
  const context = c.acquisitions ? buildCapitalLotContext(lots, c.acquisitions.map(toAcquisition)) : buildCapitalLotContext(lots);
  const groups = context.securityGroups;
  return {
    lots: context.lots.map((row) => ({ id: row.lot.id, ...project(row, [...PARSED_KEYS, "soldDay", "index"]) })),
    acquisitions: context.acquisitions.map((row) => ({ id: row.acquisition.id, ...project(row, PARSED_KEYS) })),
    lotIndexById: Object.fromEntries(context.lotIndexById),
    singleAccount: context.singleAccount,
    singleLedgerAccount: context.singleLedgerAccount,
    hasCryptoLots: context.hasCryptoLots,
    groups: Object.fromEntries(
      [...groups].map(([key, group]) => [
        key,
        { ...group, lots: group.lots.map((row) => row.lot.id), acquisitions: group.acquisitions.map((row) => row.acquisition.id) },
      ]),
    ),
    groupsAreCached: context.securityGroups === groups,
    unsold: unsoldParsedBuys(context.lots, context.acquisitions).map((row) => ({
      id: row.acquisition.id,
      units: row.units ?? null,
      quantityUnits: row.acquisition.quantity === undefined ? null : Math.round(row.acquisition.quantity * 1_000_000),
    })),
    eligible: [...computeWashSaleEligibleIds(context)],
  };
}

const WALLET_LOT_KEYS = [
  "id",
  "proceedsCents",
  "costBasisCents",
  "dateAcquired",
  "term",
  "basisAcquisitionId",
  "quantity",
  "adjustmentCents",
  "washSaleDisallowedCents",
  "esppOrdinaryIncomeCents",
  "washBasisAdjustmentCents",
  "basisReductionCents",
  "box4FedWithheldCents",
  "state",
  "box16StateWithholdingCents",
];

function stableInsertionSort(rows, compare) {
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    let j = i;
    for (; j > 0 && compare(rows[j - 1], row) > 0; j--) rows[j] = rows[j - 1];
    rows[j] = row;
  }
  return rows;
}

function underInsertionSort(evaluate) {
  const native = Object.getOwnPropertyDescriptor(Array.prototype, "sort");
  Object.defineProperty(Array.prototype, "sort", {
    ...native,
    value(compare) {
      return compare ? stableInsertionSort(this, compare) : native.value.call(this);
    },
  });
  try {
    return evaluate();
  } finally {
    Object.defineProperty(Array.prototype, "sort", native);
  }
}

function replayWalletBasis(c) {
  const row = projectWalletBasis(c);
  const resorted = underInsertionSort(() => projectWalletBasis(c));
  return { ...row, sortAlgorithmIndependent: JSON.stringify(row) === JSON.stringify(resorted) };
}

function projectWalletBasis(c) {
  const lots = c.lots.map((lot, index) => toLot(lot, index, "crypto"));
  const acquisitions = (c.acquisitions ?? []).map(toAcquisition);
  const walletOf = c.maskedWallets ? walletMatcher(lots, acquisitions) : undefined;
  const out = assignWalletBasis(lots, acquisitions, c.options ?? {}, walletOf);
  return {
    ...out,
    missingBasis: lots.map(isMissingBasisDisposal),
    lots: out.lots.map((lot) => project(lot, WALLET_LOT_KEYS)),
  };
}

const EVALUATORS = {
  qsbsExclusion: evalQsbs,
  homeSaleExclusion: evalHomeSale,
  opportunityZones: evalOpportunityZones,
  form1099DaReconcile: evalReconcile,
  capitalLotContext: evalLotContext,
  walletBasis: replayWalletBasis,
  scheduleDNetting,
  washRollover,
};

export function runCapitalAssetsSync(extraForms) {
  return Object.fromEntries(Object.entries(EVALUATORS).map(([key, evaluate]) => [key, (extraForms[key] ?? []).map(evaluate)]));
}
