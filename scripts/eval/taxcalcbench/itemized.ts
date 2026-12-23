import type { TaxReturnInput } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import type { Fields } from "./fields.js";

export function mergedScheduleA(base: TaxReturnInput, extracted: TaxReturnInput, withheldCents: number, saltElection?: "G" | "L") {
  if (!extracted.scheduleA && !base.scheduleA && !withheldCents) return undefined;
  const salesTaxCents =
    saltElection === "L"
      ? 0
      : (base.scheduleA?.stateAndLocalGeneralSalesTaxCents ?? extracted.scheduleA?.stateAndLocalGeneralSalesTaxCents);
  return {
    ...extracted.scheduleA,
    ...base.scheduleA,
    mortgageInterestCents: extracted.scheduleA?.mortgageInterestCents || base.scheduleA?.mortgageInterestCents || 0,
    stateAndLocalTaxesCents:
      saltElection === "G" ? 0 : extracted.scheduleA?.stateAndLocalTaxesCents || base.scheduleA?.stateAndLocalTaxesCents || withheldCents,
    ...(salesTaxCents === undefined ? {} : { stateAndLocalGeneralSalesTaxCents: salesTaxCents }),
  };
}

export function investmentExpenses(data: Fields) {
  const form = data.group("f4952");
  const expensesCents = form.dollars("currentYearExpenses");
  const carryforwardCents = form.dollars("COfromBefore");
  const electionCents = form.dollars("qualDivLineElectedInvest");
  form.finish();
  return expensesCents || carryforwardCents || electionCents ? { expensesCents, carryforwardCents, electionCents } : undefined;
}

export function otherItemizedDeductions(data: Fields, gamblingWinningsCents: number) {
  const other = data.group("scha_oth");
  let gamblingLossesCents = 0;
  let otherItemizedCents = 0;
  for (let slot = 1; slot <= 10; slot++) {
    const type = other.value(`miscNot2Type${slot}`);
    const amountCents = other.dollars(`miscNot2Amt${slot}`);
    if (type === "GAMBLING LOSSES") gamblingLossesCents = sumSafeCents([gamblingLossesCents, amountCents]);
    else otherItemizedCents = sumSafeCents([otherItemizedCents, amountCents]);
  }
  other.finish();
  if (gamblingLossesCents > gamblingWinningsCents)
    data.warnings.push("Gambling losses exceed substantiated gambling winnings; engine caps losses at winnings.");
  return { gamblingLossesCents, otherItemizedCents };
}

export function scheduleABaseInputs(data: Fields) {
  const gifts = data.group("scha_gft");
  const cashCarryAndRestricted = sumSafeCents(["cash30", "cash30CO", "cash60CO"].map((key) => gifts.dollars(key)));
  const noncashCarryAndRestricted = sumSafeCents(
    ["nonCash30", "nonCash30CO", "noncash50CO", "contrib30CapGain", "contrib30CapGainCO"].map((key) => gifts.dollars(key)),
  );
  if (cashCarryAndRestricted || noncashCarryAndRestricted)
    data.warnings.push("Charitable categories combined for estimation. Verify separate AGI limits and carryover eligibility.");
  const charitableCashCents = sumSafeCents([
    gifts.dollars("cash60"),
    gifts.dollars("qualifiedContrCash"),
    gifts.dollars("qualifiedContrCashCO"),
    cashCarryAndRestricted,
  ]);
  const charitableNonCashCents = sumSafeCents([gifts.dollars("nonCash50"), noncashCarryAndRestricted]);
  gifts.finish();
  const property = data.group("scha_tax");
  const personalPropertyTaxesCents = property.dollars("taxPP");
  const realEstateTaxesCents = property.dollars("taxRE");
  const stateAndLocalGeneralSalesTaxCents = property.dollars("salesTaxesPaid");
  const otherTaxesCents = property.dollars("taxAmt1");
  const election = property.value("stateTaxOrSalesTax");
  const stateTaxOrSalesTaxElection: "G" | "L" | undefined = election === "G" || election === "L" ? election : undefined;
  property.ignore("taxType1");
  property.finish();
  const medical = data.group("med_exp");
  const medicalExpensesCents = sumSafeCents(
    ["TP", "SP", "Dep"].flatMap((suffix) => [
      medical.dollars(`medExpDrDentist${suffix}`),
      medical.dollars(`medExpPrescYesSCHA${suffix}`),
      medical.dollars(`medExpInsYesHSA${suffix}`),
    ]),
  );
  medical.finish();
  return {
    charitableCashCents,
    charitableNonCashCents,
    personalPropertyTaxesCents,
    realEstateTaxesCents,
    stateAndLocalGeneralSalesTaxCents,
    otherTaxesCents,
    medicalExpensesCents,
    stateTaxOrSalesTaxElection,
  };
}

export function disasterLoss(data: Fields) {
  const events = data.list("f4684caslist");
  const assets = data.list("f4684list");
  if (!events.length) return undefined;
  data.warnings.push("Only personal qualified-disaster losses mapped. Verify FEMA eligibility and other casualty losses.");
  let recognizedGainsCents = 0;
  const netLossesCents = sumSafeCents(
    events.map((event, index) => {
      if (event.value("lossType") !== "Q" || !event.value("FEMADisasterDecNum")) return 0;
      const eventAssets = assets.filter((a) => String(a.value("casualtyInstance")) === String(index + 1) && a.value("propertyUse") === "P");
      for (const a of eventAssets) {
        const derivedGainCents = Math.max(0, sumSafeCents([a.dollars("insurance"), -a.dollars("cost")]));
        const explicitGainCents = sumSafeCents([a.dollars("recognizedGain"), a.dollars("casualtyGain"), a.dollars("gain")]);
        recognizedGainsCents = sumSafeCents([recognizedGainsCents, Math.max(derivedGainCents, explicitGainCents)]);
      }
      const losses = eventAssets.map((a) => {
        const decline = Math.max(0, sumSafeCents([a.dollars("beforeFMV"), -a.dollars("afterFMV")]));
        return Math.max(0, sumSafeCents([Math.min(a.dollars("cost"), decline), -a.dollars("insurance")]));
      });
      return Math.max(0, sumSafeCents([...losses, -50_000]));
    }),
  );
  if (recognizedGainsCents > netLossesCents) {
    data.warnings.push(
      "Recognized casualty gains exceed qualified disaster losses; the excess gain is not mapped as income and requires review on Form 4684/Schedule D.",
    );
    return 0;
  }
  return sumSafeCents([netLossesCents, -recognizedGainsCents]);
}
