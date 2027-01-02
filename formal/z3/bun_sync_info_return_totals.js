import {
  combinedGamblingWinningsCents,
  form1098EStudentLoanInterestCents,
  form1099KBusinessCentsForOwner,
  infoReturnFederalWithheldCents,
  linkedNecBusinessIndex,
  normalizeStatutoryEmployeeW2s,
  ownerStatutoryBizReceiptsCents,
  ownerStatutoryW2TotalCents,
  resolvedObbbOvertimeCents,
  unemploymentCompensationCents,
  w2gGamblingWinningsCents,
  withLinkedNecReceipts,
} from "../../src/tax/core/info-return-totals.js";

const OWNERS = ["primary", "spouse"];

export function evalInfoReturnTotalsRow({ kind, source, joint, obbb }) {
  if (kind === "totals") {
    return {
      unemployment: unemploymentCompensationCents(source), w2g: w2gGamblingWinningsCents(source),
      combined: combinedGamblingWinningsCents(source), interest: form1098EStudentLoanInterestCents(source),
      withholding: infoReturnFederalWithheldCents(source), business: OWNERS.map((owner) => form1099KBusinessCentsForOwner(source, owner)),
      overtime: resolvedObbbOvertimeCents(obbb, joint),
    };
  }
  if (kind === "statutory") {
    const result = normalizeStatutoryEmployeeW2s(source, joint);
    return {
      wages: OWNERS.map((owner) => ownerStatutoryW2TotalCents(source.w2s ?? [], owner)),
      gross: OWNERS.map((owner) => ownerStatutoryBizReceiptsCents(source, owner)), same: result === source, result,
    };
  }
  const result = withLinkedNecReceipts(source);
  return { links: source.form1099Necs.map((nec) => linkedNecBusinessIndex(nec, source.scheduleCBusinesses)), same: result === source, result };
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalInfoReturnTotalsRow)));
