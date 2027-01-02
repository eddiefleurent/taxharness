import { sumSafeCents } from "./core/money.js";
import type { CapitalLot, EquityCompFact, Form1098, Form1099Div, Form1099Int, ScheduleAInput, TaxReturnInput } from "./core/schemas.js";

export function splitCents(cents: number): [number, number] {
  const spouse = Math.trunc(cents / 2);
  return [sumSafeCents([cents, -spouse]), spouse];
}

export function splitOptionalCents(cents: number | undefined): [number | undefined, number | undefined] {
  return cents === undefined ? [undefined, undefined] : splitCents(cents);
}

function splitRequiredFields<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): [T, T] {
  const primary = { ...obj };
  const spouse = { ...obj };
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "number") {
      const [p, s] = splitCents(val);
      Object.assign(primary, { [key]: p });
      Object.assign(spouse, { [key]: s });
    }
  }
  return [primary, spouse];
}

function splitAdditionalStates(rows: Form1099Int["additionalStates"]): [Form1099Int["additionalStates"], Form1099Int["additionalStates"]] {
  if (!rows) return [undefined, undefined];
  const primary: NonNullable<Form1099Int["additionalStates"]> = [];
  const spouse: NonNullable<Form1099Int["additionalStates"]> = [];
  for (const row of rows) {
    const [w1, w2] = splitCents(row.withheldCents);
    const [i1, i2] = splitOptionalCents(row.incomeCents);
    primary.push({ ...row, withheldCents: w1, ...(i1 !== undefined ? { incomeCents: i1 } : {}) });
    spouse.push({ ...row, withheldCents: w2, ...(i2 !== undefined ? { incomeCents: i2 } : {}) });
  }
  return [primary, spouse];
}

const SCHEDULE_A_SCALAR_KEYS = [
  "stateAndLocalTaxesCents",
  "niitAllocableStateTaxCents",
  "stateAndLocalGeneralSalesTaxCents",
  "personalPropertyTaxesCents",
  "realEstateTaxesCents",
  "mortgageInterestCents",
  "mortgageInsurancePremiumsCents",
  "mortgageAverageBalanceCents",
  "mortgagePreDec2017AverageBalanceCents",
  "mortgagePostDec2017AverageBalanceCents",
  "charitableCashCents",
  "charitableNonCashCents",
  "medicalExpensesCents",
  "gamblingLossesCents",
  "otherItemizedCents",
  "otherTaxesCents",
  "foreignEarnedIncomeExclusionCents",
  "foreignHousingExclusionCents",
  "foreignHousingDeductionCents",
  "possessionIncomeExclusionCents",
  "charitableVolunteerMiles",
] as const;

export function splitScheduleA(a: ScheduleAInput | undefined): [ScheduleAInput | undefined, ScheduleAInput | undefined] {
  if (!a) return [undefined, undefined];
  const [base1, base2] = splitRequiredFields(a, SCHEDULE_A_SCALAR_KEYS);
  const inv = a.investmentInterest
    ? splitRequiredFields(a.investmentInterest, ["expensesCents", "carryforwardCents", "electionCents", "investmentExpensesCents"])
    : [undefined, undefined];
  const boat = a.secondHomeBoatOrRv
    ? splitRequiredFields(a.secondHomeBoatOrRv, ["interestCents", "averageBalanceCents"])
    : [undefined, undefined];
  const ease = a.conservationEasement
    ? splitRequiredFields(a.conservationEasement, ["fairMarketValueCents", "priorYearCarryforwardCents"])
    : [undefined, undefined];
  const cga = a.charitableGiftAnnuity
    ? splitRequiredFields(a.charitableGiftAnnuity, ["transferFmvCents", "adjustedBasisCents", "annuityPresentValueCents"])
    : [undefined, undefined];
  const rem = a.residenceRemainder
    ? splitRequiredFields(a.residenceRemainder, ["certifiedRemainderValueCents", "propertyFmvCents", "adjustedBasisCents"])
    : [undefined, undefined];
  const art = a.museumArtGift
    ? splitRequiredFields(a.museumArtGift, ["fairMarketValueCents", "adjustedBasisCents"])
    : [undefined, undefined];
  const life = a.lifeInsuranceGift
    ? splitRequiredFields(a.lifeInsuranceGift, ["fairMarketValueCents", "costBasisCents"])
    : [undefined, undefined];
  const mhiPairs = a.medicalHomeImprovements?.map((m) => splitRequiredFields(m, ["costCents", "homeValueIncreaseCents"]));
  const ltc1 = a.longTermCarePremiums?.filter((item) => item.owner !== "spouse");
  const ltc2 = a.longTermCarePremiums?.filter((item) => item.owner === "spouse").map((item) => ({ ...item, owner: "primary" as const }));

  return [
    {
      ...base1,
      investmentInterest: inv[0],
      secondHomeBoatOrRv: boat[0],
      longTermCarePremiums: ltc1,
      medicalHomeImprovements: mhiPairs?.map((pair) => pair[0]),
      conservationEasement: ease[0],
      charitableGiftAnnuity: cga[0],
      residenceRemainder: rem[0],
      museumArtGift: art[0],
      lifeInsuranceGift: life[0],
    },
    {
      ...base2,
      investmentInterest: inv[1],
      secondHomeBoatOrRv: boat[1],
      longTermCarePremiums: ltc2,
      medicalHomeImprovements: mhiPairs?.map((pair) => pair[1]),
      conservationEasement: ease[1],
      charitableGiftAnnuity: cga[1],
      residenceRemainder: rem[1],
      museumArtGift: art[1],
      lifeInsuranceGift: life[1],
    },
  ];
}

const FORM_1098_KEYS = [
  "box1MortgageInterestCents",
  "box2OutstandingPrincipalCents",
  "box5MortgageInsurancePremiumsCents",
  "box6PointsPaidCents",
  "box10PropertyTaxesCents",
] as const;

export function splitForm1098s(forms: readonly Form1098[] | undefined): [Form1098[] | undefined, Form1098[] | undefined] {
  if (!forms) return [undefined, undefined];
  const pairs = forms.map((f) => splitRequiredFields(f, FORM_1098_KEYS));
  return [pairs.map((p) => p[0]), pairs.map((p) => p[1])];
}

const INT_SPLIT_KEYS = [
  "box1InterestCents",
  "box2EarlyWithdrawalPenaltyCents",
  "box3UsTreasuryInterestCents",
  "box4FedWithheldCents",
  "box6ForeignTaxPaidCents",
  "box8TaxExemptInterestCents",
  "box9PrivateActivityBondInterestCents",
  "box17StateWithholdingCents",
] as const;

export function partitionForm1099Ints(forms: readonly Form1099Int[]): [Form1099Int[], Form1099Int[], boolean] {
  const primary: Form1099Int[] = [];
  const spouse: Form1099Int[] = [];
  let splitJoint = false;
  for (const f of forms) {
    if (f.owner === "spouse") {
      spouse.push({ ...f, owner: "primary" });
    } else if (f.owner === "joint") {
      splitJoint = true;
      const [p, s] = splitRequiredFields(f, INT_SPLIT_KEYS);
      const [as1, as2] = splitAdditionalStates(f.additionalStates);
      primary.push({ ...p, owner: "primary", additionalStates: as1 });
      spouse.push({ ...s, owner: "primary", additionalStates: as2 });
    } else {
      primary.push({ ...f, owner: "primary" });
    }
  }
  return [primary, spouse, splitJoint];
}

const DIV_SPLIT_KEYS = [
  "box1aOrdinaryDividendsCents",
  "box1bQualifiedDividendsCents",
  "box2aCapitalGainDistCents",
  "box2bUnrecap1250GainCents",
  "box2dCollectiblesGainCents",
  "box3NondividendDistributionsCents",
  "box4FedWithheldCents",
  "section199aDividendsCents",
  "box7ForeignTaxPaidCents",
  "exemptInterestDividendsCents",
  "inStateExemptInterestDividendsCents",
  "usTerritoryExemptInterestDividendsCents",
  "box13SpecifiedPrivateActivityBondInterestCents",
  "usTreasuryDividendCents",
  "foreignPassiveIncomeCents",
  "foreignQualifiedDividendsAndLtcgCents",
  "box16StateWithholdingCents",
] as const;

export function partitionForm1099Divs(forms: readonly Form1099Div[]): [Form1099Div[], Form1099Div[], boolean] {
  const primary: Form1099Div[] = [];
  const spouse: Form1099Div[] = [];
  let splitJoint = false;
  for (const f of forms) {
    if (f.owner === "spouse") {
      spouse.push({ ...f, owner: "primary" });
    } else if (f.owner === "joint") {
      splitJoint = true;
      const [p, s] = splitRequiredFields(f, DIV_SPLIT_KEYS);
      const [as1, as2] = splitAdditionalStates(f.additionalStates);
      primary.push({ ...p, owner: "primary", additionalStates: as1 });
      spouse.push({ ...s, owner: "primary", additionalStates: as2 });
    } else {
      primary.push({ ...f, owner: "primary" });
    }
  }
  return [primary, spouse, splitJoint];
}

const LOT_SPLIT_KEYS = [
  "proceedsCents",
  "costBasisCents",
  "washSaleDisallowedCents",
  "esppOrdinaryIncomeCents",
  "washBasisAdjustmentCents",
  "basisReductionCents",
  "adjustmentCents",
  "qofDeferredGainCents",
  "section1045RolloverCostCents",
  "qsbsAggregateBasisCents",
  "qsbsPriorEligibleGainCents",
  "qsbsPriorExcludedCents",
  "box4FedWithheldCents",
  "box16StateWithholdingCents",
] as const;

const EQUITY_FACT_SPLIT_KEYS = ["actualCostCents", "acquisitionFmvCents", "grantFmvCents", "grantDateOptionPriceCents"] as const;

export function partitionEquityCompFacts(
  facts: readonly EquityCompFact[],
  lots: readonly CapitalLot[],
): [EquityCompFact[], EquityCompFact[]] {
  if (facts.length === 0) return [[], []];
  const ownerByLotId = new Map(lots.map((lot) => [lot.id, lot.owner ?? "primary"]));
  const primary: EquityCompFact[] = [];
  const spouse: EquityCompFact[] = [];
  for (const fact of facts) {
    const owner = ownerByLotId.get(fact.lotId);
    if (owner === "spouse") {
      spouse.push(fact);
    } else if (owner === "joint") {
      const [p, s] = splitRequiredFields(fact, EQUITY_FACT_SPLIT_KEYS);
      primary.push(p);
      spouse.push(s);
    } else {
      primary.push(fact);
    }
  }
  return [primary, spouse];
}

export function partitionForm5329(form: TaxReturnInput["form5329"]): [TaxReturnInput["form5329"], TaxReturnInput["form5329"]] {
  if (!form) return [undefined, undefined];
  const primaryHas =
    form.primaryRmd !== undefined || form.primaryTraditionalIraExcess !== undefined || form.primaryRothIraExcess !== undefined;
  const spouseHas = form.spouseRmd !== undefined || form.spouseTraditionalIraExcess !== undefined || form.spouseRothIraExcess !== undefined;
  return [
    primaryHas
      ? {
          primaryRmd: form.primaryRmd,
          primaryTraditionalIraExcess: form.primaryTraditionalIraExcess,
          primaryRothIraExcess: form.primaryRothIraExcess,
        }
      : undefined,
    spouseHas
      ? {
          primaryRmd: form.spouseRmd,
          primaryTraditionalIraExcess: form.spouseTraditionalIraExcess,
          primaryRothIraExcess: form.spouseRothIraExcess,
        }
      : undefined,
  ];
}

export function partitionForm4562(form: TaxReturnInput["form4562"]): [TaxReturnInput["form4562"], TaxReturnInput["form4562"]] {
  if (!form) return [undefined, undefined];
  const primaryAssets = form.assets.filter((a) => a.owner !== "spouse");
  const spouseAssets = form.assets.filter((a) => a.owner === "spouse").map((a) => ({ ...a, owner: "primary" as const }));
  const primary =
    primaryAssets.length > 0 || form.priorYearSection179CarryforwardCents > 0 ? { ...form, assets: primaryAssets } : undefined;
  const spouse = spouseAssets.length > 0 ? { ...form, assets: spouseAssets, priorYearSection179CarryforwardCents: 0 } : undefined;
  return [primary, spouse];
}

export function partitionNyLocalResidency(
  ny: TaxReturnInput["nyLocalResidency"],
): [TaxReturnInput["nyLocalResidency"], TaxReturnInput["nyLocalResidency"]] {
  if (!ny) return [undefined, undefined];
  const primary: TaxReturnInput["nyLocalResidency"] = { ...ny, spouseMctdNetEarningsCents: undefined };
  const spouse: TaxReturnInput["nyLocalResidency"] = {
    nycFullYearResident: ny.nycFullYearResident,
    yonkersFullYearResident: ny.yonkersFullYearResident,
    nycPartYearResident: ny.nycPartYearResident,
    nycMonthsResident: ny.nycMonthsResident,
    yonkersPartYearResident: ny.yonkersPartYearResident,
    yonkersMonthsResident: ny.yonkersMonthsResident,
    mctmtZone: ny.mctmtZone,
    mctdNetEarningsCents: ny.spouseMctdNetEarningsCents,
    useTaxCents: 0,
  };
  return [primary, spouse];
}

export function partitionIlCredits(il: TaxReturnInput["ilCredits"]): [TaxReturnInput["ilCredits"], TaxReturnInput["ilCredits"]] {
  if (!il) return [undefined, undefined];
  const primary: TaxReturnInput["ilCredits"] = { ...il, spouseEducatorCents: 0 };
  const spouse: TaxReturnInput["ilCredits"] =
    il.spouseEducatorCents > 0
      ? {
          propertyTaxCents: 0,
          primaryEducatorCents: il.spouseEducatorCents,
          spouseEducatorCents: 0,
          useTaxCents: 0,
          childlessAgeException: il.childlessAgeException,
        }
      : undefined;
  return [primary, spouse];
}

export function partitionCapitalLots(lots: readonly CapitalLot[]): [CapitalLot[], CapitalLot[], boolean] {
  const primary: CapitalLot[] = [];
  const spouse: CapitalLot[] = [];
  let splitJoint = false;
  for (const lot of lots) {
    if (lot.owner === "spouse") {
      spouse.push({ ...lot, owner: "primary" });
    } else if (lot.owner === "joint") {
      splitJoint = true;
      const [p, s] = splitRequiredFields(lot, LOT_SPLIT_KEYS);
      const [as1, as2] = splitAdditionalStates(lot.additionalStates);
      primary.push({ ...p, owner: "primary", additionalStates: as1 });
      spouse.push({ ...s, owner: "primary", additionalStates: as2 });
    } else {
      primary.push({ ...lot, owner: "primary" });
    }
  }
  return [primary, spouse, splitJoint];
}

export function partitionHsa(hsa: TaxReturnInput["hsa"]): [TaxReturnInput["hsa"], TaxReturnInput["hsa"]] {
  if (!hsa) return [undefined, undefined];
  const primary: TaxReturnInput["hsa"] = {
    ...hsa,
    spouseDirectContributionsCents: 0,
    spousePriorYearExcessHsaCents: undefined,
    spouseYearEndAccountValueCents: undefined,
    spouseLastMonthRuleFailureCents: undefined,
    spouseQhfdFailureCents: undefined,
  };
  const hasSpouseHsa =
    (hsa.spouseCoverage !== undefined && hsa.spouseCoverage !== "none") ||
    hsa.spouseDirectContributionsCents > 0 ||
    (hsa.spousePriorYearExcessHsaCents ?? 0) > 0 ||
    (hsa.spouseLastMonthRuleFailureCents ?? 0) > 0 ||
    (hsa.spouseQhfdFailureCents ?? 0) > 0;
  const spouseCoverage = hsa.spouseCoverage === "none" ? undefined : (hsa.spouseCoverage ?? hsa.coverage);
  const spouse: TaxReturnInput["hsa"] = hasSpouseHsa
    ? {
        coverage: spouseCoverage,
        directContributionsCents: hsa.spouseDirectContributionsCents,
        age55OrOlder: hsa.spouseAge55OrOlder,
        eligibleMonths: hsa.spouseEligibleMonths,
        medicareStartMonth: hsa.spouseMedicareStartMonth,
        lastMonthRule: hsa.spouseLastMonthRule,
        priorYearExcessHsaCents: hsa.spousePriorYearExcessHsaCents,
        yearEndAccountValueCents: hsa.spouseYearEndAccountValueCents,
        spouseCoverage: hsa.coverage,
        spouseAge55OrOlder: false,
        spouseDirectContributionsCents: 0,
        spouseEligibleMonths: hsa.eligibleMonths,
        spouseLastMonthRule: false,
        lastMonthRuleFailureCents: hsa.spouseLastMonthRuleFailureCents,
        qhfdFailureCents: hsa.spouseQhfdFailureCents,
      }
    : undefined;
  return [primary, spouse];
}
