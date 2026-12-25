import { esppBasisAdjustmentCents, uncodedAdjustmentIsWash } from "./core/capital-adjustments.js";
import { type LineMath, makeLineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { StateReturnResult } from "./core/state-types.js";
import { foreignTaxCapViolations } from "./guards.js";
import type { InvariantViolation } from "./results.js";
import {
  combinedExtraStatePaymentsCents,
  reconcileStateCommunityEstimatedPayments,
  reconcileStateCommunityWithholding,
  type StateFederalContext,
} from "./states/client.js";

export function verifyInvariants(input: TaxReturnInput): InvariantViolation[] {
  const violations: InvariantViolation[] = [...foreignTaxCapViolations(input)];

  for (const [index, div] of input.form1099Divs.entries()) {
    if (div.box1bQualifiedDividendsCents > div.box1aOrdinaryDividendsCents) {
      violations.push({
        code: "DIV_QUALIFIED_EXCEEDS_ORDINARY",
        message: `1099-DIV (${div.id}): Box 1b qualified dividends (${formatUsd(div.box1bQualifiedDividendsCents)}) exceed Box 1a ordinary dividends (${formatUsd(div.box1aOrdinaryDividendsCents)}).`,
        target: { group: "form1099Divs", index, field: "box1bQualifiedDividendsCents" },
      });
    }
    if (div.usTreasuryDividendCents > div.box1aOrdinaryDividendsCents) {
      violations.push({
        code: "DIV_TREASURY_EXCEEDS_ORDINARY",
        message: `1099-DIV (${div.id}): US Treasury portion exceeds Box 1a ordinary dividends.`,
        target: { group: "form1099Divs", index, field: "usTreasuryDividendCents" },
      });
    }
    if (div.section199aDividendsCents > div.box1aOrdinaryDividendsCents) {
      violations.push({
        code: "DIV_SECTION_199A_EXCEEDS_ORDINARY",
        message: `1099-DIV (${div.id}): Box 5 Section 199A dividends exceed Box 1a ordinary dividends.`,
        target: { group: "form1099Divs", index, field: "section199aDividendsCents" },
      });
    }
    const territoryExemptCents = div.usTerritoryExemptInterestDividendsCents ?? 0;
    const inStateExemptCents = div.inStateExemptInterestDividendsCents ?? 0;
    if (territoryExemptCents > div.exemptInterestDividendsCents) {
      violations.push({
        code: "DIV_TERRITORY_EXEMPT_EXCEEDS_EXEMPT",
        message: `1099-DIV (${div.id}): U.S. territory exempt-interest dividends (${formatUsd(territoryExemptCents)}) exceed Box 12 exempt-interest dividends (${formatUsd(div.exemptInterestDividendsCents)}).`,
        target: { group: "form1099Divs", index, field: "usTerritoryExemptInterestDividendsCents" },
      });
    } else if (territoryExemptCents > 0 && sumSafeCents([territoryExemptCents, inStateExemptCents]) > div.exemptInterestDividendsCents) {
      violations.push({
        code: "DIV_EXEMPT_BREAKDOWN_EXCEEDS_EXEMPT",
        message: `1099-DIV (${div.id}): Combined U.S. territory (${formatUsd(territoryExemptCents)}) and home-state (${formatUsd(inStateExemptCents)}) exempt-interest dividends exceed Box 12 exempt-interest dividends (${formatUsd(div.exemptInterestDividendsCents)}).`,
        target: { group: "form1099Divs", index, field: "inStateExemptInterestDividendsCents" },
      });
    }
  }

  for (const [index, w2] of input.w2s.entries()) {
    if (w2.box2FedWithheldCents > w2.box1WagesCents && w2.box1WagesCents > 0) {
      violations.push({
        code: "W2_FED_WITHHOLDING_EXCEEDS_WAGES",
        message: `W-2 (${w2.id}): Federal withholding exceeds Box 1 wages.`,
        target: { group: "w2s", index, field: "box2FedWithheldCents" },
      });
    }
  }

  for (const [index, lot] of input.capitalLots.entries()) {
    if (uncodedAdjustmentIsWash(lot)) continue;
    const hasW = lot.adjustmentCode?.includes("W") === true;
    if (lot.adjustmentCents !== undefined && hasW && lot.adjustmentCode !== "W") continue;
    const isCodeWAdjustment = lot.adjustmentCents !== undefined && lot.adjustmentCode === "W";
    const reportedWashCents =
      lot.adjustmentCents !== undefined && lot.adjustmentCode === "W" ? Math.max(0, lot.adjustmentCents) : lot.washSaleDisallowedCents;
    if (reportedWashCents <= 0) continue;
    const nonWashAdjustment =
      lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W" ? BigInt(lot.adjustmentCents) : BigInt(esppBasisAdjustmentCents(lot));
    const adjustedBasis = BigInt(lot.costBasisCents) - nonWashAdjustment;
    const realizedLoss = adjustedBasis > BigInt(lot.proceedsCents) ? adjustedBasis - BigInt(lot.proceedsCents) : 0n;
    if (BigInt(reportedWashCents) > realizedLoss) {
      violations.push({
        code: "WASH_SALE_EXCEEDS_LOSS",
        message: `Capital lot (${lot.id}): Wash sale disallowed (${formatUsd(reportedWashCents)}) exceeds realized loss (${formatUsd(Number(realizedLoss))}).`,
        target: { group: "capitalLots", index, field: isCodeWAdjustment ? "adjustmentCents" : "washSaleDisallowedCents" },
      });
    }
  }

  return violations;
}

export function verifyStateWithholdingInvariants(
  input: TaxReturnInput,
  state: StateReturnResult,
  stateReturns?: readonly StateReturnResult[],
  federal?: Pick<StateFederalContext, "form8958">,
  math?: Pick<LineMath, "line">,
): InvariantViolation[] {
  const violations: InvariantViolation[] = [];
  const line = math?.line ?? makeLineMath(input.roundingMode).line;
  const entries = stateReturns && stateReturns.length > 0 ? stateReturns : [state];
  for (const entry of entries) {
    if (entry.status !== "calculated" || entry.code === "none") continue;
    if (entry.withholdingCents < 0) {
      violations.push({
        code: "STATE_WITHHOLDING_NEGATIVE",
        message: `${entry.code} calculated state withholding (${formatUsd(entry.withholdingCents)}) cannot be negative.`,
      });
    }
    const stillBlocked = entry.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED");
    if (stillBlocked) continue;
    const rec = reconcileStateCommunityWithholding(input, entry.code, federal);
    if (rec.applies) {
      const conserved =
        rec.isComplete &&
        rec.hasAllocation &&
        rec.nonNegative &&
        rec.coversReported &&
        sumSafeCents([rec.taxpayerCents, rec.spouseCents]) === rec.totalCents &&
        entry.withholdingCents === line(rec.taxpayerCents);
      if (!conserved) {
        violations.push({
          code: "STATE_COMMUNITY_PROPERTY_WITHHOLDING_CONSERVATION",
          message: `${entry.code} community-property MFS state withholding failed exact-cent conservation (withholding=${entry.withholdingCents}, taxpayer=${rec.taxpayerCents}, spouse=${rec.spouseCents}, total=${rec.totalCents}).`,
        });
      }
    }
    const estRec = reconcileStateCommunityEstimatedPayments(input, entry.code, federal);
    if (estRec.applies) {
      const extraCents = combinedExtraStatePaymentsCents(input, entry.code);
      const estConserved =
        estRec.isComplete &&
        estRec.hasAllocation &&
        estRec.nonNegative &&
        estRec.coversReported &&
        sumSafeCents([estRec.taxpayerCents, estRec.spouseCents]) === estRec.totalCents &&
        entry.estimatedPaymentsCents === line(sumSafeCents([estRec.taxpayerCents, extraCents]));
      if (!estConserved) {
        violations.push({
          code: "STATE_COMMUNITY_PROPERTY_ESTIMATED_PAYMENTS_CONSERVATION",
          message: `${entry.code} community-property MFS state estimated payments failed exact-cent conservation (estimatedPayments=${entry.estimatedPaymentsCents}, taxpayer=${estRec.taxpayerCents}, spouse=${estRec.spouseCents}, total=${estRec.totalCents}).`,
        });
      }
    }
  }
  return violations;
}
