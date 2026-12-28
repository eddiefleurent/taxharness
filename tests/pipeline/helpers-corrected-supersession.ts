import { assemble1099Cs, assemble1099Ltcs, type Native1099C, type Native1099Ltc } from "../../src/pipeline/special-forms-assembly.js";
import {
  CapitalLotSchema,
  Form1095ASchema,
  Form1098ESchema,
  Form1098Schema,
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  Form1099SaSchema,
  Form3921ExerciseSchema,
  FormSSA1099Schema,
  FormW2GSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { Form1099QSchema } from "../../src/tax/core/schemas-forms.js";
import { ScheduleK1DetailSchema } from "../../src/tax/core/schemas-k1.js";

export function draftOf(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "none", ...overrides });
}

export interface FamilyCase {
  name: string;
  make: (amount: number, id: string, acct?: string) => Partial<TaxReturnInputDraft>;
  readAmount: (d: TaxReturnInputDraft) => number;
  count: (d: TaxReturnInputDraft) => number;
  allCorrected: (d: TaxReturnInputDraft) => boolean;
}

const zeroScheduleA = (mortgageInterestCents: number) => ({
  mortgageInterestCents,
  realEstateTaxesCents: 0,
  stateAndLocalTaxesCents: 0,
  charitableCashCents: 0,
  charitableNonCashCents: 0,
  medicalExpensesCents: 0,
  otherItemizedCents: 0,
});

export const ALL_TWENTY_FAMILIES: readonly FamilyCase[] = [
  {
    name: "w2s",
    make: (a, id, acct = "1001") => ({
      w2s: [
        W2Schema.parse({
          id,
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: a,
          box2FedWithheldCents: 0,
          corrected: true,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.w2s ?? []).reduce((s, r) => s + r.box1WagesCents, 0),
    count: (d) => d.w2s?.length ?? 0,
    allCorrected: (d) => (d.w2s ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Ints",
    make: (a, id, acct = "1002") => ({
      form1099Ints: [Form1099IntSchema.parse({ id, payer: "Ally Bank", box1InterestCents: a, corrected: true, accountLast4: acct })],
    }),
    readAmount: (d) => (d.form1099Ints ?? []).reduce((s, r) => s + r.box1InterestCents, 0),
    count: (d) => d.form1099Ints?.length ?? 0,
    allCorrected: (d) => (d.form1099Ints ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Divs",
    make: (a, id, acct = "1003") => ({
      form1099Divs: [
        Form1099DivSchema.parse({ id, payer: "Vanguard", box1aOrdinaryDividendsCents: a, corrected: true, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.form1099Divs ?? []).reduce((s, r) => s + r.box1aOrdinaryDividendsCents, 0),
    count: (d) => d.form1099Divs?.length ?? 0,
    allCorrected: (d) => (d.form1099Divs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Rs",
    make: (a, id, acct = "1004") => ({
      form1099Rs: [
        Form1099RSchema.parse({
          id,
          payer: "Fidelity",
          box1GrossDistributionCents: a,
          box2aTaxableAmountCents: a,
          box7DistributionCode: "7",
          corrected: true,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1099Rs ?? []).reduce((s, r) => s + r.box1GrossDistributionCents, 0),
    count: (d) => d.form1099Rs?.length ?? 0,
    allCorrected: (d) => (d.form1099Rs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Necs",
    make: (a, id, acct = "1005") => ({
      form1099Necs: [
        Form1099NecSchema.parse({ id, payer: "Client LLC", box1NonemployeeCompensationCents: a, corrected: true, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.form1099Necs ?? []).reduce((s, r) => s + r.box1NonemployeeCompensationCents, 0),
    count: (d) => d.form1099Necs?.length ?? 0,
    allCorrected: (d) => (d.form1099Necs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Miscs",
    make: (a, id, acct = "1006") => ({
      form1099Miscs: [Form1099MiscSchema.parse({ id, payer: "Publisher Co", box2RoyaltiesCents: a, corrected: true, accountLast4: acct })],
    }),
    readAmount: (d) => (d.form1099Miscs ?? []).reduce((s, r) => s + (r.box2RoyaltiesCents ?? 0), 0),
    count: (d) => d.form1099Miscs?.length ?? 0,
    allCorrected: (d) => (d.form1099Miscs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "capitalLots",
    make: (a, id, acct = "1007") => ({
      capitalLots: [
        CapitalLotSchema.parse({
          id,
          broker: "Schwab",
          description: "10 sh VTI",
          dateAcquired: "2023-01-15",
          dateSold: "2025-05-01",
          proceedsCents: a,
          costBasisCents: 100_000,
          term: "long",
          source: "1099-b",
          corrected: true,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.capitalLots ?? []).reduce((s, r) => s + r.proceedsCents, 0),
    count: (d) => d.capitalLots?.length ?? 0,
    allCorrected: (d) => (d.capitalLots ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Gs",
    make: (a, id, acct = "1008") => ({
      form1099Gs: [Form1099GSchema.parse({ id, payerName: "State Labor", box1UnemploymentCents: a, corrected: true, accountLast4: acct })],
    }),
    readAmount: (d) => (d.form1099Gs ?? []).reduce((s, r) => s + (r.box1UnemploymentCents ?? 0), 0),
    count: (d) => d.form1099Gs?.length ?? 0,
    allCorrected: (d) => (d.form1099Gs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Ks",
    make: (a, id, acct = "1009") => ({
      form1099Ks: [Form1099KSchema.parse({ id, payerName: "Stripe", box1aGrossAmountCents: a, corrected: true, accountLast4: acct })],
    }),
    readAmount: (d) => (d.form1099Ks ?? []).reduce((s, r) => s + (r.box1aGrossAmountCents ?? 0), 0),
    count: (d) => d.form1099Ks?.length ?? 0,
    allCorrected: (d) => (d.form1099Ks ?? []).every((r) => r.corrected === true),
  },
  {
    name: "formW2Gs",
    make: (a, id, acct = "1010") => ({
      formW2Gs: [FormW2GSchema.parse({ id, payerName: "Bellagio", box1GrossWinningsCents: a, corrected: true, accountLast4: acct })],
    }),
    readAmount: (d) => (d.formW2Gs ?? []).reduce((s, r) => s + (r.box1GrossWinningsCents ?? 0), 0),
    count: (d) => d.formW2Gs?.length ?? 0,
    allCorrected: (d) => (d.formW2Gs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1098Es",
    make: (a, id, acct = "1011") => ({
      form1098Es: [
        Form1098ESchema.parse({ id, lenderName: "Nelnet", box1StudentLoanInterestCents: a, corrected: true, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.form1098Es ?? []).reduce((s, r) => s + (r.box1StudentLoanInterestCents ?? 0), 0),
    count: (d) => d.form1098Es?.length ?? 0,
    allCorrected: (d) => (d.form1098Es ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1098s",
    make: (a, id, acct = "1012") => ({
      form1098s: [
        Form1098Schema.parse({
          id,
          lender: "Chase Home",
          box1MortgageInterestCents: a,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 0,
          corrected: true,
          accountLast4: acct,
        }),
      ],
      scheduleA: zeroScheduleA(a),
    }),
    readAmount: (d) => (d.form1098s ?? []).reduce((s, r) => s + r.box1MortgageInterestCents, 0),
    count: (d) => d.form1098s?.length ?? 0,
    allCorrected: (d) => (d.form1098s ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Qs",
    make: (a, id, acct = "1013") => ({
      form1099Qs: [
        Form1099QSchema.parse({
          id,
          payerName: "Utah 529",
          box1GrossDistributionCents: a,
          box2EarningsCents: Math.trunc(a / 2),
          box3BasisCents: Math.trunc(a / 2),
          corrected: true,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.form1099Qs ?? []).reduce((s, r) => s + r.box1GrossDistributionCents, 0),
    count: (d) => d.form1099Qs?.length ?? 0,
    allCorrected: (d) => (d.form1099Qs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099SAs",
    make: (a, id, acct = "1014") => ({
      form1099SAs: [
        Form1099SaSchema.parse({ id, payerName: "Fidelity HSA", box1GrossDistributionCents: a, corrected: true, accountLast4: acct }),
      ],
    }),
    readAmount: (d) => (d.form1099SAs ?? []).reduce((s, r) => s + r.box1GrossDistributionCents, 0),
    count: (d) => d.form1099SAs?.length ?? 0,
    allCorrected: (d) => (d.form1099SAs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "ssa1099s",
    make: (a, id, acct = "1015") => ({
      ssa1099s: [
        FormSSA1099Schema.parse({
          id,
          recipient: "primary",
          box5NetBenefitsCents: a,
          box6VoluntaryWithholdingCents: 0,
          corrected: true,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.ssa1099s ?? []).reduce((s, r) => s + r.box5NetBenefitsCents, 0),
    count: (d) => d.ssa1099s?.length ?? 0,
    allCorrected: (d) => (d.ssa1099s ?? []).every((r) => r.corrected === true),
  },
  {
    name: "scheduleK1s",
    make: (a, id, acct = "1016") => ({
      scheduleK1s: [
        ScheduleK1DetailSchema.parse({
          id,
          form: "1065",
          entityName: "Oak Partners LP",
          ein: `12-345${acct}`,
          owner: "primary",
          ordinaryBusinessCents: a,
          corrected: true,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => (d.scheduleK1s ?? []).reduce((s, r) => s + (r.ordinaryBusinessCents ?? 0), 0),
    count: (d) => d.scheduleK1s?.length ?? 0,
    allCorrected: (d) => (d.scheduleK1s ?? []).every((r) => r.corrected === true),
  },
  {
    name: "isoExercises",
    make: (a, id, acct = "1017") => ({
      isoBargainElementCents: a,
      isoExercises: [
        Form3921ExerciseSchema.parse({
          id,
          corporation: "Startup Inc",
          dateGranted: "2022-01-15",
          dateExercised: "2025-03-10",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 50_000_000,
          sharesTransferred: Math.max(1, Math.trunc(a / 4_000)),
          bargainElementCents: a,
          corrected: true,
          accountLast4: acct,
        }),
      ],
    }),
    readAmount: (d) => d.isoBargainElementCents ?? 0,
    count: (d) => d.isoExercises?.length ?? 0,
    allCorrected: (d) => (d.isoExercises ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1095As",
    make: (a, id, acct = "1018") => ({
      form1095As: [
        Form1095ASchema.parse({
          id,
          marketplaceIdentifier: "MKT-FFM",
          policyNumber: `POL-${acct}`,
          corrected: true,
          months: [{ month: 1, enrollmentPremiumsCents: a, slcspCents: a + 10_000, aptcCents: Math.trunc(a / 2) }],
        }),
      ],
      form8962: {
        familySize: 2,
        region: "contiguous",
        dependentModifiedAgiCents: 0,
        mfsDomesticAbuseOrAbandonmentException: false,
        months: [{ month: 1, enrollmentPremiumsCents: a, slcspCents: a + 10_000, aptcCents: Math.trunc(a / 2) }],
      },
    }),
    readAmount: (d) => (d.form1095As ?? []).reduce((s, r) => s + (r.months?.[0]?.enrollmentPremiumsCents ?? 0), 0),
    count: (d) => d.form1095As?.length ?? 0,
    allCorrected: (d) => (d.form1095As ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Ltcs",
    make: (a, _id, acct = "1019") => {
      const rec: Native1099Ltc = {
        payer: "Genworth Life",
        box1GrossLtcBenefitsCents: a,
        box2AcceleratedDeathBenefitsCents: 0,
        box3PerDiem: false,
        box3ReimbursedAmount: true,
        box4QualifiedContract: true,
        box5ChronicallyIll: true,
        box5TerminallyIll: false,
        corrected: true,
        accountLast4: acct,
      };
      return { form1099Ltcs: [rec], acceleratedDeathBenefits: assemble1099Ltcs([rec]).acceleratedDeathBenefits };
    },
    readAmount: (d) => d.acceleratedDeathBenefits?.grossBenefitsReceivedCents ?? 0,
    count: (d) => d.form1099Ltcs?.length ?? 0,
    allCorrected: (d) => (d.form1099Ltcs ?? []).every((r) => r.corrected === true),
  },
  {
    name: "form1099Cs",
    make: (a, _id, acct = "1020") => {
      const rec: Native1099C = {
        creditor: "Capital One",
        box1DateOfIdentifiableEvent: "2025-04-01",
        box2AmountOfDebtDischargedCents: a,
        box3InterestIncludedCents: 0,
        box5PersonallyLiable: true,
        box7FairMarketValueOfPropertyCents: 0,
        corrected: true,
        accountLast4: acct,
      };
      return { form1099Cs: [rec], form982: assemble1099Cs([rec]).form982 };
    },
    readAmount: (d) => d.form982?.canceledDebtCents ?? 0,
    count: (d) => d.form1099Cs?.length ?? 0,
    allCorrected: (d) => (d.form1099Cs ?? []).every((r) => r.corrected === true),
  },
];
