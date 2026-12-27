import { transferDeferredCredits } from "./carryover-credits.js";
import { rentalUseNextYear, transferHousehold } from "./carryover-household.js";
import { transferPassThroughBasis } from "./carryover-pass-through.js";
import { type CarryKind, type CarryoverLedger, CarryoverLedgerSchema, type CarryRow } from "./core/index.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxYearSchema } from "./core/schemas.js";
import { expectedFromPrior } from "./interview/inventory.js";
import type { TaxCalculationResult } from "./results.js";
import { carriedWashBasis } from "./wash-sale-chains.js";

export { CarryoverLedgerSchema };

export function carryoverTotals(entries: readonly CarryRow[]) {
  const total = (kind: CarryKind) => sumSafeCents(entries.filter((row) => row.kind === kind).map((row) => row.amountCents));
  return {
    shortTerm: total("shortTerm"),
    longTerm: total("longTerm"),
    qbi: total("qbi"),
    nol: total("nol"),
    sstb: total("sstb"),
    amt: total("amt"),
    ira: total("ira"),
    spouseIra: total("spouseIra"),
    charityCash: total("charityCash"),
    charityNonCash: total("charityNonCash"),
    charityConservation: total("charityConservation"),
    ftcPassive: total("ftcPassive"),
    ftcGeneral: total("ftcGeneral"),
    ftcForeignBranch: total("ftcForeignBranch"),
    passive: total("passive"),
    depreciation: total("depreciation"),
    section179: total("section179"),
    installment: total("installment"),
    wash: total("wash"),
    basis: total("basis"),
    at_risk: total("at_risk"),
    investmentInterest: total("investmentInterest"),
    mortgageCredit: total("mortgageCredit"),
    adoptionCredit: total("adoptionCredit"),
    homeOfficeOperating: total("homeOfficeOperating"),
    homeOfficeDepreciation: total("homeOfficeDepreciation"),
    cleanEnergyCredit: total("cleanEnergyCredit"),
    form2555HousingDeduction: total("form2555HousingDeduction"),
    depletion: total("depletion"),
  } satisfies Record<CarryKind, number>;
}

function transferActivities(
  input: TaxReturnInput,
  f: TaxCalculationResult["federal"],
  seed: TaxReturnInputDraft,
  entries: CarryRow[],
  warnings: Set<string>,
) {
  const amounts = new Map<string, number>();
  for (const [i, a] of (f.form8582?.activities ?? []).entries()) {
    const source = `${a.sourceKind ?? "passive_activity"}:${a.sourceIndex ?? i}`;
    amounts.set(source, a.disallowedCarryforwardOutCents);
    if (a.disallowedCarryforwardOutCents)
      entries.push({ kind: "passive", amountCents: a.disallowedCarryforwardOutCents, source, provenance: "calculated" });
  }
  if (input.passiveActivities?.length)
    seed.passiveActivities = input.passiveActivities.map((a, i) => ({
      id: a.id,
      name: a.name,
      activityKind: a.activityKind,
      currentIncomeOrLossCents: 0,
      priorSuspendedLossCents: amounts.get(`passive_activity:${i}`) ?? 0,
      activeRentalParticipation: a.activeRentalParticipation,
    }));
  if (input.scheduleEProperties?.length)
    seed.scheduleEProperties = input.scheduleEProperties.map((a, i) => ({
      id: a.id,
      name: a.name,
      address: a.address,
      propertyType: a.propertyType,
      isRoyalty: a.isRoyalty,
      ...rentalUseNextYear(a, input.taxYear + 1, warnings),
      activeRentalParticipation: a.activeRentalParticipation,
      priorSuspendedLossCents: amounts.get(`schedule_e_property:${i}`) ?? 0,
    }));
  if (input.k1s?.length)
    seed.k1s = input.k1s.map((a, i) => ({
      id: a.id,
      entityName: a.entityName,
      entityType: a.entityType,
      priorSuspendedLossCents: amounts.get(`k1:${i}`) ?? 0,
    }));
  const k1Offset = input.k1s?.length ?? 0;
  if (input.scheduleK1s?.length)
    seed.scheduleK1s = input.scheduleK1s.map((a, i) => ({
      id: a.id,
      entityName: a.entityName,
      form: a.form,
      ...(a.ein && { ein: a.ein }),
      materialParticipation: a.materialParticipation,
      priorSuspendedPassiveLossCents: amounts.get(`k1:${k1Offset + i}`) ?? 0,
    }));
  if (!f.form8582 && f.passiveLossDisallowedCents) {
    entries.push({ kind: "passive", amountCents: f.passiveLossDisallowedCents, source: "aggregate", provenance: "user_attested" });
    warnings.add("Allocate the aggregate suspended loss by activity before claiming Form 8582. No active participation was assumed.");
    seed.priorYearNonActivePassiveLossCents = f.passiveLossDisallowedCents;
  }
  if (amounts.size) warnings.add("Check Form 8582 activity identities, participation, dispositions and current income before filing.");
}

function transferForeign(input: TaxReturnInput, f: TaxCalculationResult["federal"], entries: CarryRow[], warnings: Set<string>) {
  const vintages: NonNullable<TaxReturnInput["foreignTaxCreditVintages"]> = [];
  for (const [basket, kind, form, scalar] of [
    ["passive", "ftcPassive", f.form1116, input.priorForeignTaxCreditCarryforwardCents],
    ["general", "ftcGeneral", f.form1116General, input.priorForeignGeneralTaxCreditCarryforwardCents],
    ["foreign_branch", "ftcForeignBranch", f.form1116ForeignBranch, input.priorForeignBranchTaxCreditCarryforwardCents],
  ] as const) {
    const carriedBackCents = form?.generalCarryback?.carrybackCents ?? 0;
    const keep = (v: (typeof vintages)[number]) => {
      const amountCents =
        v.taxYear === input.taxYear ? sumSafeCents([v.amountCents, -Math.min(v.amountCents, carriedBackCents)]) : v.amountCents;
      if (amountCents) {
        vintages.push({ ...v, amountCents });
        entries.push({ kind, originYear: v.taxYear, amountCents, provenance: "calculated" });
      }
    };
    const prior = input.foreignTaxCreditVintages?.filter((v) => v.basket === basket) ?? [];
    const remaining = form?.vintages?.remainingVintages ?? (!form ? prior : []);
    for (const v of remaining) {
      if (input.taxYear + 1 - v.taxYear > 10) warnings.add("Expired Form 1116 vintages were excluded after ten years.");
      else keep(v);
    }
    if (!form?.vintages) {
      const balance = form?.carryforwardOutCents ?? scalar;
      const current = form ? Math.max(0, sumSafeCents([form.foreignTaxPaidCents, -form.allowedCreditCents])) : 0;
      const undated = sumSafeCents([balance, -current]);
      if (undated > 0) {
        entries.push({ kind, amountCents: undated, provenance: "user_attested" });
        warnings.add("Confirm the origin years of undated Form 1116 balances. They are recorded but not claimed.");
      }
      if (current > 0) keep({ basket, taxYear: input.taxYear, amountCents: current });
    }
    if (carriedBackCents > 0)
      warnings.add(
        `${formatUsd(carriedBackCents)} of the ${input.taxYear} ${basket} Form 1116 excess was carried back to ${input.taxYear - 1} and left out of the carryforward. Claim it on an amended ${input.taxYear - 1} return.`,
      );
  }
  if (vintages.length) warnings.add("Verify Form 1116 Schedule B, basket limits and any actual carryback before using these amounts.");
  return vintages;
}

export function rollForward(
  result: TaxCalculationResult,
  input: TaxReturnInput,
): TaxReturnInputDraft & { carryoverLedger: CarryoverLedger } {
  const f = result.federal;
  if (f.taxYear !== input.taxYear || !Object.is(input.filingStatus, result.filingStatus) || result.invariants.length)
    throw new Error("Check source year, status and calculation invariants before rolling forward.");
  const taxYear = TaxYearSchema.parse(input.taxYear + 1);
  const entries: CarryRow[] = [];
  const warnings = new Set<string>();
  const prior = input.carryoverLedger;
  if (!prior || prior.provenance === "user_attested")
    warnings.add(
      "Prior history is incomplete. Verify opening balances against filed returns; missing amounts are unknown, not confirmed zero.",
    );
  if (result.warnings.length) warnings.add("Review source-year calculation warnings before relying on opening balances.");
  const add = (kind: CarryKind, amountCents: number | undefined, source?: string, originYear?: number) => {
    if (amountCents !== undefined && amountCents > 0)
      entries.push({
        kind,
        amountCents,
        provenance: "calculated",
        ...(source !== undefined && { source }),
        ...(originYear !== undefined && { originYear }),
      });
    return amountCents;
  };
  const seed: TaxReturnInputDraft = {
    taxYear,
    roundingMode: input.roundingMode,
    state: input.state,
    filingStatus: input.filingStatus,
    priorShortTermLossCarryforwardCents: add("shortTerm", f.scheduleD.shortTermCapitalLossCarryforwardCents),
    priorLongTermLossCarryforwardCents: add("longTerm", f.scheduleD.longTermCapitalLossCarryforwardCents),
    priorQbiLossCarryforwardCents: add("qbi", f.qbiLossCarryforwardOutCents),
    priorQbiSstbLossCarryforwardCents: add("sstb", f.qbiSstbLossCarryforwardOutCents),
    priorYearAmtCreditCents: add("amt", f.form8801?.nextYearCreditAvailableCents ?? f.amtCreditCarryforwardOutCents),
    form2210: {
      priorYearTaxCents: Math.max(0, f.totalTaxCents),
      priorYearAgiCents: f.agiCents,
      priorYearFilingStatus: result.filingStatus,
    },
  };
  if (f.nolCarryforward && f.nolCarryforward.carryforwardOutCents > 0) {
    add("nol", f.nolCarryforward.carryforwardOutCents);
    seed.nolCarryforward = {
      pre2018CarryforwardCents: f.nolCarryforward.pre2018CarryforwardOutCents,
      post2017CarryforwardCents: f.nolCarryforward.post2017CarryforwardOutCents,
    };
  }
  if (f.form8606) seed.form8606 = { priorBasisCents: add("ira", f.form8606.remainingBasisCarryforwardCents) };
  if (f.spouseForm8606) seed.spouseForm8606 = { priorBasisCents: add("spouseIra", f.spouseForm8606.remainingBasisCarryforwardCents) };
  transferHousehold(input, seed, warnings);
  transferActivities(input, f, seed, entries, warnings);
  const ftc = transferForeign(input, f, entries, warnings);
  if (ftc.length) seed.foreignTaxCreditVintages = ftc;
  for (const r of prior?.entries ?? []) {
    if (r.kind === "charityCash" || r.kind === "charityNonCash") {
      if (r.originYear !== undefined && taxYear - r.originYear > 5) {
        warnings.add("Expired ordinary charitable carryovers were excluded after five years.");
        continue;
      }
      entries.push({ ...r, provenance: "user_attested" });
    } else if (r.kind === "charityConservation") {
      if (r.originYear !== undefined && taxYear - r.originYear > 15) {
        warnings.add("Expired conservation easement carryovers were excluded after fifteen years.");
        continue;
      }
      entries.push({ ...r, provenance: "user_attested" });
    } else if ((r.kind === "wash" && !f.scheduleD.washSaleRollover) || (r.kind.startsWith("ftc") && r.originYear === undefined)) {
      entries.push({ ...r, provenance: "user_attested" });
      warnings.add(
        "Reconcile prior unconfirmed lots or undated credits against actual sales and usage; remove settled entries before rolling again.",
      );
    }
  }
  add("charityCash", f.scheduleA?.charitableCashCarryoverOutCents, undefined, input.taxYear);
  add("charityNonCash", f.scheduleA?.charitableNonCashCarryoverOutCents, undefined, input.taxYear);
  add("charityConservation", f.scheduleA?.charitableConservationCarryoverOutCents, undefined, input.taxYear);
  if (entries.some((r) => r.kind.startsWith("charity")))
    warnings.add("Verify prior usage and Schedule A limits. Ordinary charitable vintages are tracked separately, not added as new gifts.");
  const rollover = f.scheduleD.washSaleRollover;
  for (const { basisAdjustmentCents, originYear, ...wash } of rollover?.remaining ?? [])
    entries.push({ kind: "wash", amountCents: basisAdjustmentCents, wash, provenance: "user_attested", ...(originYear && { originYear }) });
  if (rollover?.remaining.length)
    warnings.add("Deferred wash-sale basis on replacement shares not sold this year carries forward. Confirm the shares are still held.");
  if (rollover?.held.some((h) => h.reason === "broker_adjusted"))
    warnings.add(
      "Deferred wash-sale basis matched a broker-adjusted sale and was not added again. Confirm the broker's basis includes it.",
    );
  for (const { basisAdjustmentCents, ...wash } of carriedWashBasis(f.scheduleD.washSaleChains?.deferred ?? [])) {
    entries.push({ kind: "wash", amountCents: basisAdjustmentCents, wash, provenance: "calculated", originYear: input.taxYear });
  }
  if (entries.some((r) => r.kind === "wash"))
    warnings.add("Match deferred wash lots to replacement sales, check broker adjustments and apply basis only once.");
  const depreciationInput = input.form4562;
  if (f.form4562 && depreciationInput) {
    seed.form4562 = {
      ...depreciationInput,
      priorYearSection179CarryforwardCents: add("section179", f.form4562.section179CarryforwardOutCents),
      assets: f.form4562.assets.map((a, i) => {
        const source = depreciationInput.assets[i];
        if (!source) throw new RangeError("Computed asset has no matching source asset.");
        add("depreciation", a.remainingBasisCents, String(i));
        return {
          ...source,
          owner: a.owner,
          placedInServiceYear: a.placedInServiceYear,
          method: a.method,
          convention: a.convention,
          priorExpensingCents: sumSafeCents([a.depreciableBasisCents, -a.macrsBasisCents]),
          priorDepreciationCents: sumSafeCents([a.depreciableBasisCents, -a.remainingBasisCents]),
          section179ElectedCents: 0,
          bonusEligible: false,
          priorYearSection179CarryforwardCents: 0,
        };
      }),
    };
    warnings.add("Verify business use, asset dispositions, prior bonus, Section 179 and the remaining depreciation schedule.");
  } else if (f.form4562 && f.form4562.section179CarryforwardOutCents > 0) {
    seed.form4562 = {
      assets: [],
      priorYearSection179CarryforwardCents: add("section179", f.form4562.section179CarryforwardOutCents),
      includeW2WagesInSection179Limit: true,
    };
    warnings.add("Verify business use, asset dispositions, prior bonus, Section 179 and the remaining depreciation schedule.");
  }
  if (f.form6252 && input.form6252) {
    const sale = f.form6252;
    add("installment", sale.remainingDeferredGainCents);
    const paid = sumSafeCents([sale.priorYearPaymentsReceivedCents, sale.currentYearTotalPaymentsCents]);
    if (sale.remainingDeferredGainCents || paid < sale.contractPriceCents)
      seed.form6252 = { ...input.form6252, isYearOfSale: false, priorYearPaymentsReceivedCents: paid, paymentsReceivedCurrentYearCents: 0 };
  }
  transferPassThroughBasis(input, f, seed, entries, warnings);
  transferDeferredCredits(input, f, seed, entries, warnings);
  const carryoverLedger = CarryoverLedgerSchema.parse({
    version: 1,
    sourceYear: input.taxYear,
    provenance:
      !prior || prior.provenance === "user_attested" || entries.some((r) => r.provenance === "user_attested")
        ? "user_attested"
        : "calculated",
    entries,
    expectedDocuments: expectedFromPrior(input),
    warnings: [...warnings],
  });
  carryoverTotals(entries);
  return { ...seed, carryoverLedger };
}
