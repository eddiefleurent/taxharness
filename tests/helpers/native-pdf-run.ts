import { parseNativeTranscription } from "../../src/ai/index.js";

export const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
export const bank = { payerOrEmployerName: "Synthetic Bank", accountLast4: "4321" };
export const employer = { payerOrEmployerName: "Agreed Employer Zed", employeeName: "Agreed Person Zed", box1Wages: "5150.94" };

export const page = (wire: object) => parseNativeTranscription(JSON.stringify({ ...envelope, ...wire })).page;
export const dollars = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
