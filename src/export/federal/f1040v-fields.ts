import type { TaxCalculationResult } from "../../tax/engine.js";
import { form1040BalanceLines } from "../../tax/index.js";
import type { FormFieldValues } from "../field-format.js";
import { supportingFieldWriter } from "./supporting-kit.js";

export interface PaymentVoucherFiler {
  firstName?: string;
  middleInitial?: string;
  lastName?: string;
  spouseFirstName?: string;
  spouseMiddleInitial?: string;
  spouseLastName?: string;
  ssn?: string;
  spouseSsn?: string;
  address?: string;
  apartment?: string;
  city?: string;
  state?: string;
  zipCode?: string;
}

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const FORM_1040V_FIELDS = {
  ssn: p1(1),
  spouseSsn: p1(2),
  amount: p1(3),
  firstName: p1(5),
  lastName: p1(6),
  spouseFirstName: p1(7),
  spouseLastName: p1(8),
  address: p1(9),
  apartment: p1(10),
  city: p1(11),
  state: p1(12),
  zipCode: p1(13),
} as const;

export function form1040VBalanceDueCents(result: TaxCalculationResult, letIrsCalculatePenalty?: boolean): number {
  return form1040BalanceLines(result.federal, letIrsCalculatePenalty).owedCents;
}

function noteIfPresent(write: (field: string, value: string) => void, field: string, value: string | undefined): void {
  const trimmed = value?.trim();
  if (trimmed) write(field, trimmed);
}

export function mapForm1040VFields(
  result: TaxCalculationResult,
  filer?: PaymentVoucherFiler,
  letIrsCalculatePenalty?: boolean,
): FormFieldValues | null {
  const balanceDueCents = form1040VBalanceDueCents(result, letIrsCalculatePenalty);
  if (balanceDueCents <= 0) return null;
  const out = supportingFieldWriter(result.federal.roundingMode);
  const F = FORM_1040V_FIELDS;
  out.amount(F.amount, balanceDueCents);
  if (filer) {
    const isJoint = result.filingStatus === "mfj";
    const first = [filer.firstName?.trim(), filer.middleInitial?.trim()].filter(Boolean).join(" ");
    const spouseFirst = isJoint ? [filer.spouseFirstName?.trim(), filer.spouseMiddleInitial?.trim()].filter(Boolean).join(" ") : "";
    noteIfPresent((f, v) => out.note(f, v), F.ssn, filer.ssn);
    if (isJoint) noteIfPresent((f, v) => out.note(f, v), F.spouseSsn, filer.spouseSsn);
    noteIfPresent((f, v) => out.note(f, v), F.firstName, first || undefined);
    noteIfPresent((f, v) => out.note(f, v), F.lastName, filer.lastName);
    if (isJoint) noteIfPresent((f, v) => out.note(f, v), F.spouseFirstName, spouseFirst || undefined);
    if (isJoint) noteIfPresent((f, v) => out.note(f, v), F.spouseLastName, filer.spouseLastName);
    noteIfPresent((f, v) => out.note(f, v), F.address, filer.address);
    noteIfPresent((f, v) => out.note(f, v), F.apartment, filer.apartment);
    noteIfPresent((f, v) => out.note(f, v), F.city, filer.city);
    noteIfPresent((f, v) => out.note(f, v), F.state, filer.state);
    noteIfPresent((f, v) => out.note(f, v), F.zipCode, filer.zipCode);
  }
  return out.done();
}
