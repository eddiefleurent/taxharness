import type { ScheduleCBusinessProfit } from "./business-investor-breaks.js";
import type { EngineWarning } from "./core/engine-warning.js";
import { resolvedObbbOvertimeCents } from "./core/info-return-totals.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import type { TaxReturnInput, W2 } from "./core/schemas.js";

type StatutoryW2Like = {
  owner?: "primary" | "spouse";
  box1WagesCents: number;
  box5MedicareWagesCents?: number;
  box16StateWagesCents?: number;
  box13?: { statutoryEmployee?: boolean };
};

type StatutoryBizLike = { owner?: "primary" | "spouse"; statutoryEmployee?: boolean; grossReceiptsCents?: number };

type StatutoryNormalizeInput<TW2 extends StatutoryW2Like = StatutoryW2Like> = {
  w2s?: readonly TW2[];
  scheduleCBusinesses?: readonly StatutoryBizLike[];
};

function ownerStatutoryW2TotalCents(w2s: readonly StatutoryW2Like[], owner: "primary" | "spouse"): number {
  return sumSafeCents(
    w2s
      .filter((w) => (w.owner ?? "primary") === owner && w.box13?.statutoryEmployee === true && w.box1WagesCents > 0)
      .map((w) => w.box1WagesCents),
  );
}

function ownerStatutoryBizReceiptsCents(input: StatutoryNormalizeInput, owner: "primary" | "spouse"): number {
  return sumSafeCents(
    (input.scheduleCBusinesses ?? [])
      .filter((b) => (b.owner ?? "primary") === owner && b.statutoryEmployee === true)
      .map((b) => b.grossReceiptsCents ?? 0),
  );
}

function isOwnerStatutoryW2Covered(input: StatutoryNormalizeInput, owner: "primary" | "spouse"): boolean {
  const w2Total = ownerStatutoryW2TotalCents(input.w2s ?? [], owner);
  return w2Total > 0 && ownerStatutoryBizReceiptsCents(input, owner) >= w2Total;
}

export function normalizeStatutoryEmployeeW2s<T extends StatutoryNormalizeInput>(input: T, includesSpouse: boolean): T {
  const primaryCovered = isOwnerStatutoryW2Covered(input, "primary");
  const spouseCovered = includesSpouse && isOwnerStatutoryW2Covered(input, "spouse");
  if (!primaryCovered && !spouseCovered) return input;
  return {
    ...input,
    w2s: (input.w2s ?? []).map((w) => {
      if (w.box13?.statutoryEmployee !== true || w.box1WagesCents <= 0) return w;
      const covered = w.owner === "spouse" ? spouseCovered : primaryCovered;
      if (!covered) return w;
      return { ...w, box1WagesCents: 0, box5MedicareWagesCents: w.box5MedicareWagesCents ?? w.box1WagesCents, box16StateWagesCents: 0 };
    }),
  };
}

function statutoryEmployeeWarnings(input: TaxReturnInput, includedW2s: readonly W2[], includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const owners: Array<"primary" | "spouse"> = includesSpouse ? ["primary", "spouse"] : ["primary"];
  for (const owner of owners) {
    const w2Total = ownerStatutoryW2TotalCents(includedW2s, owner);
    if (w2Total <= 0) continue;
    const bizReceipts = ownerStatutoryBizReceiptsCents(input, owner);
    if (bizReceipts >= w2Total) continue;
    const index = input.w2s.findIndex((w) => w.owner === owner && w.box13?.statutoryEmployee === true && w.box1WagesCents > 0);
    warnings.push({
      code: "STATUTORY_EMPLOYEE_SCHEDULE_C_REQUIRED",
      message: `${owner === "primary" ? "Primary" : "Spouse"} W-2 Box 13 Statutory employee wages (${formatUsd(w2Total)}) belong on Schedule C rather than Form 1040 Line 1a. Add a scheduleCBusinesses entry for the same owner with statutoryEmployee: true and grossReceiptsCents covering ${formatUsd(w2Total)}.`,
      target: index >= 0 ? { group: "w2s", index } : { section: "review-group-w2s" },
    });
  }
  return warnings;
}

export function businessLossLimitationWarnings(
  input: TaxReturnInput,
  scheduleCBusinessProfits: readonly ScheduleCBusinessProfit[],
  scheduleFNetProfitCents: number,
  includesSpouse: boolean,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const includedBusinesses = (input.scheduleCBusinesses ?? []).filter((b) => includesSpouse || b.owner !== "spouse");
  includedBusinesses.forEach((biz, i) => {
    const netCents = scheduleCBusinessProfits[i]?.profitCents ?? 0;
    if (netCents >= 0) return;
    if (biz.materialParticipation && biz.allInvestmentAtRisk) return;
    const reasons: string[] = [];
    if (!biz.materialParticipation) reasons.push("materialParticipation is false (Form 8582 passive loss rules)");
    if (!biz.allInvestmentAtRisk) reasons.push("allInvestmentAtRisk is false (Form 6198 at-risk rules)");
    warnings.push({
      code: "BUSINESS_LOSS_LIMITATION_REQUIRED",
      message: `Schedule C business "${biz.businessName ?? biz.id ?? `#${i + 1}`}" has a net loss (${formatUsd(netCents)}) while ${reasons.join(" and ")}. TaxHarness does not apply Form 8582/6198 loss limitations to Schedule C losses; compute the allowed loss before filing.`,
      target: { section: "review-section-business-rentals" },
    });
  });
  const farm = input.scheduleF;
  if (farm && (includesSpouse || farm.owner !== "spouse") && scheduleFNetProfitCents < 0) {
    if (!farm.materialParticipation || !farm.allInvestmentAtRisk) {
      const reasons: string[] = [];
      if (!farm.materialParticipation) reasons.push("materialParticipation is false (Form 8582 passive loss rules)");
      if (!farm.allInvestmentAtRisk) reasons.push("allInvestmentAtRisk is false (Form 6198 at-risk rules)");
      warnings.push({
        code: "BUSINESS_LOSS_LIMITATION_REQUIRED",
        message: `Schedule F reports a net farm loss (${formatUsd(scheduleFNetProfitCents)}) while ${reasons.join(" and ")}. TaxHarness does not apply Form 8582/6198 loss limitations to Schedule F losses; compute the allowed loss before filing.`,
        target: { section: "review-section-tech" },
      });
    }
  }
  return warnings;
}

function scheduleCPhoneLineWarnings(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  (input.scheduleCBusinesses ?? []).forEach((biz, index) => {
    if (!includesSpouse && biz.owner === "spouse") return;
    const phone = biz.phoneInternet;
    if (!phone || phone.isSecondDedicatedLine) return;
    if (phone.phoneAnnualCents <= 0 || phone.phoneBusinessUsePercent <= 0) return;
    warnings.push({
      code: "SCHEDULE_C_PHONE_FIRST_LINE_REVIEW",
      message: `Schedule C business "${biz.businessName ?? biz.id ?? `#${index + 1}`}" deducts phone expenses with isSecondDedicatedLine set to false. Under IRC section 262(b), only the base rate of the first residential landline is nondeductible (cell phone, internet, and additional business charges are deductible); confirm the deduction excludes any first-landline base rate.`,
      target: { section: "review-section-tech" },
    });
  });
  return warnings;
}

function obbbOvertimeConsistencyWarnings(input: TaxReturnInput, includedW2s: readonly W2[], includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const obbb = input.obbbDeductions;
  const hasSplit =
    obbb?.primaryQualifiedOvertimeCents !== undefined || (includesSpouse && obbb?.spouseQualifiedOvertimeCents !== undefined);
  const splitSum = sumSafeCents([obbb?.primaryQualifiedOvertimeCents ?? 0, includesSpouse ? (obbb?.spouseQualifiedOvertimeCents ?? 0) : 0]);
  const total = obbb?.qualifiedOvertimeCents ?? 0;
  if (hasSplit && total > 0 && total !== splitSum) {
    warnings.push({
      code: "OBBB_OVERTIME_CONFLICT",
      message: `obbbDeductions.qualifiedOvertimeCents (${formatUsd(total)}) disagrees with the per-spouse sum (${formatUsd(splitSum)}). Reconcile them so the total equals the per-spouse sum, or leave qualifiedOvertimeCents at 0 to use the per-spouse amounts.`,
      target: { section: "review-section-obbb" },
    });
  }
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const otAllowed = params.federal.obbbDeductions?.[params.filingStatus]?.overtime.ok === true;
  const w2OvertimeSum = sumSafeCents(includedW2s.map((w) => w.qualifiedOvertimeCents ?? 0));
  if (otAllowed && w2OvertimeSum > 0 && resolvedObbbOvertimeCents(obbb, includesSpouse) === 0) {
    warnings.push({
      code: "OBBB_OVERTIME_CONFLICT",
      message: `W-2 qualifiedOvertimeCents (${formatUsd(w2OvertimeSum)}) is entered without a federal claim in obbbDeductions. Enter the qualifying FLSA overtime premium in obbbDeductions.qualifiedOvertimeCents (or primaryQualifiedOvertimeCents) if claiming Schedule 1-A Part III, or clear w2.qualifiedOvertimeCents.`,
      target: { section: "review-section-obbb" },
    });
  }
  return warnings;
}

export function businessConsistencyWarnings(input: TaxReturnInput, includedW2s: readonly W2[], includesSpouse: boolean): EngineWarning[] {
  return [
    ...statutoryEmployeeWarnings(input, includedW2s, includesSpouse),
    ...scheduleCPhoneLineWarnings(input, includesSpouse),
    ...obbbOvertimeConsistencyWarnings(input, includedW2s, includesSpouse),
  ];
}
