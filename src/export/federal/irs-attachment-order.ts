import type { AttachedIrsForm } from "../../tax/index.js";

export type CoreAttachedFormKey = "f1040sb" | "f1040sd" | "f8949" | "f1040s8";

export type SupportingIrsFormKey = Exclude<AttachedIrsForm, "f1040"> | "f1040sh" | "f8615" | "f4137" | "f8919";

export type AttachableFederalFormKey = CoreAttachedFormKey | SupportingIrsFormKey;

export const IRS_ATTACHMENT_SEQUENCE: Readonly<Record<AttachableFederalFormKey, string>> = {
  f1040s1: "01",
  f1040s1a: "1A",
  f1040s2: "02",
  f1040s3: "03",
  f2210: "06",
  f1040sa: "07",
  f1040sb: "08",
  f1040sc: "09",
  f1040sd: "12",
  f8949: "12A",
  f1040se: "13",
  f1040sf: "14",
  f1040sr: "16",
  f1040sse: "17",
  f1116: "19",
  f1040sj: "20",
  f2441: "21",
  f4137: "24",
  f4684: "26",
  f4797: "27",
  f5329: "29",
  f6251: "32",
  f8615: "33",
  f2555: "34",
  f8283: "36",
  f8839: "38",
  f8853: "39",
  f1040sei: "43",
  f1040sh: "44",
  f1040s8: "47",
  f8606: "48",
  f8606_spouse: "48",
  f8863: "50",
  f4952: "51",
  f8889: "52",
  f8880: "54",
  f8995: "55",
  f8995a: "55A",
  f8919: "61",
  f8958: "63",
  f461: "64",
  f6252: "67",
  f8959: "71",
  f8960: "72",
  f8962: "73",
  f5695: "75",
  f6781: "82",
  f982: "94",
  f8824: "109",
  f2106: "129",
  f8396: "138",
  f8815: "167",
  f3903: "170",
  f8829: "176",
  f4562: "179",
  f7206: "206",
  f8801: "801",
  f8582: "858",
  f8915f: "915",
  f8997: "997",
};

const CORE_ATTACHED_FORM_KEYS: ReadonlySet<AttachableFederalFormKey> = new Set<CoreAttachedFormKey>([
  "f1040sb",
  "f1040sd",
  "f8949",
  "f1040s8",
]);

export function isCoreAttachedFormKey(key: AttachableFederalFormKey): key is CoreAttachedFormKey {
  return CORE_ATTACHED_FORM_KEYS.has(key);
}

export function isAttachableFederalFormKey(key: string): key is AttachableFederalFormKey {
  return Object.hasOwn(IRS_ATTACHMENT_SEQUENCE, key);
}

function parseIrsAttachmentSequence(sequence: string): { numeric: number; suffix: string } {
  const match = /^(\d+)([A-Za-z]*)$/.exec(sequence.trim());
  if (!match || match[1] === undefined) {
    throw new Error(`Invalid IRS attachment sequence: "${sequence}"`);
  }
  return { numeric: Number.parseInt(match[1], 10), suffix: (match[2] ?? "").toUpperCase() };
}

export function compareIrsAttachmentSequence(a: string, b: string): number {
  const parsedA = parseIrsAttachmentSequence(a);
  const parsedB = parseIrsAttachmentSequence(b);
  if (parsedA.numeric !== parsedB.numeric) {
    return parsedA.numeric - parsedB.numeric;
  }
  if (parsedA.suffix !== parsedB.suffix) {
    return parsedA.suffix < parsedB.suffix ? -1 : 1;
  }
  return 0;
}

export function compareIrsAttachmentKeys(a: AttachableFederalFormKey, b: AttachableFederalFormKey): number {
  const sequenceComparison = compareIrsAttachmentSequence(IRS_ATTACHMENT_SEQUENCE[a], IRS_ATTACHMENT_SEQUENCE[b]);
  if (sequenceComparison !== 0) {
    return sequenceComparison;
  }
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export const FEDERAL_ATTACHMENT_ORDER: readonly AttachableFederalFormKey[] = Object.keys(IRS_ATTACHMENT_SEQUENCE)
  .filter(isAttachableFederalFormKey)
  .sort(compareIrsAttachmentKeys);

export function deriveSupportingFormKeys(order: readonly AttachableFederalFormKey[] = FEDERAL_ATTACHMENT_ORDER): SupportingIrsFormKey[] {
  const supporting: SupportingIrsFormKey[] = [];
  for (const key of order) {
    if (!isCoreAttachedFormKey(key)) {
      supporting.push(key);
    }
  }
  return supporting;
}
