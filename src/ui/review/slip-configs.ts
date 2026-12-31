import type { RecordKind } from "../../pipeline/return-merge.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { MoneySpec } from "./EditorKit.js";
import { listOrUndefined, newRecordId, setReturnField, withField } from "./editor-patch.js";

type Draft = TaxReturnInputDraft;
type Item<K extends RecordKind> = NonNullable<Draft[K]>[number];
export type SlipOwner = "primary" | "spouse" | "joint";

export interface SlipConfig<T, F extends string> {
  group: RecordKind;
  title: string;
  noun: string;
  items: (input: Draft) => readonly T[];
  write: (input: Draft, items: readonly T[]) => Draft;
  create: (count: number) => T;
  idOf: (item: T) => string | undefined;
  payerLabel?: string;
  payerOf?: (item: T) => string | undefined;
  setPayer?: (item: T, text: string) => T;
  ownerOf: (item: T) => SlipOwner | undefined;
  setOwner: (item: T, owner: SlipOwner) => T;
  jointOwner: boolean;
  money: MoneySpec<F>;
  required: readonly F[];
  signed?: readonly F[];
  moneyOf: (item: T) => Partial<Record<F, number>>;
  setMoney: (item: T, field: F, cents: number | undefined) => T;
  stateCode?: { of: (item: T) => string | undefined; set: (item: T, code: string) => T };
  flagField?: string;
  flagLabel?: string;
  flagOf?: (item: T) => boolean;
  setFlag?: (item: T, on: boolean) => T;
  outcome: (result: TaxCalculationResult) => { label: string; cents: number };
}

const personOwner = (owner: SlipOwner): "primary" | "spouse" => (owner === "spouse" ? "spouse" : "primary");
const optionalText = (text: string): string | undefined => (text.trim() ? text : undefined);

type IntMoney =
  | "box1InterestCents"
  | "box2EarlyWithdrawalPenaltyCents"
  | "box3UsTreasuryInterestCents"
  | "box8TaxExemptInterestCents"
  | "box6ForeignTaxPaidCents"
  | "box4FedWithheldCents"
  | "box17StateWithholdingCents";
function withStateCode<T extends { state?: string | undefined }>(slip: T, code: string): T {
  const next = { ...slip, state: code };
  if (!code) Reflect.deleteProperty(next, "state");
  return next;
}

export const INT_SLIPS: SlipConfig<Item<"form1099Ints">, IntMoney> = {
  group: "form1099Ints",
  title: "Interest (1099-INT)",
  noun: "1099-INT",
  items: (input) => input.form1099Ints ?? [],
  write: (input, items) => setReturnField(input, "form1099Ints", listOrUndefined(items)),
  create: (count) => ({ id: newRecordId("int", count), payer: `Payer ${count + 1}`, box1InterestCents: 0 }),
  idOf: (slip) => slip.id,
  payerLabel: "Payer",
  payerOf: (slip) => slip.payer,
  setPayer: (slip, payer) => ({ ...slip, payer }),
  ownerOf: (slip) => slip.owner,
  setOwner: (slip, owner) => ({ ...slip, owner }),
  jointOwner: true,
  money: [
    ["box1InterestCents", "Box 1 interest"],
    ["box2EarlyWithdrawalPenaltyCents", "Box 2 early withdrawal penalty"],
    ["box3UsTreasuryInterestCents", "Box 3 US Treasury interest"],
    ["box8TaxExemptInterestCents", "Box 8 tax-exempt (municipal) interest"],
    ["box6ForeignTaxPaidCents", "Box 6 foreign tax paid"],
    ["box4FedWithheldCents", "Box 4 federal tax withheld"],
    ["box17StateWithholdingCents", "Box 17 state tax withheld"],
  ],
  stateCode: { of: (slip) => slip.state, set: withStateCode },
  required: ["box1InterestCents"],
  moneyOf: (slip) => slip,
  setMoney: (slip, field, cents) => withField(slip, field, cents),
  outcome: (result) => ({ label: "Taxable interest (Form 1040 line 2b)", cents: result.federal.taxableInterestCents }),
};

type DivMoney =
  | "box1aOrdinaryDividendsCents"
  | "box1bQualifiedDividendsCents"
  | "box2aCapitalGainDistCents"
  | "box2bUnrecap1250GainCents"
  | "box2dCollectiblesGainCents"
  | "box3NondividendDistributionsCents"
  | "box7ForeignTaxPaidCents"
  | "box4FedWithheldCents"
  | "box16StateWithholdingCents";
export const DIV_SLIPS: SlipConfig<Item<"form1099Divs">, DivMoney> = {
  group: "form1099Divs",
  title: "Dividends (1099-DIV)",
  noun: "1099-DIV",
  items: (input) => input.form1099Divs ?? [],
  write: (input, items) => setReturnField(input, "form1099Divs", listOrUndefined(items)),
  create: (count) => ({ id: newRecordId("div", count), payer: `Payer ${count + 1}`, box1aOrdinaryDividendsCents: 0 }),
  idOf: (slip) => slip.id,
  payerLabel: "Payer",
  payerOf: (slip) => slip.payer,
  setPayer: (slip, payer) => ({ ...slip, payer }),
  ownerOf: (slip) => slip.owner,
  setOwner: (slip, owner) => ({ ...slip, owner }),
  jointOwner: true,
  money: [
    ["box1aOrdinaryDividendsCents", "Box 1a ordinary dividends"],
    ["box1bQualifiedDividendsCents", "Box 1b qualified dividends"],
    ["box2aCapitalGainDistCents", "Box 2a capital gain distributions"],
    ["box2bUnrecap1250GainCents", "Box 2b unrecaptured section 1250 gain (part of box 2a)"],
    ["box2dCollectiblesGainCents", "Box 2d collectibles (28%) gain (part of box 2a)"],
    ["box3NondividendDistributionsCents", "Box 3 nondividend distributions (saved with the slip, not in the calculation yet)"],
    ["box7ForeignTaxPaidCents", "Box 7 foreign tax paid"],
    ["box4FedWithheldCents", "Box 4 federal tax withheld"],
    ["box16StateWithholdingCents", "Box 16 state tax withheld"],
  ],
  stateCode: { of: (slip) => slip.state, set: withStateCode },
  required: ["box1aOrdinaryDividendsCents"],
  moneyOf: (slip) => slip,
  setMoney: (slip, field, cents) => withField(slip, field, cents),
  outcome: (result) => ({ label: "Ordinary dividends (Form 1040 line 3b)", cents: result.federal.ordinaryDividendsCents }),
};

type GMoney = "box1UnemploymentCents" | "box2StateLocalRefundCents" | "box4FederalWithholdingCents" | "box11StateWithholdingCents";
export const G_SLIPS: SlipConfig<Item<"form1099Gs">, GMoney> = {
  group: "form1099Gs",
  title: "Unemployment and state refunds (1099-G)",
  noun: "1099-G",
  items: (input) => input.form1099Gs ?? [],
  write: (input, items) => setReturnField(input, "form1099Gs", listOrUndefined(items)),
  create: (count) => ({ id: newRecordId("g", count) }),
  idOf: (slip) => slip.id,
  payerLabel: "Payer (optional)",
  payerOf: (slip) => slip.payerName,
  setPayer: (slip, text) => withField(slip, "payerName", optionalText(text)),
  ownerOf: (slip) => slip.owner,
  setOwner: (slip, owner) => ({ ...slip, owner: personOwner(owner) }),
  jointOwner: false,
  money: [
    ["box1UnemploymentCents", "Box 1 unemployment compensation"],
    ["box2StateLocalRefundCents", "Box 2 state or local tax refund"],
    ["box4FederalWithholdingCents", "Box 4 federal tax withheld"],
    ["box11StateWithholdingCents", "Box 11 state tax withheld"],
  ],
  stateCode: { of: (slip) => slip.state, set: withStateCode },
  required: [],
  moneyOf: (slip) => slip,
  setMoney: (slip, field, cents) => withField(slip, field, cents),
  outcome: (result) => ({ label: "Unemployment compensation", cents: result.federal.unemploymentCompensationCents ?? 0 }),
};

type KMoney = "box1aGrossAmountCents" | "box4FederalWithholdingCents" | "box8StateWithholdingCents";
export const K_SLIPS: SlipConfig<Item<"form1099Ks">, KMoney> = {
  group: "form1099Ks",
  title: "Payment apps and marketplaces (1099-K)",
  noun: "1099-K",
  items: (input) => input.form1099Ks ?? [],
  write: (input, items) => setReturnField(input, "form1099Ks", listOrUndefined(items)),
  create: (count) => ({ id: newRecordId("k", count) }),
  idOf: (slip) => slip.id,
  payerLabel: "Payment settlement entity (optional)",
  payerOf: (slip) => slip.payerName,
  setPayer: (slip, text) => withField(slip, "payerName", optionalText(text)),
  ownerOf: (slip) => slip.owner,
  setOwner: (slip, owner) => ({ ...slip, owner: personOwner(owner) }),
  jointOwner: false,
  money: [
    ["box1aGrossAmountCents", "Box 1a gross payments"],
    ["box4FederalWithholdingCents", "Box 4 federal tax withheld"],
    ["box8StateWithholdingCents", "Box 8 state tax withheld"],
  ],
  stateCode: { of: (slip) => slip.state, set: withStateCode },
  required: [],
  moneyOf: (slip) => slip,
  setMoney: (slip, field, cents) => withField(slip, field, cents),
  flagField: "isPersonalOrNonBusiness",
  flagLabel: "Personal sales or reimbursements, not business income",
  flagOf: (slip) => slip.isPersonalOrNonBusiness === true,
  setFlag: (slip, on) => withField(slip, "isPersonalOrNonBusiness", on || undefined),
  outcome: (result) => ({ label: "Total income", cents: result.federal.totalIncomeCents }),
};

type SaMoney = "box1GrossDistributionCents" | "qualifiedMedicalExpensesCents";
export const SA_SLIPS: SlipConfig<Item<"form1099SAs">, SaMoney> = {
  group: "form1099SAs",
  title: "HSA distributions (1099-SA)",
  noun: "1099-SA",
  items: (input) => input.form1099SAs ?? [],
  write: (input, items) => setReturnField(input, "form1099SAs", listOrUndefined(items)),
  create: (count) => ({ id: newRecordId("sa", count), box1GrossDistributionCents: 0 }),
  idOf: (slip) => slip.id,
  payerLabel: "Trustee (optional)",
  payerOf: (slip) => slip.payerName,
  setPayer: (slip, text) => withField(slip, "payerName", optionalText(text)),
  ownerOf: (slip) => slip.owner,
  setOwner: (slip, owner) => ({ ...slip, owner: personOwner(owner) }),
  jointOwner: false,
  money: [
    ["box1GrossDistributionCents", "Box 1 gross distribution"],
    ["qualifiedMedicalExpensesCents", "Part used for qualified medical expenses"],
  ],
  required: ["box1GrossDistributionCents"],
  moneyOf: (slip) => slip,
  setMoney: (slip, field, cents) => withField(slip, field, cents),
  outcome: (result) => ({ label: "Taxable HSA distributions", cents: result.federal.hsa?.taxableIncomeCents ?? 0 }),
};

export const E_SLIPS: SlipConfig<Item<"form1098Es">, "box1StudentLoanInterestCents"> = {
  group: "form1098Es",
  title: "Student loan interest (1098-E)",
  noun: "1098-E",
  items: (input) => input.form1098Es ?? [],
  write: (input, items) => setReturnField(input, "form1098Es", listOrUndefined(items)),
  create: (count) => ({ id: newRecordId("e", count) }),
  idOf: (slip) => slip.id,
  payerLabel: "Lender (optional)",
  payerOf: (slip) => slip.lenderName,
  setPayer: (slip, text) => withField(slip, "lenderName", optionalText(text)),
  ownerOf: (slip) => slip.owner,
  setOwner: (slip, owner) => ({ ...slip, owner: personOwner(owner) }),
  jointOwner: false,
  money: [["box1StudentLoanInterestCents", "Box 1 student loan interest"]],
  required: [],
  moneyOf: (slip) => slip,
  setMoney: (slip, field, cents) => withField(slip, field, cents),
  outcome: (result) => ({
    label: "Student loan interest deduction",
    cents: result.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0,
  }),
};

type SsaMoney = "box5NetBenefitsCents" | "box6FederalTaxWithheldCents";
export const SSA_SLIPS: SlipConfig<Item<"ssa1099s">, SsaMoney> = {
  group: "ssa1099s",
  title: "Social Security benefits (SSA-1099)",
  noun: "SSA-1099",
  items: (input) => input.ssa1099s ?? [],
  write: (input, items) => setReturnField(input, "ssa1099s", listOrUndefined(items)),
  create: () => ({ box5NetBenefitsCents: 0 }),
  idOf: () => undefined,
  ownerOf: (slip) => slip.recipient,
  setOwner: (slip, owner) => ({ ...slip, recipient: personOwner(owner) }),
  jointOwner: false,
  money: [
    ["box5NetBenefitsCents", "Box 5 net benefits"],
    ["box6FederalTaxWithheldCents", "Box 6 federal tax withheld"],
  ],
  required: ["box5NetBenefitsCents"],
  signed: ["box5NetBenefitsCents"],
  moneyOf: (slip) => slip,
  setMoney: (slip, field, cents) => withField(slip, field, cents),
  outcome: (result) => ({ label: "Taxable Social Security (line 6b)", cents: result.federal.socialSecurityTaxableCents ?? 0 }),
};

type W2gMoney = "box1GrossWinningsCents" | "box4FederalWithholdingCents" | "box15StateWithholdingCents";
export const W2G_SLIPS: SlipConfig<Item<"formW2Gs">, W2gMoney> = {
  group: "formW2Gs",
  title: "Gambling winnings (W-2G)",
  noun: "W-2G",
  items: (input) => input.formW2Gs ?? [],
  write: (input, items) => setReturnField(input, "formW2Gs", listOrUndefined(items)),
  create: (count) => ({ id: newRecordId("w2g", count) }),
  idOf: (slip) => slip.id,
  payerLabel: "Payer (optional)",
  payerOf: (slip) => slip.payerName,
  setPayer: (slip, text) => withField(slip, "payerName", optionalText(text)),
  ownerOf: (slip) => slip.owner,
  setOwner: (slip, owner) => ({ ...slip, owner: personOwner(owner) }),
  jointOwner: false,
  money: [
    ["box1GrossWinningsCents", "Box 1 gross winnings"],
    ["box4FederalWithholdingCents", "Box 4 federal tax withheld"],
    ["box15StateWithholdingCents", "Box 15 state tax withheld"],
  ],
  stateCode: { of: (slip) => slip.state, set: withStateCode },
  required: [],
  moneyOf: (slip) => slip,
  setMoney: (slip, field, cents) => withField(slip, field, cents),
  outcome: (result) => ({ label: "Gambling winnings", cents: result.federal.gamblingWinningsCents ?? 0 }),
};
