import type { CapitalLossSpecialResult } from "./capital-loss-special.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { computeScheduleCBusinessAmounts, isScheduleERoyaltyProperty, type TaxReturnInput } from "./core/schemas.js";
import { calculateForm461, type Form461Evaluation } from "./form-461.js";
import { calculateForm982, type Form982Result } from "./form-982.js";
import { calculateForm6781, type Form6781Result } from "./form-6781.js";
import type { NolCarryforwardResult } from "./nol-carryforward.js";
import { calculateOilGasBreaks, type OilGasBreaksResult, type OilGasPropertyResult, oilGasIdcDeductionCents } from "./oil-gas-breaks.js";
import type { OpportunityZoneResult } from "./opportunity-zones.js";
import { type ScheduleCBreaksSummary, summarizeScheduleCBreaks } from "./schedule-c-breaks.js";
import type { Section1045SummaryResult } from "./section-1045.js";
import { calculateSection1244, type Section1244Result } from "./section-1244.js";
import type { TraderMtmResult } from "./trader-mtm.js";

export interface ScheduleCBusinessProfit {
  sepContributionCents?: number;
  id?: string;
  businessName?: string;
  owner: "primary" | "spouse";
  profitCents: number;
  statutoryEmployee?: boolean;
  isTraderBusiness?: boolean;
}

function seEligibleOwnerScheduleCProfitCents(
  owner: "primary" | "spouse",
  ownerScheduleCProfitCents: number,
  businesses: readonly ScheduleCBusinessProfit[],
  hasScalarActivity: boolean,
  hasStandaloneNonpassiveOilGas: boolean,
): number {
  const ownerBusinesses = businesses.filter((b) => b.owner === owner);
  const exemptCents = sumSafeCents(ownerBusinesses.filter((b) => b.statutoryEmployee || b.isTraderBusiness).map((b) => b.profitCents));
  if (exemptCents === 0 && !ownerBusinesses.some((b) => b.statutoryEmployee || b.isTraderBusiness)) {
    return ownerScheduleCProfitCents;
  }
  const hasTaxableSeBusiness = ownerBusinesses.some((b) => !b.statutoryEmployee && !b.isTraderBusiness);
  if (!hasTaxableSeBusiness && !hasScalarActivity && !hasStandaloneNonpassiveOilGas) return 0;
  return sumSafeCents([ownerScheduleCProfitCents, -exemptCents]);
}

export function seEligibleScheduleCProfits(
  primarySeProfitCents: number,
  spouseSeProfitCents: number,
  biSources: Pick<BusinessInvestorSourcesEval, "scheduleCBusinessProfits" | "oilGasBreaks">,
  necMisc: { primaryHasScalarActivity: boolean; spouseHasScalarActivity: boolean },
): [number, number] {
  const hasOg = Boolean(biSources.oilGasBreaks?.properties.some((p) => p.source === "standalone" && p.nonpassiveWorkingInterest));
  return [
    seEligibleOwnerScheduleCProfitCents(
      "primary",
      primarySeProfitCents,
      biSources.scheduleCBusinessProfits,
      necMisc.primaryHasScalarActivity,
      hasOg,
    ),
    seEligibleOwnerScheduleCProfitCents(
      "spouse",
      spouseSeProfitCents,
      biSources.scheduleCBusinessProfits,
      necMisc.spouseHasScalarActivity,
      false,
    ),
  ];
}

function onlyNonExemptIndex(profits: readonly ScheduleCBusinessProfit[], owner: "primary" | "spouse"): number {
  const indexes = profits.flatMap((b, i) => (b.owner === owner && !b.statutoryEmployee && !b.isTraderBusiness ? [i] : []));
  return indexes.length === 1 ? (indexes[0] ?? -1) : -1;
}

export function applySingleBusinessScheduleCAdjustments(
  profits: readonly ScheduleCBusinessProfit[],
  primarySeProfitCents: number,
  spouseSeProfitCents: number,
  dep: { primaryScheduleCDepreciationCents: number; spouseScheduleCDepreciationCents: number } | undefined,
  form8829: { owner: "primary" | "spouse"; deductionCents: number } | undefined,
): ScheduleCBusinessProfit[] {
  const adjusted = [...profits];
  const owners = [
    { owner: "primary", seProfitCents: primarySeProfitCents, depreciationCents: dep?.primaryScheduleCDepreciationCents ?? 0 },
    { owner: "spouse", seProfitCents: spouseSeProfitCents, depreciationCents: dep?.spouseScheduleCDepreciationCents ?? 0 },
  ] as const;
  for (const { owner, seProfitCents, depreciationCents } of owners) {
    const index = onlyNonExemptIndex(profits, owner);
    const biz = profits[index];
    if (!biz) continue;
    const homeCents = form8829?.owner === owner ? form8829.deductionCents : 0;
    const profitCents = sumSafeCents([biz.profitCents, -depreciationCents, -homeCents]);
    if (profitCents === seProfitCents) adjusted[index] = { ...biz, profitCents };
  }
  return adjusted;
}

export function soleBusinessNecReceipts(
  businesses: NonNullable<TaxReturnInput["scheduleCBusinesses"]>,
  input: TaxReturnInput,
  math: LineMath,
): Map<"primary" | "spouse", number> {
  const receipts = new Map<"primary" | "spouse", number>();
  for (const owner of ["primary", "spouse"] as const) {
    const owned = businesses.filter((b) => b.owner === owner);
    const biz = owned[0];
    if (owned.length !== 1 || !biz || biz.statutoryEmployee || biz.isTraderBusiness || biz.grossReceiptsCents !== 0) continue;
    const necCents = math.line(
      sumSafeCents(input.form1099Necs.filter((f) => f.owner === owner).map((f) => f.box1NonemployeeCompensationCents)),
    );
    if (necCents > 0) receipts.set(owner, necCents);
  }
  return receipts;
}

interface BusinessInvestorSourcesEval {
  scheduleCBreaks?: ScheduleCBreaksSummary;
  scheduleCBusinessProfits: ScheduleCBusinessProfit[];
  primaryScheduleCDeltaCents: number;
  spouseScheduleCDeltaCents: number;
  standaloneOilGasRoyaltyNetCents: number;
  standaloneOilGasRoyaltyProperties: OilGasPropertyResult[];
  standalonePassiveOilGasWorkingInterests: OilGasPropertyResult[];
  form6781?: Form6781Result;
  section1244?: Section1244Result;
  oilGasBreaks?: OilGasBreaksResult;
  warnings: EngineWarning[];
}

function normalizePropertyLabel(raw: string | undefined): string {
  return (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

export function standaloneOilGasRoyaltiesFor<
  T extends { propertyName: string; grossIncomeCents: number; source?: string; isWorkingInterest: boolean },
>(properties: readonly T[], input: TaxReturnInput, line: (cents: number) => number): T[] {
  const royaltyProps = (input.scheduleEProperties ?? []).filter(isScheduleERoyaltyProperty);
  return properties.filter((prop) => {
    if (prop.isWorkingInterest || (prop.source !== undefined && prop.source !== "standalone")) return false;
    if (royaltyProps.length === 0) return true;
    const propLabel = normalizePropertyLabel(prop.propertyName);
    const grossCents = line(prop.grossIncomeCents);
    return !royaltyProps.some((seProp) => {
      const seName = normalizePropertyLabel(seProp.name);
      const seAddr = normalizePropertyLabel(seProp.address);
      return (
        (propLabel.length > 0 && (propLabel === seName || propLabel === seAddr)) ||
        (grossCents > 0 && line(seProp.royaltiesReceivedCents) === grossCents)
      );
    });
  });
}

function matchesExistingScheduleERoyalty(
  prop: { propertyName: string; grossIncomeCents: number },
  input: TaxReturnInput,
  math: LineMath,
): boolean {
  return standaloneOilGasRoyaltiesFor([{ ...prop, isWorkingInterest: false }], input, math.line).length === 0;
}

export function evaluateBusinessInvestorSources(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  taxableIncomeBeforeDepletionCents = 0,
  useDirectTaxableBase = false,
): BusinessInvestorSourcesEval {
  const warnings: EngineWarning[] = [];
  const allBusinesses = input.scheduleCBusinesses ?? [];
  const includedBusinesses = params.includesSpouseWages ? allBusinesses : allBusinesses.filter((b) => b.owner !== "spouse");
  const scheduleCBreaks = summarizeScheduleCBreaks(includedBusinesses, params.taxYear, math, input.scheduleEProperties);
  const scheduleCBusinessProfits: ScheduleCBusinessProfit[] = includedBusinesses.map((biz, i) => ({
    ...(biz.id !== undefined ? { id: biz.id } : {}),
    ...(biz.businessName !== undefined ? { businessName: biz.businessName } : {}),
    owner: biz.owner,
    sepContributionCents: sumSafeCents([biz.sepContributionCents ?? 0, biz.keoghContributionsCents ?? 0]),
    profitCents: scheduleCBreaks?.businesses[i]?.amounts.netProfitCents ?? computeScheduleCBusinessAmounts(biz, math.line).netProfitCents,
    ...(biz.statutoryEmployee ? { statutoryEmployee: true } : {}),
    ...(biz.isTraderBusiness ? { isTraderBusiness: true } : {}),
  }));
  let primaryScheduleCDeltaCents = 0;
  let spouseScheduleCDeltaCents = 0;
  if (scheduleCBreaks) {
    warnings.push(...scheduleCBreaks.warnings);
    for (let i = 0; i < includedBusinesses.length; i++) {
      const biz = includedBusinesses[i];
      const resolved = scheduleCBreaks.businesses[i];
      if (!biz || !resolved) continue;
      const rawNetCents = computeScheduleCBusinessAmounts(biz, math.line).netProfitCents;
      const deltaCents = sumSafeCents([resolved.amounts.netProfitCents, -rawNetCents]);
      if (biz.owner === "spouse") {
        spouseScheduleCDeltaCents = sumSafeCents([spouseScheduleCDeltaCents, deltaCents]);
      } else {
        primaryScheduleCDeltaCents = sumSafeCents([primaryScheduleCDeltaCents, deltaCents]);
      }
    }
  }
  const form6781Eval = calculateForm6781(input.form6781, params, math);
  const section1244Eval = calculateSection1244(input.section1244, params, math);
  const oilGasOwned = includedBusinesses.flatMap((biz, businessIndex) =>
    biz.oilGas ? [{ property: biz.oilGas, owner: biz.owner, businessIndex }] : [],
  );
  const standaloneOilGas = input.oilGasBreaks?.properties ?? [];
  const standaloneNetBeforeDepletionCents = sumSafeCents(
    standaloneOilGas
      .filter((prop) => prop.isWorkingInterest || !matchesExistingScheduleERoyalty(prop, input, math))
      .map((prop) =>
        sumSafeCents([math.line(prop.grossIncomeCents), -math.line(prop.operatingExpensesCents), -oilGasIdcDeductionCents(prop, math)]),
      ),
  );
  const effectivePreDepletionBaseCents = useDirectTaxableBase
    ? Math.max(0, taxableIncomeBeforeDepletionCents)
    : Math.max(0, sumSafeCents([taxableIncomeBeforeDepletionCents, standaloneNetBeforeDepletionCents]));
  const oilGasEval = calculateOilGasBreaks(input.oilGasBreaks, oilGasOwned, effectivePreDepletionBaseCents, math);
  if (form6781Eval) warnings.push(...form6781Eval.warnings);
  if (section1244Eval) warnings.push(...section1244Eval.warnings);
  let standaloneOilGasRoyaltyNetCents = 0;
  let standaloneOilGasRoyaltyProperties: OilGasPropertyResult[] = [];
  let standalonePassiveOilGasWorkingInterests: OilGasPropertyResult[] = [];
  if (oilGasEval) {
    warnings.push(...oilGasEval.warnings);
    const props = oilGasEval.result.properties;
    const standaloneResults = props.filter((p) => p.source === "standalone");
    const workingNetCents = sumSafeCents(standaloneResults.filter((p) => p.nonpassiveWorkingInterest).map((p) => p.netOilGasIncomeCents));
    standalonePassiveOilGasWorkingInterests = standaloneResults.filter((p) => p.isWorkingInterest && !p.nonpassiveWorkingInterest);
    const nonWorkingResults = standaloneResults.filter((p) => !p.isWorkingInterest);
    standaloneOilGasRoyaltyProperties = nonWorkingResults.filter((p) => !matchesExistingScheduleERoyalty(p, input, math));
    standaloneOilGasRoyaltyNetCents = sumSafeCents(standaloneOilGasRoyaltyProperties.map((p) => p.netOilGasIncomeCents));
    const ownedDeductions = props
      .filter((p) => p.source === "schedule_c")
      .map((p) => {
        const cents = sumSafeCents([p.idcDeductionCents, p.allowedDepletionCents]);
        const target = p.businessIndex !== undefined ? scheduleCBusinessProfits[p.businessIndex] : undefined;
        if (target) target.profitCents = sumSafeCents([target.profitCents, -cents]);
        return { spouse: p.owner === "spouse", cents };
      });
    primaryScheduleCDeltaCents = sumSafeCents([
      primaryScheduleCDeltaCents,
      workingNetCents,
      ...ownedDeductions.filter((d) => !d.spouse).map((d) => -d.cents),
    ]);
    spouseScheduleCDeltaCents = sumSafeCents([spouseScheduleCDeltaCents, ...ownedDeductions.filter((d) => d.spouse).map((d) => -d.cents)]);
    if (nonWorkingResults.length > 0) {
      warnings.push({
        code: "OIL_GAS_ROYALTY_SCHEDULE_E",
        message:
          standaloneOilGasRoyaltyProperties.length > 0
            ? "Standalone oil and gas royalty (non-working) interests were routed to Schedule E net of allowed depletion. Confirm they are not also reported on Form 1099-MISC Box 2 or a separate Schedule E royalty property."
            : "Oil and gas royalty (non-working) interests matched an existing Schedule E royalty property and were not double-counted. Confirm Schedule E royalty income and depletion match.",
      });
    }
  }
  const receipts = soleBusinessNecReceipts(includedBusinesses, input, math);
  for (const target of scheduleCBusinessProfits) {
    const necCents = receipts.get(target.owner);
    if (necCents !== undefined) target.profitCents = sumSafeCents([target.profitCents, necCents]);
  }
  return {
    ...(scheduleCBreaks && { scheduleCBreaks }),
    scheduleCBusinessProfits,
    primaryScheduleCDeltaCents,
    spouseScheduleCDeltaCents,
    standaloneOilGasRoyaltyNetCents,
    standaloneOilGasRoyaltyProperties,
    standalonePassiveOilGasWorkingInterests,
    ...(form6781Eval && { form6781: form6781Eval.result }),
    ...(section1244Eval && { section1244: section1244Eval.result }),
    ...(oilGasEval && { oilGasBreaks: oilGasEval.result }),
    warnings,
  };
}

export function evaluateForm982ForAdjustedIncome(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
): { form982?: Form982Result; taxableCanceledDebtCents: number; warnings: EngineWarning[] } {
  const eval982 = calculateForm982(input.form982, params, math);
  return {
    ...(eval982 && { form982: eval982.result }),
    taxableCanceledDebtCents: eval982?.result.taxableCanceledDebtCents ?? 0,
    warnings: eval982?.warnings ?? [],
  };
}

export function evaluateForm461ForAdjustedIncome(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  sources: {
    allowableCapitalGainLossCents: number;
    scheduleD: { form4797Section1231GainLossCents: number };
    scheduleCNetProfitCents: number;
    scheduleFNetProfitCents: number;
    traderMtm?: TraderMtmResult;
    form4797OrdinaryLossCents: number;
  },
  math: LineMath,
  {
    scheduleEBusinessNetCents,
    scheduleEOrdinaryIncomeCents: scheduleECents,
  }: { scheduleEBusinessNetCents: number; scheduleEOrdinaryIncomeCents: number },
): Form461Evaluation {
  return calculateForm461(
    input,
    params,
    {
      scheduleCNetProfitCents: sources.scheduleCNetProfitCents,
      scheduleFNetProfitCents: sources.scheduleFNetProfitCents,
      scheduleEBusinessNetCents,
      scheduleECents,
      capitalCents: sources.allowableCapitalGainLossCents,
      businessCapitalGainCents: Math.max(0, sources.scheduleD.form4797Section1231GainLossCents),
      section475fTraderMtmOrdinaryCents: sources.traderMtm?.netOrdinaryGainLossCents ?? 0,
      form4797OrdinaryCents: sources.form4797OrdinaryLossCents,
    },
    math,
  );
}

export function businessInvestorFederalFields(
  sources: {
    scheduleCBreaks?: ScheduleCBreaksSummary;
    form6781?: Form6781Result;
    section1244?: Section1244Result;
    section1045?: Section1045SummaryResult;
    opportunityZones?: OpportunityZoneResult;
    capitalLossSpecial?: CapitalLossSpecialResult;
    traderMtm?: TraderMtmResult;
    oilGasBreaks?: OilGasBreaksResult;
  },
  adj: { form461?: Form461Evaluation["result"]; form982?: Form982Result; nolCarryforward?: NolCarryforwardResult },
) {
  return {
    ...(adj.form461 && { form461: adj.form461, excessBusinessLoss: adj.form461 }),
    ...(sources.scheduleCBreaks && { scheduleCBreaks: sources.scheduleCBreaks }),
    ...(sources.form6781 && { form6781: sources.form6781 }),
    ...(sources.section1244 && { section1244: sources.section1244 }),
    ...(sources.section1045 && { section1045: sources.section1045 }),
    ...(sources.opportunityZones && { opportunityZones: sources.opportunityZones }),
    ...(sources.capitalLossSpecial && { capitalLossSpecial: sources.capitalLossSpecial }),
    ...(sources.traderMtm && { traderMtm: sources.traderMtm }),
    ...(sources.oilGasBreaks && { oilGasBreaks: sources.oilGasBreaks }),
    ...(adj.form982 && { form982: adj.form982 }),
    ...(adj.nolCarryforward && { nolCarryforward: adj.nolCarryforward }),
  };
}
