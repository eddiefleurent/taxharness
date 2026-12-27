import { form1099MiscSeCents, miscOwner } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import type { FilingStateCode, StateFederalContext } from "../types.js";

type EarningsOwner = "primary" | "spouse";

const normState = (value: string | undefined): string => (value ?? "").trim().toUpperCase();

function federalSeProfitCents(owner: EarningsOwner, federal?: StateFederalContext): number | undefined {
  return owner === "primary" ? federal?.primarySeProfitCents : federal?.spouseSeProfitCents;
}

export function ownerEarnedCents(input: TaxReturnInput, owner: EarningsOwner, federal?: StateFederalContext): number {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const federalSe = federalSeProfitCents(owner, federal);
  if (federalSe !== undefined) return Math.max(0, sumSafeCents([...w2, federalSe]));
  const se = input.scheduleCOwner === owner ? input.scheduleCNetProfitCents : 0;
  const nec = input.form1099Necs.filter((f) => (f.owner ?? "primary") === owner).map((f) => f.box1NonemployeeCompensationCents);
  const misc = input.form1099Miscs.filter((f) => miscOwner(f, input) === owner).map(form1099MiscSeCents);
  return Math.max(0, sumSafeCents([...w2, se, ...nec, ...misc]));
}

export function stateSourcedEarnedCents(
  input: TaxReturnInput,
  state: FilingStateCode,
  owner: EarningsOwner,
  prorate: (cents: number) => number,
  federal?: StateFederalContext,
): number {
  let sourcedCents = 0;
  let unattributedCents = 0;
  let seComponentCents = 0;
  for (const w2 of input.w2s.filter((item) => item.owner === owner)) {
    if (normState(w2.state) === state)
      sourcedCents = sumSafeCents([sourcedCents, w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : w2.box1WagesCents]);
    else if (normState(w2.state) === "") unattributedCents = sumSafeCents([unattributedCents, w2.box1WagesCents]);
  }
  for (const nec of input.form1099Necs.filter((item) => (item.owner ?? "primary") === owner)) {
    seComponentCents = sumSafeCents([seComponentCents, nec.box1NonemployeeCompensationCents]);
    if (normState(nec.state) === state) sourcedCents = sumSafeCents([sourcedCents, nec.box1NonemployeeCompensationCents]);
    else if (normState(nec.state) === "") unattributedCents = sumSafeCents([unattributedCents, nec.box1NonemployeeCompensationCents]);
  }
  for (const misc of input.form1099Miscs.filter((item) => miscOwner(item, input) === owner)) {
    const amountCents = form1099MiscSeCents(misc);
    if (amountCents === 0) continue;
    seComponentCents = sumSafeCents([seComponentCents, amountCents]);
    if (normState(misc.state) === state) sourcedCents = sumSafeCents([sourcedCents, amountCents]);
    else if (normState(misc.state) === "") unattributedCents = sumSafeCents([unattributedCents, amountCents]);
  }
  const federalSe = federalSeProfitCents(owner, federal);
  if (input.scheduleCOwner === owner) seComponentCents = sumSafeCents([seComponentCents, input.scheduleCNetProfitCents]);
  if (federalSe !== undefined) {
    const scheduleCents = input.scheduleCOwner === owner ? input.scheduleCNetProfitCents : 0;
    unattributedCents = sumSafeCents([unattributedCents, scheduleCents, federalSe, -seComponentCents]);
  } else if (input.scheduleCOwner === owner) unattributedCents = sumSafeCents([unattributedCents, input.scheduleCNetProfitCents]);
  return Math.max(0, sumSafeCents([sourcedCents, prorate(unattributedCents)]));
}
