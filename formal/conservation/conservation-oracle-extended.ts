import type { Native1099C, Native1099Ltc } from "../../src/pipeline/special-forms-assembly.js";
import type { Form8962Month } from "../../src/tax/core/form-8962.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type {
  Form1098E,
  Form1099G,
  Form1099K,
  Form1099Sa,
  FormSSA1099,
  FormW2G,
  TaxReturnInputDraft,
} from "../../src/tax/core/schemas.js";
import type { Form1099Q } from "../../src/tax/core/schemas-forms.js";
import type { ScheduleK1Detail } from "../../src/tax/core/schemas-k1.js";
import type { Form8863Student } from "../../src/tax/index.js";
import {
  ADDRESS_B,
  PARTY_B,
  type EngineRecord,
  type Form1095AConservationRecord,
  type Kind,
  type Observation,
} from "./conservation-types.js";

export type ExtendedKind =
  | "1099_g"
  | "1099_k"
  | "w2_g"
  | "form_1098e"
  | "1099_q"
  | "1099_sa"
  | "ssa_1099"
  | "schedule_k1"
  | "form_1098t"
  | "form_1095a"
  | "1099_ltc"
  | "1099_c";

export function isExtendedKind(kind: Kind): kind is ExtendedKind {
  return (
    kind === "1099_g" ||
    kind === "1099_k" ||
    kind === "w2_g" ||
    kind === "form_1098e" ||
    kind === "1099_q" ||
    kind === "1099_sa" ||
    kind === "ssa_1099" ||
    kind === "schedule_k1" ||
    kind === "form_1098t" ||
    kind === "form_1095a" ||
    kind === "1099_ltc" ||
    kind === "1099_c"
  );
}

export function monthFor1095A(o: Observation): number {
  return o.party === PARTY_B || o.party === ADDRESS_B ? 2 : 1;
}

export function extendedEngineRecord(o: Observation & { kind: ExtendedKind }): EngineRecord {
  switch (o.kind) {
    case "1099_g":
      return {
        id: `oracle-${o.obsId}`,
        payerName: o.party,
        owner: o.owner ?? "primary",
        box1UnemploymentCents: o.amountCents,
        box4FederalWithholdingCents: Math.trunc(o.amountCents / 10),
        box11StateWithholdingCents: 0,
        state: "NC",
      };
    case "1099_k":
      return {
        id: `oracle-${o.obsId}`,
        payerName: o.party,
        owner: o.owner ?? "primary",
        box1aGrossAmountCents: o.amountCents,
        box4FederalWithholdingCents: 0,
        box8StateWithholdingCents: 0,
        state: "NC",
        isPersonalOrNonBusiness: false,
      };
    case "w2_g":
      return {
        id: `oracle-${o.obsId}`,
        payerName: o.party,
        owner: o.owner ?? "primary",
        box1GrossWinningsCents: o.amountCents,
        box2DateWon: "2025-05-10",
        box4FederalWithholdingCents: Math.trunc(o.amountCents / 10),
        box15StateWithholdingCents: 0,
        state: "NC",
      };
    case "form_1098e":
      return {
        id: `oracle-${o.obsId}`,
        lenderName: o.party,
        owner: o.owner ?? "primary",
        box1StudentLoanInterestCents: o.amountCents,
      };
    case "1099_q": {
      const earnings = Math.trunc(o.amountCents / 4);
      return {
        id: `oracle-${o.obsId}`,
        payerName: o.party,
        owner: o.owner ?? "primary",
        accountType: "529",
        box1GrossDistributionCents: o.amountCents,
        box2EarningsCents: earnings,
        box3BasisCents: o.amountCents - earnings,
        qualifiedEducationExpensesCents: 0,
        educationCreditClaimedExpensesCents: 0,
        penaltyExceptionAmountCents: 0,
        rothRolloverCents: 0,
        priorRothRolloverCents: 0,
      };
    }
    case "1099_sa":
      return {
        id: `oracle-${o.obsId}`,
        payerName: o.party,
        owner: o.owner ?? "primary",
        box1GrossDistributionCents: o.amountCents,
        qualifiedMedicalExpensesCents: 0,
        rolloverCents: 0,
        timelyExcessContributionWithdrawalCents: 0,
        box2EarningsOnExcessCents: 0,
        additionalTaxException: false,
        distributionCode: "1",
        accountType: "hsa",
      };
    case "ssa_1099":
      return {
        box5NetBenefitsCents: o.amountCents,
        box6FederalTaxWithheldCents: Math.trunc(o.amountCents / 10),
        recipient: o.owner ?? (o.party === PARTY_B || o.party === ADDRESS_B ? "spouse" : "primary"),
      };
    case "schedule_k1":
      return {
        id: `oracle-${o.obsId}`,
        form: "1065",
        entityName: o.party,
        owner: o.owner ?? "primary",
        limitedPartner: false,
        materialParticipation: false,
        ordinaryBusinessCents: o.amountCents,
        netRentalRealEstateCents: 0,
        otherNetRentalCents: 0,
        guaranteedPaymentsCents: 0,
        guaranteedPaymentsServicesCents: 0,
        guaranteedPaymentsCapitalCents: 0,
        interestCents: 0,
        ordinaryDividendsCents: 0,
        qualifiedDividendsCents: 0,
        royaltiesCents: 0,
        netShortTermCapitalGainCents: 0,
        netLongTermCapitalGainCents: 0,
        netSection1231GainCents: 0,
        otherIncomeLossCents: 0,
        section179Cents: 0,
        charitableCashCents: 0,
        investmentInterestCents: 0,
        otherDeductionsCents: 0,
        selfEmploymentEarningsCents: 0,
        foreignTaxesPaidCents: 0,
        amtAdjustmentCents: 0,
        taxExemptIncomeCents: 0,
        nondeductibleExpensesCents: 0,
        distributionsCents: 0,
        qbiIncomeCents: 0,
        qbiW2WagesCents: 0,
        qbiUbiaCents: 0,
        qbiIsSstb: false,
        qbiReitDividendsCents: 0,
        qbiPtpIncomeCents: 0,
        priorSuspendedPassiveLossCents: 0,
        disposedInFull: false,
        finalK1: false,
      };
    case "form_1098t":
      return {
        id: `oracle-${o.obsId}`,
        creditType: "aotc",
        qualifiedExpensesCents: o.amountCents,
        meetsAotcEligibility: true,
        details: {
          name: o.party,
          institution: o.party,
          received1098T: true,
          halfTime: true,
        },
      };
    case "form_1095a":
      return {
        kind: "form_1095a",
        month: monthFor1095A(o),
        enrollmentPremiumsCents: o.amountCents,
        slcspCents: o.amountCents + 10_000,
        aptcCents: Math.trunc(o.amountCents / 2),
      };
    case "1099_ltc":
      return {
        payer: o.party,
        recipientName: o.party,
        box1GrossLtcBenefitsCents: o.amountCents,
        box2AcceleratedDeathBenefitsCents: 0,
        box3PerDiem: false,
        box3ReimbursedAmount: true,
        box4QualifiedContract: true,
        box5ChronicallyIll: true,
        box5TerminallyIll: false,
      };
    case "1099_c":
      return {
        creditor: o.party,
        recipientName: o.party,
        box1DateOfIdentifiableEvent: "2025-04-15",
        box2AmountOfDebtDischargedCents: o.amountCents,
        box3InterestIncludedCents: 0,
        box4DebtDescription: "Credit Card",
        box5PersonallyLiable: true,
        box7FairMarketValueOfPropertyCents: 0,
      };
  }
}

export function isForm1099G(r: EngineRecord): r is Form1099G {
  return "box1UnemploymentCents" in r;
}
export function isForm1099K(r: EngineRecord): r is Form1099K {
  return "box1aGrossAmountCents" in r;
}
export function isFormW2G(r: EngineRecord): r is FormW2G {
  return "box1GrossWinningsCents" in r;
}
export function isForm1098E(r: EngineRecord): r is Form1098E {
  return "box1StudentLoanInterestCents" in r;
}
export function isForm1099Q(r: EngineRecord): r is Form1099Q {
  return "box2EarningsCents" in r;
}
export function isForm1099Sa(r: EngineRecord): r is Form1099Sa {
  return "qualifiedMedicalExpensesCents" in r;
}
export function isFormSsa1099(r: EngineRecord): r is FormSSA1099 {
  return "box5NetBenefitsCents" in r;
}
export function isScheduleK1(r: EngineRecord): r is ScheduleK1Detail {
  return "ordinaryBusinessCents" in r;
}
export function isForm8863Student(r: EngineRecord): r is Form8863Student {
  return "qualifiedExpensesCents" in r;
}
export function isForm1095ARecord(r: EngineRecord): r is Form1095AConservationRecord {
  return "kind" in r && r.kind === "form_1095a";
}
export function isNative1099Ltc(r: EngineRecord): r is Native1099Ltc {
  return "box1GrossLtcBenefitsCents" in r;
}
export function isNative1099C(r: EngineRecord): r is Native1099C {
  return "box2AmountOfDebtDischargedCents" in r;
}

export function projectExtended(kind: ExtendedKind, record: EngineRecord): string {
  switch (kind) {
    case "1099_g": {
      if (!isForm1099G(record)) throw new Error("expected Form1099G record");
      return JSON.stringify([record.payerName ?? null, record.owner, record.box1UnemploymentCents, record.box4FederalWithholdingCents]);
    }
    case "1099_k": {
      if (!isForm1099K(record)) throw new Error("expected Form1099K record");
      return JSON.stringify([record.payerName ?? null, record.owner, record.box1aGrossAmountCents, record.isPersonalOrNonBusiness]);
    }
    case "w2_g": {
      if (!isFormW2G(record)) throw new Error("expected FormW2G record");
      return JSON.stringify([record.payerName ?? null, record.owner, record.box1GrossWinningsCents, record.box4FederalWithholdingCents]);
    }
    case "form_1098e": {
      if (!isForm1098E(record)) throw new Error("expected Form1098E record");
      return JSON.stringify([record.lenderName ?? null, record.owner, record.box1StudentLoanInterestCents]);
    }
    case "1099_q": {
      if (!isForm1099Q(record)) throw new Error("expected Form1099Q record");
      return JSON.stringify([record.payerName ?? null, record.owner, record.box1GrossDistributionCents, record.box2EarningsCents, record.box3BasisCents]);
    }
    case "1099_sa": {
      if (!isForm1099Sa(record)) throw new Error("expected Form1099Sa record");
      return JSON.stringify([record.payerName ?? null, record.owner, record.box1GrossDistributionCents, record.distributionCode ?? null]);
    }
    case "ssa_1099": {
      if (!isFormSsa1099(record)) throw new Error("expected FormSSA1099 record");
      return JSON.stringify([record.recipient ?? "primary", record.box5NetBenefitsCents, record.box6FederalTaxWithheldCents]);
    }
    case "schedule_k1": {
      if (!isScheduleK1(record)) throw new Error("expected ScheduleK1Detail record");
      return JSON.stringify([record.entityName ?? null, record.owner, record.form, record.ordinaryBusinessCents]);
    }
    case "form_1098t": {
      if (!isForm8863Student(record)) throw new Error("expected Form8863Student record");
      return JSON.stringify([record.details?.name ?? null, record.details?.institution ?? null, record.creditType, record.qualifiedExpensesCents]);
    }
    case "form_1095a": {
      if (!isForm1095ARecord(record)) throw new Error("expected Form1095AConservationRecord");
      return JSON.stringify([record.month, record.enrollmentPremiumsCents, record.slcspCents, record.aptcCents]);
    }
    case "1099_ltc": {
      if (!isNative1099Ltc(record)) throw new Error("expected Native1099Ltc record");
      return JSON.stringify([record.payer, record.recipientName ?? null, record.box1GrossLtcBenefitsCents, record.box2AcceleratedDeathBenefitsCents]);
    }
    case "1099_c": {
      if (!isNative1099C(record)) throw new Error("expected Native1099C record");
      return JSON.stringify([record.creditor, record.recipientName ?? null, record.box2AmountOfDebtDischargedCents]);
    }
  }
}

export function extendedTaxInputPatch(kind: ExtendedKind, records: EngineRecord[]): Partial<TaxReturnInputDraft> {
  switch (kind) {
    case "1099_g":
      return { form1099Gs: records.filter(isForm1099G) };
    case "1099_k":
      return { form1099Ks: records.filter(isForm1099K) };
    case "w2_g":
      return { formW2Gs: records.filter(isFormW2G) };
    case "form_1098e":
      return { form1098Es: records.filter(isForm1098E) };
    case "1099_q":
      return { form1099Qs: records.filter(isForm1099Q) };
    case "1099_sa":
      return { form1099SAs: records.filter(isForm1099Sa) };
    case "ssa_1099":
      return { ssa1099s: records.filter(isFormSsa1099) };
    case "schedule_k1":
      return { scheduleK1s: records.filter(isScheduleK1) };
    case "form_1098t": {
      const students = records.filter(isForm8863Student);
      return students.length > 0 ? { form8863: { students, underAge24KiddieTaxIneligible: false } } : {};
    }
    case "form_1095a": {
      const entries = records.filter(isForm1095ARecord);
      if (entries.length === 0) return {};
      const byMonth = new Map<number, Form1095AConservationRecord[]>();
      for (const entry of entries) byMonth.set(entry.month, [...(byMonth.get(entry.month) ?? []), entry]);
      const months: Form8962Month[] = [];
      for (let month = 1; month <= 12; month += 1) {
        const rows = byMonth.get(month) ?? [];
        months.push({
          enrollmentPremiumsCents: sumSafeCents(rows.map((r) => r.enrollmentPremiumsCents)),
          slcspCents: rows.find((r) => r.slcspCents > 0)?.slcspCents ?? 0,
          aptcCents: sumSafeCents(rows.map((r) => r.aptcCents)),
        });
      }
      return {
        form8962: {
          familySize: 2,
          region: "contiguous",
          dependentModifiedAgiCents: 0,
          mfsDomesticAbuseOrAbandonmentException: false,
          months,
        },
      };
    }
    case "1099_ltc": {
      const ltcs = records.filter(isNative1099Ltc);
      if (ltcs.length === 0) return {};
      const grossLtcPaymentsCents = sumSafeCents(ltcs.map((r) => r.box1GrossLtcBenefitsCents));
      const qualifiedLtcPaymentsCents = sumSafeCents(
        ltcs.filter((r) => r.box4QualifiedContract).map((r) => r.box1GrossLtcBenefitsCents),
      );
      const acceleratedDeathBenefitsCents = sumSafeCents(ltcs.map((r) => r.box2AcceleratedDeathBenefitsCents));
      const allTerminalOnly = ltcs.every((r) => r.box5TerminallyIll && !r.box5ChronicallyIll);
      const allChronicOnly = ltcs.every((r) => r.box5ChronicallyIll && !r.box5TerminallyIll);
      const illnessStatus = allTerminalOnly ? "terminally_ill" : allChronicOnly ? "chronically_ill" : "none";
      const isPerDiem = ltcs.some((r) => r.box3PerDiem) && !ltcs.some((r) => r.box3ReimbursedAmount);
      return {
        acceleratedDeathBenefits: {
          grossBenefitsReceivedCents: sumSafeCents([grossLtcPaymentsCents, acceleratedDeathBenefitsCents]),
          grossLtcPaymentsCents,
          qualifiedLtcPaymentsCents,
          acceleratedDeathBenefitsCents,
          illnessStatus,
          qualifiedLongTermCareCostsCents: 0,
          reimbursementsCents: 0,
          certifiedDays: 0,
          isPerDiem,
          viaticalSettlementProviderLicensed: false,
          form1099LtcReceived: true,
        },
        form1099Ltcs: ltcs,
      };
    }
    case "1099_c": {
      const cs = records.filter(isNative1099C);
      if (cs.length === 0) return {};
      return {
        form982: {
          canceledDebtCents: sumSafeCents(cs.map((r) => r.box2AmountOfDebtDischargedCents)),
          liabilitiesBeforeDischargeCents: 0,
          assetsFmvBeforeDischargeCents: 0,
          title11Bankruptcy: cs.every((r) => r.box6IdentifiableEventCode === "A"),
          insolvency: false,
          qualifiedFarmIndebtedness: false,
          qualifiedRealPropertyBusiness: false,
          qualifiedPrincipalResidence: false,
          studentLoanDeathOrDisability: false,
          electBasisReductionFirst: false,
          nolReductionCents: 0,
          generalBusinessCreditReductionCents: 0,
          minimumTaxCreditReductionCents: 0,
          capitalLossCarryoverReductionCents: 0,
          basisReductionCents: 0,
          principalResidenceBasisReductionCents: 0,
          passiveActivityLossReductionCents: 0,
          foreignTaxCreditReductionCents: 0,
        },
        form1099Cs: cs,
      };
    }
  }
}
