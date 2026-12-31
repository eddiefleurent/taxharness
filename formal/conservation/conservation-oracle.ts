import type { Form1098Record, Form3921Record, Form3922Record } from "../../src/ai/extracted.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type {
  CapitalLot,
  Form1099Div,
  Form1099Int,
  Form1099Misc,
  Form1099Nec,
  Form1099R,
  TaxReturnInputDraft,
  W2,
} from "../../src/tax/core/schemas.js";
import {
  extendedEngineRecord,
  extendedTaxInputPatch,
  isExtendedKind,
  projectExtended,
} from "./conservation-oracle-extended.js";
import {
  TAX_YEAR,
  add,
  clean,
  importIdentity,
  same,
  sourceIdentity,
  type EngineRecord,
  type Kind,
  type Observation,
} from "./conservation-types.js";

export function wageParts(wages: number) {
  return {
    box1WagesCents: wages,
    box2FedWithheldCents: Math.trunc(wages / 10),
    box3SsWagesCents: wages,
    box4SsWithheldCents: Math.floor((wages * 620 + 5_000) / 10_000),
    box5MedicareWagesCents: wages,
    box6MedicareWithheldCents: Math.floor((wages * 145 + 5_000) / 10_000),
    box16StateWagesCents: wages,
    box17StateWithheldCents: Math.trunc((wages * 4) / 100),
  };
}

export const FORM_1098_PRINCIPAL_CENTS = 45_000_000;
export const FORM_1098_PMI_CENTS = 120_000;

export function engineRecord(o: Observation): EngineRecord {
  if (isExtendedKind(o.kind)) return extendedEngineRecord({ ...o, kind: o.kind });
  switch (o.kind) {
    case "w2": return w2Record(o);
    case "1099_int": return intRecord(o);
    case "1099_div": return divRecord(o);
    case "1099_b":
    case "crypto": return lotRecord(o);
    case "form_3921": return {
      id: `oracle-${o.obsId}`, corporation: o.party, dateGranted: "2022-01-15", dateExercised: "2025-03-10",
      exercisePricePerShareMicros: 10_000_000, fmvPerShareAtExerciseMicros: 50_000_000, sharesTransferred: o.amountCents,
      bargainElementCents: 4_000 * o.amountCents,
    };
    case "form_3922": return {
      id: `oracle-${o.obsId}`, corporation: o.party, dateGranted: "2024-06-01", datePurchased: "2025-06-01",
      fmvAtGrantMicros: 55_000_000, fmvAtPurchaseMicros: 60_000_000, purchasePricePerShareMicros: 51_000_000,
      sharesTransferred: o.amountCents, dateTitleTransferred: "2025-06-02", discountCents: 900 * o.amountCents,
    };
    case "form_1098": return {
      id: `oracle-${o.obsId}`, lender: o.party,
      box1MortgageInterestCents: o.amountCents,
      box2OutstandingPrincipalCents: FORM_1098_PRINCIPAL_CENTS,
      box5MortgageInsurancePremiumsCents: FORM_1098_PMI_CENTS,
      box6PointsPaidCents: 30_050, box10PropertyTaxesCents: 250_049,
    };
    case "1099_r": return form1099RRecord(o);
    case "1099_nec": return form1099NecRecord(o);
    case "1099_misc": return form1099MiscRecord(o);
  }
}

function w2Record(o: Observation): W2 {
  const boxes = wageParts(o.amountCents);
  return {
    id: `oracle-${o.obsId}`,
    owner: o.owner ?? "primary",
    employer: o.party,
    box1WagesCents: boxes.box1WagesCents,
    box2FedWithheldCents: boxes.box2FedWithheldCents,
    box3SsWagesCents: boxes.box3SsWagesCents,
    socialSecurityTaxWithheldCents: boxes.box4SsWithheldCents,
    box5MedicareWagesCents: boxes.box5MedicareWagesCents,
    box6MedicareWithheldCents: boxes.box6MedicareWithheldCents,
    box7SocialSecurityTipsCents: 0,
    state: "NC",
    box16StateWagesCents: boxes.box16StateWagesCents,
    box17StateWithheldCents: boxes.box17StateWithheldCents,
    box12: [],
  };
}

function intRecord(o: Observation): Form1099Int {
  return {
    id: `oracle-${o.obsId}`,
    payer: o.party,
    box1InterestCents: o.amountCents,
    box3UsTreasuryInterestCents: 0,
    box4FedWithheldCents: 0,
    box8TaxExemptInterestCents: 0,
  };
}

function divRecord(o: Observation): Form1099Div {
  return {
    id: `oracle-${o.obsId}`,
    payer: o.party,
    box1aOrdinaryDividendsCents: o.amountCents,
    box1bQualifiedDividendsCents: 0,
    box2aCapitalGainDistCents: 0,
    box4FedWithheldCents: 0,
    section199aDividendsCents: 0,
    box7ForeignTaxPaidCents: 0,
    exemptInterestDividendsCents: 0,
    box13SpecifiedPrivateActivityBondInterestCents: 0,
    usTreasuryDividendCents: 0,
  };
}

function lotRecord(o: Observation): CapitalLot {
  return {
    id: `oracle-${o.obsId}`,
    source: o.kind === "crypto" ? "crypto" : "1099-b",
    broker: o.party,
    description: `ASSET ${o.party}`,
    term: "short",
    covered: o.kind !== "crypto",
    dateAcquired: "01/15/2025",
    dateSold: "06/15/2025",
    proceedsCents: o.amountCents,
    costBasisCents: 1_000_000,
    washSaleDisallowedCents: 0,
  };
}

function form1099RRecord(o: Observation): Form1099R {
  return {
    id: `oracle-${o.obsId}`,
    payer: o.party,
    owner: o.owner ?? "primary",
    box1GrossDistributionCents: o.amountCents,
    box2aTaxableAmountCents: o.amountCents,
    box2bTaxableAmountNotDetermined: false,
    box4FedWithheldCents: Math.trunc(o.amountCents / 10),
    box7DistributionCode: "7",
    iraSepSimple: false,
    isRothConversion: false,
    earlyDistributionException: false,
    state: "NC",
  };
}

function form1099NecRecord(o: Observation): Form1099Nec {
  return {
    id: `oracle-${o.obsId}`,
    payer: o.party,
    owner: o.owner ?? "primary",
    box1NonemployeeCompensationCents: o.amountCents,
    box4FedWithheldCents: 0,
    state: "NC",
  };
}

function form1099MiscRecord(o: Observation): Form1099Misc {
  return {
    id: `oracle-${o.obsId}`,
    payer: o.party,
    owner: o.owner ?? "primary",
    box1RentsCents: 0,
    box2RoyaltiesCents: 0,
    box3OtherIncomeCents: o.amountCents,
    box4FedWithheldCents: 0,
    box5FishingBoatProceedsCents: 0,
    box6MedicalHealthCarePaymentsCents: 0,
    box8SubstitutePaymentsCents: 0,
    subjectToSeTax: false,
    state: "NC",
  };
}

function isW2(r: EngineRecord): r is W2 {
  return "box1WagesCents" in r;
}
function isForm1099Int(r: EngineRecord): r is Form1099Int {
  return "box1InterestCents" in r;
}
function isForm1099Div(r: EngineRecord): r is Form1099Div {
  return "box1aOrdinaryDividendsCents" in r;
}
function isCapitalLot(r: EngineRecord): r is CapitalLot {
  return "proceedsCents" in r;
}
function isForm3921(r: EngineRecord): r is Form3921Record {
  return "bargainElementCents" in r;
}
function isForm3922(r: EngineRecord): r is Form3922Record {
  return "discountCents" in r;
}
function isForm1098(r: EngineRecord): r is Form1098Record {
  return "box1MortgageInterestCents" in r;
}
function isForm1099R(r: EngineRecord): r is Form1099R {
  return "box1GrossDistributionCents" in r;
}
function isForm1099Nec(r: EngineRecord): r is Form1099Nec {
  return "box1NonemployeeCompensationCents" in r;
}
function isForm1099Misc(r: EngineRecord): r is Form1099Misc {
  return "box1RentsCents" in r;
}

function canonicalDate(date: string | undefined): string | null {
  if (!date) return null;
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date.trim());
  if (!match) return date.trim();
  const [, month = "", day = "", year = ""] = match;
  return `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

export function project(kind: Kind, record: EngineRecord): string {
  if (isExtendedKind(kind)) return projectExtended(kind, record);
  switch (kind) {
    case "w2": {
      if (!isW2(record)) throw new Error("expected W2 record");
      const w = record;
      return JSON.stringify([
        w.employer,
        w.owner,
        w.box1WagesCents,
        w.box2FedWithheldCents,
        w.box3SsWagesCents,
        w.socialSecurityTaxWithheldCents,
        w.box5MedicareWagesCents ?? null,
        w.box6MedicareWithheldCents,
        w.state.trim().toUpperCase(),
        w.box16StateWagesCents,
        w.box17StateWithheldCents,
      ]);
    }
    case "1099_int": {
      if (!isForm1099Int(record)) throw new Error("expected Form1099Int record");
      const f = record;
      return JSON.stringify([
        f.payer,
        f.box1InterestCents,
        f.box2EarlyWithdrawalPenaltyCents ?? 0,
        f.box3UsTreasuryInterestCents,
        f.box4FedWithheldCents,
        f.box8TaxExemptInterestCents,
      ]);
    }
    case "1099_div": {
      if (!isForm1099Div(record)) throw new Error("expected Form1099Div record");
      const f = record;
      return JSON.stringify([
        f.payer,
        f.box1aOrdinaryDividendsCents,
        f.box1bQualifiedDividendsCents,
        f.box2aCapitalGainDistCents,
        f.box4FedWithheldCents,
        f.section199aDividendsCents,
        f.box7ForeignTaxPaidCents,
        f.exemptInterestDividendsCents,
        f.usTreasuryDividendCents,
      ]);
    }
    case "crypto":
    case "1099_b": {
      if (!isCapitalLot(record)) throw new Error("expected CapitalLot record");
      const l = record;
      return JSON.stringify([
        l.source,
        l.broker,
        l.description,
        l.term,
        l.covered,
        canonicalDate(l.dateAcquired),
        canonicalDate(l.dateSold),
        l.proceedsCents,
        l.costBasisCents,
        l.washSaleDisallowedCents,
      ]);
    }
    case "form_3921": {
      if (!isForm3921(record)) throw new Error("expected Form3921Record");
      const f = record;
      return JSON.stringify([
        f.corporation, f.dateGranted, f.dateExercised, f.exercisePricePerShareMicros,
        f.fmvPerShareAtExerciseMicros, f.sharesTransferred, f.bargainElementCents, f.pricesIncomplete ?? false,
      ]);
    }
    case "form_3922": {
      if (!isForm3922(record)) throw new Error("expected Form3922Record");
      const f = record;
      return JSON.stringify([
        f.corporation, f.dateGranted, f.datePurchased, f.dateTitleTransferred, f.fmvAtGrantMicros,
        f.fmvAtPurchaseMicros, f.purchasePricePerShareMicros, f.sharesTransferred, f.discountCents, f.pricesIncomplete ?? false,
      ]);
    }
    case "form_1098": {
      if (!isForm1098(record)) throw new Error("expected Form1098Record");
      const f = record;
      return JSON.stringify([
        f.lender,
        f.box1MortgageInterestCents,
        f.box2OutstandingPrincipalCents ?? 0,
        f.box5MortgageInsurancePremiumsCents ?? 0,
        f.box6PointsPaidCents,
        f.box10PropertyTaxesCents,
      ]);
    }
    case "1099_r": {
      if (!isForm1099R(record)) throw new Error("expected Form1099R record");
      const f = record;
      return JSON.stringify([
        f.payer,
        f.owner ?? "primary",
        f.box1GrossDistributionCents,
        f.box2aTaxableAmountCents ?? null,
        f.box4FedWithheldCents,
        f.box7DistributionCode,
        f.iraSepSimple,
        f.isRothConversion,
      ]);
    }
    case "1099_nec": {
      if (!isForm1099Nec(record)) throw new Error("expected Form1099Nec record");
      const f = record;
      return JSON.stringify([
        f.payer,
        f.owner,
        f.box1NonemployeeCompensationCents,
        f.box4FedWithheldCents,
      ]);
    }
    case "1099_misc": {
      if (!isForm1099Misc(record)) throw new Error("expected Form1099Misc record");
      const f = record;
      return JSON.stringify([
        f.payer,
        f.owner ?? "primary",
        f.box1RentsCents,
        f.box2RoyaltiesCents,
        f.box3OtherIncomeCents,
        f.box4FedWithheldCents,
        f.box5FishingBoatProceedsCents,
        f.box6MedicalHealthCarePaymentsCents,
        f.box6SubjectToSeTax ?? null,
        f.box8SubstitutePaymentsCents,
        f.subjectToSeTax,
      ]);
    }
  }
}

export function tagsOf(expected: Map<string, number>, predicted: Map<string, number>): string[] {
  if (same(expected, predicted)) return [];
  const keys = new Set([...expected.keys(), ...predicted.keys()]);
  let dropped = false;
  let extra = false;
  for (const key of keys) {
    const want = expected.get(key) ?? 0;
    const pred = predicted.get(key) ?? 0;
    if (pred < want) dropped = true;
    if (pred > want) extra = true;
  }
  const tags: string[] = [];
  if (dropped) tags.push("F-PARTY");
  if (extra) tags.push("F-PDF-TXF");
  return tags;
}

export function classify(
  expected: Map<string, number>,
  predicted: Map<string, number>,
  actual: Map<string, number>,
): { verdict: "conserved" | "known" | "changed" | "unexpected"; tags: string[] } {
  const tags = tagsOf(expected, predicted);
  if (same(actual, expected) && same(actual, predicted)) return { verdict: "conserved", tags: [] };
  if (same(actual, predicted) && tags.length > 0) return { verdict: "known", tags };
  if (same(actual, expected) && tags.length > 0) return { verdict: "changed", tags };
  return { verdict: "unexpected", tags };
}

function lifecycleSurvivors(observations: Observation[]): Observation[] {
  const nonVoid = observations.filter((o) => o.lifecycle !== "void");
  const latestCorrectedKey = new Map<string, string>();
  const correctedGroupKey = (o: Observation): string => o.statement ?? o.obsId;
  for (const o of nonVoid) {
    if (o.lifecycle === "corrected") latestCorrectedKey.set(o.sourceId, correctedGroupKey(o));
  }
  if (latestCorrectedKey.size === 0) return nonVoid;
  return nonVoid.filter((o) => {
    const latest = latestCorrectedKey.get(o.sourceId);
    if (latest === undefined) return true;
    return o.lifecycle === "corrected" && correctedGroupKey(o) === latest;
  });
}

export function expectedCounts(kind: Kind, observations: Observation[], recordFor: (o: Observation) => EngineRecord): Map<string, number> {
  const survivors = lifecycleSurvivors(observations);
  const variants = new Map<string, Set<string>>();
  for (const observation of survivors) {
    const fingerprint = project(kind, recordFor(observation));
    const identity = sourceIdentity(observation);
    const set = variants.get(identity) ?? new Set<string>();
    set.add(fingerprint);
    variants.set(identity, set);
  }
  const counts = new Map<string, number>();
  for (const set of variants.values()) for (const fingerprint of set) add(counts, fingerprint);
  return counts;
}

export function predictedCounts(kind: Kind, order: Observation[], recordFor: (o: Observation) => EngineRecord): Map<string, number> {
  const survivors = lifecycleSurvivors(order);
  const counts = new Map<string, number>();
  const seen = new Set<string>();
  const dedupesAcrossChannel = kind === "1099_int" || kind === "1099_div" || kind === "1099_b";
  for (const observation of survivors) {
    const record = recordFor(observation);
    const identity = dedupesAcrossChannel ? sourceIdentity(observation) : importIdentity(observation);
    const key = JSON.stringify([identity, project(kind, record)]);
    if (seen.has(key)) continue;
    seen.add(key);
    add(counts, project(kind, record));
  }
  return counts;
}

export function actualCounts(kind: Kind, records: readonly EngineRecord[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) add(counts, project(kind, record));
  return counts;
}

export function supplementalTaxInput(kind: Kind, records: EngineRecord[]): Pick<TaxReturnInputDraft, "isoBargainElementCents" | "scheduleA"> {
  const iso = kind === "form_3921" ? records.filter(isForm3921) : [];
  const mortgages = kind === "form_1098" ? records.filter(isForm1098) : [];
  const w2s = kind === "w2" ? records.filter(isW2) : [];
  const stateWithheld = sumSafeCents(w2s.map((w) => w.box17StateWithheldCents));
  const mortgageAverageBalanceCents = sumSafeCents(mortgages.map((f) => f.box2OutstandingPrincipalCents ?? 0));
  const mortgageInsurancePremiumsCents = sumSafeCents(mortgages.map((f) => f.box5MortgageInsurancePremiumsCents ?? 0));
  const hasScheduleA = mortgages.length > 0 || stateWithheld > 0;
  return {
    isoBargainElementCents: sumSafeCents(iso.map((f) => f.bargainElementCents)),
    ...(hasScheduleA && {
      scheduleA: {
        mortgageInterestCents: sumSafeCents(mortgages.flatMap((f) => [f.box1MortgageInterestCents, f.box6PointsPaidCents])),
        ...(mortgageAverageBalanceCents > 0 ? { mortgageAverageBalanceCents } : {}),
        ...(mortgageInsurancePremiumsCents > 0 ? { mortgageInsurancePremiumsCents } : {}),
        realEstateTaxesCents: sumSafeCents(mortgages.map((f) => f.box10PropertyTaxesCents)),
        ...(stateWithheld > 0 ? { stateAndLocalTaxesCents: stateWithheld } : {}),
      },
    }),
  };
}

const EXPECTED_SYNTHETIC_ENGINE_WARNINGS = new Set([
  "FORM_1099K_CLASSIFICATION_REVIEW",
  "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
]);

export function nonAdvisoryWarnings<T extends { code: string }>(warnings: readonly T[]): T[] {
  return warnings.filter(
    (warning) =>
      warningReadinessPolicy(warning.code)?.disposition !== "advisory" &&
      !EXPECTED_SYNTHETIC_ENGINE_WARNINGS.has(warning.code),
  );
}

export function canonicalTaxSignature(result: ReturnType<typeof calculateReturn>): string {
  const federal = {
    ...result.federal,
    ...(result.federal.scheduleK1Waterfall
      ? {
          scheduleK1Waterfall: {
            ...result.federal.scheduleK1Waterfall,
            rows: [...result.federal.scheduleK1Waterfall.rows]
              .map(({ id: _id, ...row }) => row)
              .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
          },
        }
      : {}),
    ...(result.federal.form8582
      ? {
          form8582: {
            ...result.federal.form8582,
            activities: [...result.federal.form8582.activities]
              .map(({ id: _id, sourceIndex: _idx, ...activity }) => activity)
              .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
          },
        }
      : {}),
    ...(result.federal.form8863
      ? {
          form8863: {
            ...result.federal.form8863,
            students: [...result.federal.form8863.students]
              .map(({ id: _id, ...student }) => student)
              .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
          },
        }
      : {}),
    ...(result.federal.form1099Q
      ? {
          form1099Q: {
            ...result.federal.form1099Q,
            forms: [...result.federal.form1099Q.forms].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
          },
        }
      : {}),
  };
  return JSON.stringify({ federal, state: result.state });
}

export function taxOf(kind: Kind, records: EngineRecord[]): { signature: string; agiCents: number; totalTaxCents: number } {
  const extendedPatch = isExtendedKind(kind) ? extendedTaxInputPatch(kind, records) : {};
  const input = {
    taxYear: TAX_YEAR,
    filingStatus: "mfj" as const,
    roundingMode: "cents" as const,
    state: "NC" as const,
    w2s: kind === "w2" ? records.filter(isW2) : [],
    form1099Ints: kind === "1099_int" ? records.filter(isForm1099Int) : [],
    form1099Divs: kind === "1099_div" ? records.filter(isForm1099Div) : [],
    capitalLots: kind === "1099_b" || kind === "crypto" ? records.filter(isCapitalLot) : [],
    form1099Rs: kind === "1099_r" ? records.filter(isForm1099R) : [],
    form1099Necs: kind === "1099_nec" ? records.filter(isForm1099Nec) : [],
    form1099Miscs: kind === "1099_misc" ? records.filter(isForm1099Misc) : [],
    ...extendedPatch,
    ...supplementalTaxInput(kind, records),
  };
  const result = calculateReturn(input);
  if (result.invariants.length || nonAdvisoryWarnings(result.warnings).length) {
    throw new Error(`oracle tax is not clean: ${JSON.stringify(result.invariants)} ${JSON.stringify(nonAdvisoryWarnings(result.warnings))}`);
  }
  return {
    signature: canonicalTaxSignature(result),
    agiCents: result.federal.agiCents,
    totalTaxCents: result.federal.totalTaxCents,
  };
}

export function withId(record: EngineRecord, id: string): EngineRecord {
  return "id" in record ? { ...record, id } : record;
}

export function slots(counts: Map<string, number>, protos: Map<string, EngineRecord>): EngineRecord[] {
  const records: EngineRecord[] = [];
  let n = 0;
  for (const [fingerprint, count] of [...clean(counts).entries()].sort()) {
    const proto = protos.get(fingerprint);
    if (!proto) throw new Error(`missing prototype ${fingerprint}`);
    for (let i = 0; i < count; i++) {
      n += 1;
      records.push(withId(proto, `slot-${n}`));
    }
  }
  return records;
}
