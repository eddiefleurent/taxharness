import { rollForwardFromFiledPacket } from "../../src/tax/prior-packet-rollover.ts";
import { applyWashSaleRollover } from "../../src/tax/wash-sale-rollover.ts";

const REPLACEMENT_DATE = "2024-12-01";

const BROKER_FIELDS = {
  wash: { washSaleDisallowedCents: 100 },
  wash1: { washSaleDisallowedCents: 1 },
  code: { adjustmentCode: "B" },
  codeW: { adjustmentCode: "W" },
  adjustment: { adjustmentCents: 0 },
  basis: { washBasisAdjustmentCents: 1 },
};

function saleLot(index, units, broker, dateAcquired = REPLACEMENT_DATE, dateSold = `2025-0${index + 2}-01`, term = "short") {
  const adjusted = broker === true ? BROKER_FIELDS.wash : broker ? BROKER_FIELDS[broker] : {};
  return {
    id: `sale-${index + 1}`, source: "1099-b", broker: "Fidelity", accountId: "B-2", description: "ACME", symbol: "ACME",
    quantity: units / 1_000_000, term, covered: true, dateAcquired, dateSold,
    proceedsCents: 1_000_000, costBasisCents: 900_000, washSaleDisallowedCents: 0, ...adjusted,
  };
}

function deferred(basis, whole, extra = {}) {
  return {
    acquisitionId: "acq-1", lossLotId: "loss-1", securityKey: "ACME", microShares: whole, basisAdjustmentCents: basis,
    tackedAcquiredDate: "2024-01-15", replacementAcquiredDate: REPLACEMENT_DATE, ...extra,
  };
}

function washSaleRollover(c) {
  if (c.kind === "term") {
    const entry = deferred(10_000, 1_000_000, { tackedAcquiredDate: c.tacked, replacementAcquiredDate: "2025-01-02" });
    const out = applyWashSaleRollover([saleLot(0, 1_000_000, false, "2025-01-02", c.sold, c.lotTerm)], [entry]);
    return { term: out.applied[0]?.term ?? "unmatched" };
  }
  if (c.kind === "missing_date") {
    const entry = deferred(c.basisCents, c.wholeMicro, { replacementAcquiredDate: undefined });
    const out = applyWashSaleRollover([saleLot(0, c.wholeMicro, false)], [entry]);
    return {
      applied: out.applied.map((a) => a.basisAdjustmentCents),
      heldMissing: out.held.filter((h) => h.reason === "missing_replacement_date").length,
      remainingCents: out.remainingDeferredBasisCents,
      remainingMicro: out.remaining[0]?.microShares ?? 0,
    };
  }
  const lots = c.sales.map((s, i) => ({
    ...saleLot(i, s.units, s.broker),
    ...(s.acq ? { basisAcquisitionId: s.acq === "same" ? "acq-1" : "acq-other" } : {}),
  }));
  const out = applyWashSaleRollover(lots, [deferred(c.basisCents, c.wholeMicro)]);
  return {
    applied: out.applied.map((a) => a.basisAdjustmentCents),
    held: out.held.filter((h) => h.reason === "broker_adjusted").map((h) => h.entry.basisAdjustmentCents),
    remainingCents: out.remainingDeferredBasisCents,
    remainingMicro: out.remaining[0]?.microShares ?? 0,
  };
}

function packet(target, carryovers) {
  return { taxYear: target - 1, confirmed: true, lines: [], warnings: [], carryovers };
}

const LEDGER_FIELDS = [
  "shortTermLossCarryforwardCents",
  "longTermLossCarryforwardCents",
  "qbiLossCarryforwardCents",
  "qbiSstbLossCarryforwardCents",
  "amtCreditCarryforwardCents",
  "primaryIraBasisCents",
  "passiveLossCarryforwardCents",
];

const hasWarning = (out, text) => out.warnings.some((w) => w.includes(text));

function priorPacketRollover(c) {
  if (c.kind === "ftc" || c.kind === "charity") {
    const vintage =
      c.kind === "ftc"
        ? { foreignTaxCreditVintages: [{ basket: c.basket, originYear: c.originYear, amountCents: 10_000 }] }
        : { charitableVintages: [{ kind: c.charityKind, originYear: c.originYear, amountCents: 10_000 }] };
    const out = rollForwardFromFiledPacket(packet(c.target, vintage), c.target);
    return {
      kinds: out.carryoverLedger.entries.filter((row) => row.originYear === c.originYear).map((row) => row.kind),
      expiredWarning: hasWarning(out, "were left out"),
    };
  }
  if (c.kind === "harbor" || c.kind === "harbor_partial") {
    const harbor = { priorYearTaxCents: c.taxCents, priorYearAgiCents: c.agiCents, priorYearFilingStatus: c.status };
    const out = rollForwardFromFiledPacket(packet(c.target, { safeHarbor: harbor }), c.target);
    const form = out.nextInput.form2210;
    const h = out.safeHarbor;
    return {
      safeHarborPresent: h !== undefined,
      hydratedTaxCents: form?.priorYearTaxCents ?? null,
      hydratedAgiCents: form?.priorYearAgiCents ?? null,
      hydratedStatus: form?.priorYearFilingStatus ?? null,
      percent: h?.percentOfPriorYearTax ?? null,
      requiredCents: h?.requiredAnnualPaymentCents ?? null,
      thresholdCents: h?.highIncomeThresholdCents ?? null,
    };
  }
  const carry = Object.fromEntries(LEDGER_FIELDS.map((field, i) => [field, c.amounts[i]]));
  const spouse = c.spouseIra === null ? {} : { spouseIraBasisCents: c.spouseIra };
  const extract = { ...carry, nolPre2018CarryforwardCents: c.nolPre, nolPost2017CarryforwardCents: c.nolPost, ...spouse };
  const out = rollForwardFromFiledPacket(packet(c.target, extract), c.target, { taxYear: c.target, filingStatus: c.status });
  const rows = out.carryoverLedger.entries;
  return {
    ledgerTotalCents: rows.reduce((total, row) => total + row.amountCents, 0),
    spouseIraCents: rows.filter((row) => row.kind === "spouseIra").reduce((total, row) => total + row.amountCents, 0),
    rowCount: rows.length,
    spouseDropped: hasWarning(out, "applies only to a joint return"),
    passiveWarning: hasWarning(out, "Form 8582"),
    washWarning: hasWarning(out, "wash-sale"),
  };
}

export function runRollover(extraForms) {
  return {
    washSaleRollover: (extraForms.washSaleRollover ?? []).map(washSaleRollover),
    priorPacketRollover: (extraForms.priorPacketRollover ?? []).map(priorPacketRollover),
  };
}
