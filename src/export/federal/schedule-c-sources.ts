import { withLinkedNecReceipts } from "../../tax/core/info-return-totals.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { summarizeNecAndMisc } from "../../tax/core/self-employment.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { resolveScheduleCBusinessForYear, soleBusinessNecReceipts } from "../../tax/index.js";
import { returnParams } from "./supporting-kit.js";

export function scheduleCExportSources(rawInput: TaxReturnInput, { federal }: TaxCalculationResult) {
  const input = withLinkedNecReceipts(rawInput);
  const params = returnParams(input);
  const math = makeLineMath(federal.roundingMode);
  const included = (input.scheduleCBusinesses ?? []).filter((b) => params.includesSpouseWages || b.owner !== "spouse");
  const paired = soleBusinessNecReceipts(included, input, math);
  const necMisc = summarizeNecAndMisc(
    paired.size ? { ...input, form1099Necs: input.form1099Necs.filter((f) => !paired.has(f.owner)) } : input,
    params,
    math,
  );
  const office = federal.individualBreaks?.form8829;
  const adjustments = (owner: "primary" | "spouse") => ({
    depreciationCents:
      owner === "primary"
        ? (federal.form4562?.primaryScheduleCDepreciationCents ?? 0)
        : (federal.form4562?.spouseScheduleCDepreciationCents ?? 0),
    homeOfficeCents: office?.owner === owner ? office.deductionCents : 0,
    area: office?.owner === owner && office.method === "simplified" ? input.homeOffice : undefined,
  });
  const businesses = included.map((biz, index) => {
    const { owner } = biz;
    const receipts = paired.get(owner);
    const resolved =
      (receipts === undefined ? federal.scheduleCBreaks?.businesses[index] : undefined) ??
      resolveScheduleCBusinessForYear(
        receipts === undefined ? biz : { ...biz, grossReceiptsCents: receipts },
        input.taxYear,
        math,
        index,
        input.scheduleEProperties,
      );
    const hasScalar = owner === "primary" ? necMisc.primaryHasScalarActivity : necMisc.spouseHasScalarActivity;
    const extra = !hasScalar && included.findIndex((b) => b.owner === owner) === index ? adjustments(owner) : undefined;
    const oilGas = federal.oilGasBreaks?.properties.find((p) => p.source === "schedule_c" && p.businessIndex === index);
    const oilGasDepletionCents = oilGas?.allowedDepletionCents ?? 0;
    const oilGasIdcCents = oilGas?.idcDeductionCents ?? 0;
    const extraDepCents = extra?.depreciationCents ?? 0;
    const calc = resolved.amounts;
    const totalExpensesCents = sumSafeCents([calc.totalExpensesCents, extraDepCents, oilGasDepletionCents, oilGasIdcCents]);
    const tentativeProfitCents = sumSafeCents([calc.grossIncomeCents, -totalExpensesCents]);
    const homeOfficeCents = sumSafeCents([calc.homeOfficeCents, extra?.homeOfficeCents ?? 0]);
    const netProfitCents = sumSafeCents([tentativeProfitCents, -homeOfficeCents]);
    return {
      biz,
      resolved,
      paired: receipts !== undefined,
      area: extra?.area,
      oilGasDepletionCents,
      oilGasIdcCents,
      extraDepCents,
      totalExpensesCents,
      tentativeProfitCents,
      homeOfficeCents,
      netProfitCents,
    };
  });
  return { params, math, necMisc, businesses, adjustments };
}

export type ItemizedScheduleC = ReturnType<typeof scheduleCExportSources>["businesses"][number];
