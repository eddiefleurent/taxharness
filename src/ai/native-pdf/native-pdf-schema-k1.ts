import { z } from "zod";
import { RecordIdentityShape } from "./native-pdf-schema-info-returns.js";

const Money = z.string().trim().min(1).max(32).nullish();
const Flag = z.boolean().nullish();

const K1Form = z
  .string()
  .trim()
  .transform((s) => s.toUpperCase().replace(/[^0-9S]/g, ""))
  .pipe(z.enum(["1065", "1120S", "1041"]))
  .nullish();

const Ein = z
  .string()
  .max(64)
  .transform((s) => {
    const match = /^(\d{2})[\s-]?(\d{7})$/.exec(s.trim());
    return match ? `${match[1]}-${match[2]}` : null;
  })
  .nullish();

export const ScheduleK1Extract = z.object({
  ...RecordIdentityShape,
  k1Form: K1Form,
  ein: Ein,
  k1FinalK1: Flag,
  k1OrdinaryBusiness: Money,
  k1NetRentalRealEstate: Money,
  k1OtherNetRental: Money,
  k1GuaranteedPayments: Money,
  k1Interest: Money,
  k1OrdinaryDividends: Money,
  k1QualifiedDividends: Money,
  k1Royalties: Money,
  k1NetShortTermCapitalGain: Money,
  k1NetLongTermCapitalGain: Money,
  k1NetSection1231Gain: Money,
  k1OtherIncomeLoss: Money,
  k1Section179: Money,
  k1OtherDeductions: Money,
  k1SelfEmploymentEarnings: Money,
  k1ForeignTaxesPaid: Money,
  k1AmtAdjustment: Money,
  k1TaxExemptIncome: Money,
  k1NondeductibleExpenses: Money,
  k1Distributions: Money,
  k1QbiIncome: Money,
  k1QbiW2Wages: Money,
  k1QbiUbia: Money,
});

export const SCHEDULE_K1_SIGNED_MONEY_KEYS = [
  "k1OrdinaryBusiness",
  "k1NetRentalRealEstate",
  "k1OtherNetRental",
  "k1NetShortTermCapitalGain",
  "k1NetLongTermCapitalGain",
  "k1NetSection1231Gain",
  "k1OtherIncomeLoss",
  "k1SelfEmploymentEarnings",
  "k1AmtAdjustment",
  "k1QbiIncome",
] as const;

export const SCHEDULE_K1_UNSIGNED_MONEY_KEYS = [
  "k1GuaranteedPayments",
  "k1Interest",
  "k1OrdinaryDividends",
  "k1QualifiedDividends",
  "k1Royalties",
  "k1Section179",
  "k1OtherDeductions",
  "k1ForeignTaxesPaid",
  "k1TaxExemptIncome",
  "k1NondeductibleExpenses",
  "k1Distributions",
  "k1QbiW2Wages",
  "k1QbiUbia",
] as const;
