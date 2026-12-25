import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { calculateCapitalLossSpecial } from "../../src/tax/capital-loss-special.ts";
import { calculateForm6252 } from "../../src/tax/form-6252.ts";
import { calculateForm8824 } from "../../src/tax/form-8824.ts";
import { calculateInvoluntaryConversion, form4684GainOffsetsFor } from "../../src/tax/involuntary-conversion.ts";
import { applySection1045ToLots } from "../../src/tax/section-1045.ts";
import { EQUITY_PLAN_LABEL, equityCompShortfallWarnings, equityIncomeThisYear, section83iW2Warnings } from "../../src/tax/section-83i.ts";

const CONVERSION_PROPERTY_TYPES = ["principal_residence", "business_or_investment", "condemned_real_property", "other_personal"];
const ISSUER_SOURCES = { "Issuer Inc": 1, SYM: 2, "Described stock": 3, "New Issuer Inc": 4 };

const isoDate = (value) =>
  Array.isArray(value) ? value.map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0")).join("-") : (value ?? undefined);
const hasWarning = (warnings, code) => warnings.some((w) => w.code === code);
const countWarnings = (warnings, code) => warnings.filter((w) => w.code === code).length;

function centsInMessage(message) {
  const [, sign, dollars, cents] = /(-?)\$([\d,]+)\.(\d\d)/.exec(message);
  return Number(`${sign}${dollars.replaceAll(",", "")}${cents}`);
}

function warningCents(warnings, code) {
  const found = warnings.find((w) => w.code === code);
  return found ? centsInMessage(found.message) : -1;
}

function electionWindowReason(warnings) {
  const found = warnings.find((w) => w.code === "SECTION_83I_ELECTION_WINDOW_EXCEEDED");
  if (!found) return 0;
  if (found.message.includes("has an invalid section83iElectionDate")) return 1;
  if (found.message.includes("has no readable acquisition date")) return 2;
  if (found.message.includes("before acquiredDate")) return 3;
  if (found.message.includes("more than 30 days after acquiredDate")) return 4;
  return -1;
}

function evalSection83i(c) {
  const facts = c.facts.map((plan, idx) => ({ id: `f-${idx}`, lotId: `lot-${idx}`, plan }));
  const lotAcquiredDateById = new Map();
  if (c.election) {
    facts.push({
      id: "f-elec",
      lotId: "lot-elec",
      plan: c.election.plan,
      ...(c.election.factAcq !== undefined ? { acquiredDate: c.election.factAcq } : {}),
      ...(c.election.elec !== undefined ? { section83iElectionDate: c.election.elec } : {}),
    });
    if (c.election.lotAcq !== undefined) lotAcquiredDateById.set("lot-elec", c.election.lotAcq);
  }
  const w2 = section83iW2Warnings(c.gg, c.hh, facts, lotAcquiredDateById.size > 0 ? lotAcquiredDateById : undefined);
  const [rsu, espp, iso, nso, deferred] = c.shortfalls;
  const shortfall = equityCompShortfallWarnings({ rsu, espp, iso, nso, "83i": deferred });
  const planCents = (plan) => {
    const found = shortfall.find((w) => w.message.startsWith(`${EQUITY_PLAN_LABEL[plan]} ordinary income`));
    return found ? centsInMessage(found.message) : -1;
  };
  let incomeThisYear = -1;
  if (c.income) {
    const incFact = {
      id: "f-inc",
      lotId: "lot-inc",
      plan: c.income.plan,
      ...(c.income.factAcq !== undefined ? { acquiredDate: c.income.factAcq } : {}),
      ...(c.income.elec !== undefined ? { section83iElectionDate: c.income.elec } : {}),
      ...(c.income.incl !== undefined ? { section83iInclusionDate: c.income.incl } : {}),
    };
    const incLot = {
      id: "lot-inc",
      dateSold: c.income.sold,
      ...(c.income.lotAcq !== undefined ? { dateAcquired: c.income.lotAcq } : {}),
    };
    incomeThisYear = equityIncomeThisYear(incFact, incLot) ? 1 : 0;
  }
  return {
    hhReportedCents: warningCents(w2, "SECTION_83I_DEFERRED_INCOME_TRACKING"),
    ggReportedCents: warningCents(w2, "SECTION_83I_BOX12_GG_INCLUDED"),
    rsuShortfallCents: planCents("rsu"),
    esppShortfallCents: planCents("espp"),
    isoShortfallCents: planCents("iso"),
    nsoShortfallCents: planCents("nso"),
    "83iShortfallCents": planCents("83i"),
    codeVCount: shortfall.filter((w) => w.message.includes("Code V ")).length,
    codeGGCount: shortfall.filter((w) => w.message.includes("Code GG ")).length,
    electionWindowReason: electionWindowReason(w2),
    incomeThisYear,
  };
}

function evalCapitalLossSpecial(c) {
  const worthless = c.worthless?.map((entry) => ({
    description: "Worthless stock",
    costBasisCents: entry.basis,
    ...(entry.date !== undefined ? { dateAcquired: isoDate(entry.date) } : {}),
    ...(entry.term !== undefined ? { term: entry.term } : {}),
  }));
  const debts = c.debts?.map((entry) => ({
    debtorName: "Debtor",
    basisCents: entry.basis,
    ...(entry.desc !== undefined ? { description: entry.desc } : {}),
    ...(entry.loaned ? { dateLoaned: "2022-04-01" } : {}),
  }));
  const ev = calculateCapitalLossSpecial(worthless, debts, c.year, makeLineMath(c.mode));
  const r = ev?.result;
  const warnings = ev?.warnings ?? [];
  return {
    present: ev !== undefined,
    worthlessShortTermLossCents: r ? r.worthlessShortTermLossCents : 0,
    worthlessLongTermLossCents: r ? r.worthlessLongTermLossCents : 0,
    badDebtShortTermLossCents: r ? r.badDebtShortTermLossCents : 0,
    scheduleDShortTermLossCents: r ? r.scheduleDShortTermLossCents : 0,
    scheduleDLongTermLossCents: r ? r.scheduleDLongTermLossCents : 0,
    worthlessWarningCents: warningCents(warnings, "SECTION_165G_WORTHLESS_SECURITIES"),
    badDebtWarningCents: warningCents(warnings, "SECTION_166D_BAD_DEBT_STATEMENT"),
    worthless: (r?.worthlessSecurities ?? []).map((row) => ({
      isLong: row.term === undefined ? null : row.term === "long",
      lossCents: row.lossCents,
      hasDate: row.dateAcquired !== undefined,
      deemedYear: row.deemedSaleDate.endsWith("-12-31") ? Number(row.deemedSaleDate.slice(0, 4)) : null,
    })),
    debts: (r?.nonbusinessBadDebts ?? []).map((row) => ({
      lossCents: row.shortTermLossCents,
      hasDate: row.dateLoaned !== undefined,
      defaultDescription: row.description === "Nonbusiness bad debt - Debtor",
    })),
  };
}

function evalInvoluntaryConversion(c) {
  const input = {
    propertyType: CONVERSION_PROPERTY_TYPES[c.kind],
    isFederallyDeclaredDisaster: c.disaster,
    ...(c.conversionYear !== undefined ? { conversionYear: c.conversionYear } : {}),
    insuranceOrCondemnationProceedsCents: c.gross ?? 0,
    unscheduledContentsProceedsCents: c.unscheduled ?? 0,
    adjustedBasisCents: c.basis ?? 0,
    conversionExpensesCents: c.expenses ?? 0,
    replacementPropertyCostCents: c.replacement ?? 0,
    electDeferral: c.elect ?? true,
    term: c.short ? "short" : "long",
    ...(c.entered121 !== undefined ? { irc121ExclusionCents: c.entered121 } : {}),
  };
  const ev = calculateInvoluntaryConversion(
    c.absent ? undefined : input,
    taxParamsFor(c.year, c.status),
    makeLineMath(c.mode),
    c.homeSale121 !== undefined ? { excludedGainCents: c.homeSale121 } : undefined,
  );
  const offsets = form4684GainOffsetsFor(ev?.result, c.askShort ? "short" : "long");
  if (!ev) return { present: false, ...offsets };
  const { propertyType, isFederallyDeclaredDisaster, electDeferral, ...amounts } = ev.result;
  if (propertyType !== input.propertyType || isFederallyDeclaredDisaster !== c.disaster || electDeferral !== input.electDeferral) {
    throw new Error("involuntary conversion echoes the wrong election");
  }
  return {
    present: true,
    ...amounts,
    ineligibleContentsWarning: hasWarning(ev.warnings, "IRC_1033H_UNSCHEDULED_CONTENTS_INELIGIBLE"),
    deadlineWarningCents: warningCents(ev.warnings, "IRC_1033_REPLACEMENT_DEADLINE"),
    ...offsets,
  };
}

function evalForm6252(c) {
  const input = {
    sellingPriceCents: c.selling ?? 0,
    mortgagesAssumedCents: c.mortgage ?? 0,
    adjustedBasisCents: c.basis ?? 0,
    sellingExpensesCents: c.expenses ?? 0,
    depreciationRecaptureCents: c.recapture ?? 0,
    paymentsReceivedCurrentYearCents: c.current ?? 0,
    priorYearPaymentsReceivedCents: c.prior ?? 0,
    isYearOfSale: c.saleYear ?? true,
    term: c.short ? "short" : "long",
    propertyType: "capital",
    unrecapturedSection1250GainCents: c.s1250 ?? 0,
    rate28GainCents: c.rate28 ?? 0,
    relatedParty: c.relatedParty ?? false,
    ...(c.ratioPpm !== undefined ? { priorYearGrossProfitRatio: c.ratioPpm / 1_000_000 } : {}),
    ...(c.percentPpm !== undefined ? { priorYearGrossProfitPercent: c.percentPpm / 10_000 } : {}),
  };
  const ev = calculateForm6252(c.absent ? undefined : input, makeLineMath(c.mode));
  if (!ev) return { present: false };
  const { isYearOfSale, term, propertyType, grossProfitRatio, ...amounts } = ev.result;
  if (isYearOfSale !== input.isYearOfSale || term !== input.term || propertyType !== input.propertyType) {
    throw new Error("Form 6252 echoes the wrong sale facts");
  }
  return {
    present: true,
    ...amounts,
    grossProfitRatioPpm: Math.round(grossProfitRatio * 1_000_000),
    lossWarningCents: warningCents(ev.warnings, "FORM_6252_INSTALLMENT_LOSS_INELIGIBLE"),
    relatedPartyWarning: hasWarning(ev.warnings, "FORM_6252_RELATED_PARTY_DISPOSITION_RULE"),
  };
}

function section1045Lot(lot, index) {
  return {
    id: `lot-${index}`,
    description: "Described stock",
    proceedsCents: lot.proceeds,
    costBasisCents: lot.basis,
    washSaleDisallowedCents: 0,
    ...(lot.acquired ? { dateAcquired: isoDate(lot.acquired) } : {}),
    ...(lot.qsbsAcquired ? { qsbsAcquiredDate: isoDate(lot.qsbsAcquired) } : {}),
    ...(lot.sold ? { dateSold: isoDate(lot.sold) } : {}),
    ...(lot.replaced ? { section1045ReplacementDate: isoDate(lot.replaced) } : {}),
    ...(lot.cost !== undefined ? { section1045RolloverCostCents: lot.cost } : {}),
    ...(lot.qsbs !== undefined ? { isQsbs: lot.qsbs } : {}),
    ...(lot.issuer ? { qsbsIssuer: "Issuer Inc" } : {}),
    ...(lot.symbol ? { symbol: "SYM" } : {}),
    ...(lot.newIssuer ? { section1045ReplacementIssuer: "New Issuer Inc" } : {}),
    ...(lot.adjustment !== undefined ? { adjustmentCents: lot.adjustment } : {}),
    ...(lot.code !== undefined ? { adjustmentCode: lot.code } : {}),
  };
}

function evalSection1045(c) {
  const ev = applySection1045ToLots(c.lots.map(section1045Lot));
  return {
    lots: ev.lots.map((lot) => ({
      adjustmentCents: lot.adjustmentCents ?? 0,
      codeB: (lot.adjustmentCode ?? "").includes("B"),
      codeR: (lot.adjustmentCode ?? "").includes("R"),
    })),
    summary: ev.summary
      ? {
          ...ev.summary,
          lots: ev.summary.lots.map((row) => ({
            realizedGainCents: row.realizedGainCents,
            replacementCostCents: row.replacementCostCents,
            deferredGainCents: row.deferredGainCents,
            recognizedGainCents: row.recognizedGainCents,
            replacementAdjustedBasisCents: row.replacementAdjustedBasisCents,
            within60DayWindow: row.within60DayWindow,
            heldMoreThanSixMonths: row.heldMoreThanSixMonths,
            qualified: row.qualified,
            relinquishedSource: ISSUER_SOURCES[row.relinquishedIssuer],
            replacementSource: ISSUER_SOURCES[row.replacementIssuer],
            hasTackedDate: row.tackedHoldingStartDate !== undefined,
            hasReplacementDate: row.replacementDate !== undefined,
          })),
        }
      : null,
    warnings: {
      notQsbs: countWarnings(ev.warnings, "SECTION_1045_NOT_QSBS"),
      holding: countWarnings(ev.warnings, "SECTION_1045_HOLDING_PERIOD_SHORT"),
      window: countWarnings(ev.warnings, "SECTION_1045_WINDOW_EXCEEDED"),
      statementCents: warningCents(ev.warnings, "SECTION_1045_ROLLOVER_STATEMENT"),
    },
  };
}

function evalForm8824(c) {
  const input = {
    relinquishedBasisCents: c.basis ?? 0,
    likeKindFmvReceivedCents: c.fmv ?? 0,
    cashBootReceivedCents: c.cash ?? 0,
    bootPaidCents: c.paid ?? 0,
    liabilitiesRelievedCents: c.relieved ?? 0,
    liabilitiesAssumedCents: c.assumed ?? 0,
    exchangeExpensesCents: c.expenses ?? 0,
    propertyType: "section1231",
    term: c.short ? "short" : "long",
    isRealProperty: c.real ?? true,
    relatedParty: c.relatedParty ?? false,
    combinedSection121Exclusion: c.combined ?? false,
    ...(c.cap !== undefined ? { section121ExclusionCapCents: c.cap } : {}),
    depreciationRecaptureCents: c.recapture ?? 0,
    unrecapturedSection1250GainCents: c.s1250 ?? 0,
  };
  const context = c.contextCap !== undefined ? { applicableCapCents: c.contextCap } : undefined;
  const ev = calculateForm8824(c.absent ? undefined : input, makeLineMath(c.mode), context);
  if (!ev) return { present: false };
  const { propertyType, term, isRealProperty, ...amounts } = ev.result;
  if (propertyType !== input.propertyType || term !== input.term || isRealProperty !== input.isRealProperty) {
    throw new Error("Form 8824 echoes the wrong exchange facts");
  }
  return {
    present: true,
    ...amounts,
    lossWarningCents: warningCents(ev.warnings, "FORM_8824_LOSS_NOT_RECOGNIZED"),
    personalPropertyWarning: hasWarning(ev.warnings, "FORM_8824_NON_REAL_PROPERTY_INELIGIBLE"),
    combinedWarning: hasWarning(ev.warnings, "FORM_8824_SECTION_121_COMBINED_EXCHANGE"),
    relatedPartyWarning: hasWarning(ev.warnings, "FORM_8824_RELATED_PARTY_EXCHANGE"),
  };
}

export function runCapitalDeferralSync(extraForms) {
  return {
    capitalLossSpecial: (extraForms.capitalLossSpecial ?? []).map(evalCapitalLossSpecial),
    form6252: (extraForms.form6252 ?? []).map(evalForm6252),
    form8824: (extraForms.form8824 ?? []).map(evalForm8824),
    involuntaryConversion: (extraForms.involuntaryConversion ?? []).map(evalInvoluntaryConversion),
    section1045: (extraForms.section1045 ?? []).map(evalSection1045),
    section83i: (extraForms.section83i ?? []).map(evalSection83i),
  };
}
