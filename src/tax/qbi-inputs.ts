import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { QbiTradeInput, TaxReturnInput } from "./core/schemas.js";

export interface QbiInputs {
  taxableIncomeBeforeQbiCents: number;
  netCapitalGainCents: number;
  scheduleCNetProfitCents: number;
  scheduleFNetProfitCents?: number;
  deductibleHalfSeTaxCents: number;
  seRetirementDeductionCents?: number;
  seRetirementOwner?: "primary" | "spouse" | undefined;
  seRetirementBusinessId?: string | undefined;
  businessDeductions?: import("./se-benefits.js").SeRetirementResult["businessDeductions"];
  seHealthInsuranceDeductionCents?: number;
  seHealthInsuranceOwner?: "primary" | "spouse" | undefined;
  section199aDividendsCents: number;
  extractedW2WagesCents?: number;
  extractedUbiaCents?: number;
}

export function extractQbiWagesAndUbia(
  input: Pick<TaxReturnInput, "scheduleCBusinesses" | "k1s">,
  params: Pick<ReturnTaxParams, "includesSpouseWages">,
  { line }: Pick<LineMath, "line">,
): { w2WagesCents: number; ubiaCents: number } {
  const businesses = (input.scheduleCBusinesses ?? []).filter((b) => params.includesSpouseWages || b.owner !== "spouse");
  const k1s = input.k1s ?? [];
  const w2WagesCents = sumSafeCents([...businesses.map((b) => line(b.wagesCents)), ...k1s.map((k) => line(k.qbiW2WagesCents))]);
  const ubiaCents = sumSafeCents([...businesses.map((b) => line(b.ubiaCents)), ...k1s.map((k) => line(k.qbiUbiaCents))]);
  return { w2WagesCents, ubiaCents };
}

export function resolveTradeW2AndUbia(
  trade: QbiTradeInput,
  input: Pick<TaxReturnInput, "scheduleCBusinesses" | "k1s">,
  params: Pick<ReturnTaxParams, "includesSpouseWages">,
  { line }: Pick<LineMath, "line">,
): { w2WagesCents: number; ubiaCents: number } {
  let w2WagesCents = line(trade.w2WagesCents);
  let ubiaCents = line(trade.ubiaCents);
  const key = trade.sourceId ?? trade.id;
  if (!key || (w2WagesCents > 0 && ubiaCents > 0)) return { w2WagesCents, ubiaCents };
  const business = (input.scheduleCBusinesses ?? []).find((b) => b.id === key && (params.includesSpouseWages || b.owner !== "spouse"));
  if (business) {
    if (w2WagesCents === 0) w2WagesCents = line(business.wagesCents);
    if (ubiaCents === 0) ubiaCents = line(business.ubiaCents);
    return { w2WagesCents, ubiaCents };
  }
  const k1 = (input.k1s ?? []).find((k) => k.id === key);
  if (k1) {
    if (w2WagesCents === 0) w2WagesCents = line(k1.qbiW2WagesCents);
    if (ubiaCents === 0) ubiaCents = line(k1.qbiUbiaCents);
  }
  return { w2WagesCents, ubiaCents };
}
