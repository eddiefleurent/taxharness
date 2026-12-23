import { type TaxReturnInput, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import type { Fields } from "./fields.js";

export type ScheduleCOwner = "primary" | "spouse";

export interface ScheduleCLinkage {
  ownersByBusiness: readonly (ScheduleCOwner | undefined)[];
  grossReceiptsCashCentsByBusiness?: readonly number[];
}

export function scheduleCLinkage(data: Fields): ScheduleCLinkage {
  const ownersByBusiness: (ScheduleCOwner | undefined)[] = [];
  const grossReceiptsCashCentsByBusiness: number[] = [];
  for (const row of data.list("irs1040_schedulec")) {
    const who = row.value("who_applies_to");
    const active =
      (who === "taxpayer" || who === "spouse") && row.value("schc_at_risk") === true && row.value("material_participate") === true;
    ownersByBusiness.push(active ? (who === "spouse" ? "spouse" : "primary") : undefined);
    grossReceiptsCashCentsByBusiness.push(row.dollars("gross_receipts_cash"));
  }
  return { ownersByBusiness, grossReceiptsCashCentsByBusiness };
}

function businessOwnerForFile(filename: string, linkage: ScheduleCLinkage): ScheduleCOwner | undefined {
  const match = /schedule-c[-_]?(\d+)/i.exec(filename);
  if (!match) return undefined;
  return linkage.ownersByBusiness[Number(match[1]) - 1];
}

function fileForExtractedId(id: string, sortedFiles: readonly string[]): string | undefined {
  const match = /^native-(\d+)-/.exec(id);
  if (!match) return undefined;
  return sortedFiles[Number(match[1]) - 1];
}

export function applyScheduleCLinkage(input: TaxReturnInput, filenames: readonly string[], linkage: ScheduleCLinkage): TaxReturnInput {
  const sortedFiles = [...filenames].sort();
  const form1099Miscs = input.form1099Miscs.map((misc) => {
    const filename = fileForExtractedId(misc.id, sortedFiles);
    const linkedOwner = filename ? businessOwnerForFile(filename, linkage) : undefined;
    if (filename && /schedule-c[-_]?\d+/i.test(filename)) {
      return { ...misc, subjectToSeTax: true, owner: linkedOwner ?? misc.owner ?? "primary" };
    }
    if (
      misc.box3OtherIncomeCents > 0 &&
      misc.box1RentsCents === 0 &&
      misc.box2RoyaltiesCents === 0 &&
      misc.box8SubstitutePaymentsCents === 0
    ) {
      const zeroReceiptOwners = new Set<ScheduleCOwner>();
      linkage.ownersByBusiness.forEach((owner, index) => {
        if (owner && linkage.grossReceiptsCashCentsByBusiness?.[index] === 0) zeroReceiptOwners.add(owner);
      });
      if (zeroReceiptOwners.size === 1) {
        const [owner] = [...zeroReceiptOwners];
        if (owner && (!misc.owner || misc.owner === owner)) return { ...misc, subjectToSeTax: true, owner };
      }
    }
    return misc;
  });
  const form1099Necs = input.form1099Necs.map((nec) => {
    const filename = fileForExtractedId(nec.id, sortedFiles);
    const linkedOwner = filename ? businessOwnerForFile(filename, linkage) : undefined;
    return linkedOwner ? { ...nec, owner: linkedOwner } : nec;
  });
  const form1099Ks = input.form1099Ks.map((form1099K) => {
    const filename = fileForExtractedId(form1099K.id, sortedFiles);
    const linkedOwner = filename ? businessOwnerForFile(filename, linkage) : undefined;
    return linkedOwner ? { ...form1099K, owner: linkedOwner, isPersonalOrNonBusiness: false } : form1099K;
  });
  return TaxReturnInputSchema.parse({ ...input, form1099Miscs, form1099Necs, form1099Ks });
}
