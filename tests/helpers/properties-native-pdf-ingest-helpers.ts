import { resolveNativePdfModels } from "../../src/ai/native-pdf/native-pdf.js";

export const gateway = "https://openrouter.ai";
export const models = resolveNativePdfModels();
export const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
export const interest = { payerOrEmployerName: "Synthetic Bank", accountLast4: "4321", box1Interest: "12.50" };
export const read = { ...envelope, form1099Ints: [interest] };
export const detail = {
  description: "Synthetic ETF",
  term: "short",
  covered: true,
  source: "1099-b",
  proceeds: "100",
  basis: "75",
  washSale: "0",
};
export const summary = { term: "short", covered: true, proceeds: "100", basis: "75", washSale: "0" };
