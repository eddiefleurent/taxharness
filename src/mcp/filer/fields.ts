import { PDFCheckBox, PDFDocument, PDFDropdown, type PDFField, PDFTextField } from "pdf-lib";
import { claimsForm2555 } from "../../export/federal/f2555-fields.js";
import { hasHsaPartSevenActivity } from "../../export/federal/f5329-fields.js";
import { hasHsaAccountActivity } from "../../export/federal/f8889-fields.js";
import { extractDocumentPages } from "../../export/pdf/pdf-merge.js";
import { makeLineMath } from "../../tax/core/line-math.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { summarizeNecAndMisc } from "../../tax/core/self-employment.js";
import { calculateReturn, type TaxCalculationResult } from "../../tax/engine.js";
import { isCommunityPropertyMfsReturn } from "../../tax/scope-fences.js";
import { isJointSpouseReturn } from "../../tax/states/joint-spouse.js";
import { FEDERAL_IDENTITY_TAGS, PER_PERSON_FORMS } from "./federal-tags.js";
import type { FilerIdentity, FilerPerson } from "./input.js";
import { STATE_MFS_SHARED_SPOUSE_KEYS, stateMfsSpouseTagsFor } from "./state-mfs-tags.js";
import { stateIdentityTagsFor } from "./state-tags.js";

interface TagContext {
  filer: FilerIdentity;
  owner: FilerPerson | undefined;
  joint: boolean;
  allowSpouse?: boolean;
  separate?: boolean;
  stateMfs?: boolean;
  maxLength: number | undefined;
}

const FEDERAL_FIELD_NAME = /^(?:([a-z0-9]+)(?:_([A-Za-z0-9_]+))?\.)?(?:topmostSubform|form1|Form8283)\[\d+\]\.(.+)$/;

function formatSsn(ssn: string, maxLength: number | undefined): string {
  return maxLength !== undefined && maxLength <= 9 ? ssn : `${ssn.slice(0, 3)}-${ssn.slice(3, 5)}-${ssn.slice(5)}`;
}

function fullName(person: FilerPerson): string {
  return `${person.first} ${person.last}`;
}

function streetWithApt(filer: FilerIdentity): string {
  return filer.apt ? `${filer.streetAddress} ${filer.apt}` : filer.streetAddress;
}

function lastFirst(filer: FilerIdentity, joint: boolean): string {
  const { primary } = filer;
  const spouse = joint ? filer.spouse : undefined;
  if (!spouse) return `${primary.last}, ${primary.first}`;
  const spouseLast = spouse.last === primary.last ? "" : ` ${spouse.last}`;
  return `${primary.last}, ${primary.first} & ${spouse.first}${spouseLast}`;
}

function firstFourLetters(last: string): string {
  return last
    .replace(/[^A-Za-z]/g, "")
    .slice(0, 4)
    .toUpperCase();
}

function digitValue(ssn: string | undefined, index: string): string | undefined {
  return ssn === undefined ? undefined : ssn[Number(index)];
}

function personTag(tag: string, ctx: TagContext): string | undefined {
  const { filer, owner } = ctx;
  switch (tag) {
    case "name":
      if (!owner) return undefined;
      return ctx.joint && filer.spouse ? `${fullName(filer.primary)} & ${fullName(filer.spouse)}` : fullName(owner);
    case "primaryName":
      return fullName(filer.primary);
    case "first":
      return owner?.first;
    case "last":
      return owner?.last;
    case "ssn":
      return owner ? formatSsn(owner.ssn, ctx.maxLength) : undefined;
    case "ssnA":
      return owner?.ssn.slice(0, 3);
    case "ssnB":
      return owner?.ssn.slice(3, 5);
    case "ssnC":
      return owner?.ssn.slice(5);
    case "last4":
      return firstFourLetters(filer.primary.last);
    case "spFirst":
      return ctx.joint || ctx.allowSpouse || ctx.stateMfs ? filer.spouse?.first : undefined;
    case "spLast":
      return ctx.joint || ctx.allowSpouse || ctx.stateMfs ? filer.spouse?.last : undefined;
    case "spLastDiff":
      return (ctx.joint || ctx.allowSpouse || ctx.stateMfs) && filer.spouse && filer.spouse.last !== filer.primary.last
        ? filer.spouse.last
        : undefined;
    case "spName":
      return (ctx.joint || ctx.allowSpouse || ctx.stateMfs) && filer.spouse ? fullName(filer.spouse) : undefined;
    case "spSsnA":
      return ctx.joint || ctx.allowSpouse || ctx.stateMfs ? filer.spouse?.ssn.slice(0, 3) : undefined;
    case "spSsnB":
      return ctx.joint || ctx.allowSpouse || ctx.stateMfs ? filer.spouse?.ssn.slice(3, 5) : undefined;
    case "spSsnC":
      return ctx.joint || ctx.allowSpouse || ctx.stateMfs ? filer.spouse?.ssn.slice(5) : undefined;
    case "spSsn":
      return (ctx.joint || ctx.allowSpouse || ctx.separate || ctx.stateMfs) && filer.spouse
        ? formatSsn(filer.spouse.ssn, ctx.maxLength)
        : undefined;
    case "mfsSpouseName":
      return ctx.separate && filer.spouse ? fullName(filer.spouse) : undefined;
    case "spLast4":
      return (ctx.joint || ctx.allowSpouse || ctx.stateMfs) && filer.spouse ? firstFourLetters(filer.spouse.last) : undefined;
    case "lastFirst":
      return lastFirst(filer, ctx.joint);
    default:
      return undefined;
  }
}

function tagValue(tag: string, ctx: TagContext): string | boolean | undefined {
  const { filer } = ctx;
  if (tag.startsWith("ssnd")) return digitValue(filer.primary.ssn, tag.slice(4));
  if (tag.startsWith("spd")) return ctx.joint || ctx.allowSpouse || ctx.stateMfs ? digitValue(filer.spouse?.ssn, tag.slice(3)) : undefined;
  switch (tag) {
    case "street":
      return filer.streetAddress;
    case "streetApt":
      return streetWithApt(filer);
    case "apt":
      return filer.apt;
    case "city":
      return filer.city;
    case "state":
      return filer.state;
    case "zip":
      return ctx.maxLength !== undefined && filer.zip.length > ctx.maxLength ? filer.zip.slice(0, 5) : filer.zip;
    case "zip9":
      return filer.zip.replace(/-/g, "");
    case "zip5":
      return filer.zip.slice(0, 5);
    case "cityStateZip":
      return `${filer.city}, ${filer.state.toUpperCase()} ${filer.zip}`;
    case "routing":
      return filer.bank?.routingNumber;
    case "account":
      return filer.bank?.accountNumber;
    case "checking":
      return filer.bank ? filer.bank.accountType === "checking" : undefined;
    case "savings":
      return filer.bank ? filer.bank.accountType === "savings" : undefined;
    default:
      return personTag(tag, ctx);
  }
}

function putValue(field: PDFField, value: string | boolean): void {
  if (typeof value === "boolean") {
    if (field instanceof PDFCheckBox) {
      if (value) field.check();
      else field.uncheck();
    }
    return;
  }
  if (field instanceof PDFTextField) {
    const max = field.getMaxLength();
    field.setText(max !== undefined && value.length > max ? value.slice(0, max) : value);
  } else if (field instanceof PDFDropdown) {
    const options = field.getOptions();
    const match =
      options.find((option) => option === value) ?? options.find((option) => option.toUpperCase().startsWith(value.toUpperCase()));
    if (match !== undefined) field.select(match);
  }
}

function fill(
  field: PDFField,
  tag: string,
  filer: FilerIdentity,
  owner: FilerPerson | undefined,
  joint: boolean,
  allowSpouse = false,
  separate = false,
  stateMfs = false,
): boolean {
  const maxLength = field instanceof PDFTextField ? field.getMaxLength() : undefined;
  const value = tagValue(tag, { filer, owner, joint, allowSpouse, separate, stateMfs, maxLength });
  if (value === undefined || value === "") return false;
  putValue(field, value);
  return true;
}

interface FilerFillSummary {
  filledFields: number;
  mfsSpouseStatus?: "filled" | "missing" | "unmapped";
}

function isSpouseTag(tag: string): boolean {
  return tag.startsWith("sp");
}

export function applyFilerToStateDocument(
  doc: PDFDocument,
  templateKey: string,
  filer: FilerIdentity,
  joint?: boolean,
  filingStatus?: TaxReturnInput["filingStatus"],
  taxYear?: number,
): FilerFillSummary {
  const tags = stateIdentityTagsFor(templateKey, taxYear);
  const effectiveJoint = joint ?? filer.spouse !== undefined;
  const mfs = filingStatus === "mfs";
  const sharedSpouse = mfs && STATE_MFS_SHARED_SPOUSE_KEYS.has(templateKey);
  const mfsTags = mfs ? stateMfsSpouseTagsFor(templateKey, taxYear) : undefined;
  let filledFields = 0;
  let spouseFieldsFilled = 0;
  if (!tags) return { filledFields };
  for (const field of doc.getForm().getFields()) {
    const tag = tags[field.getName()];
    if (tag !== undefined && fill(field, tag, filer, filer.primary, effectiveJoint, false, false, sharedSpouse)) {
      filledFields += 1;
      if (mfs && isSpouseTag(tag)) spouseFieldsFilled += 1;
    }
  }
  if (mfsTags) {
    const formFieldNames = new Set(
      doc
        .getForm()
        .getFields()
        .map((field) => field.getName()),
    );
    for (const field of doc.getForm().getFields()) {
      const tag = mfsTags[field.getName()];
      if (tag !== undefined && fill(field, tag, filer, filer.primary, effectiveJoint, false, false, true)) {
        filledFields += 1;
        spouseFieldsFilled += 1;
      }
    }
    if (filer.spouse === undefined) return { filledFields };
    const allOverrideFieldsFound = Object.keys(mfsTags).every((name) => formFieldNames.has(name));
    const sharedExpected = sharedSpouse && Object.values(tags).some(isSpouseTag);
    const sharedFilled = !sharedExpected || Object.entries(tags).some(([name, tag]) => isSpouseTag(tag) && formFieldNames.has(name));
    return { filledFields, mfsSpouseStatus: spouseFieldsFilled > 0 && allOverrideFieldsFound && sharedFilled ? "filled" : "missing" };
  }
  if (!mfs || filer.spouse === undefined) return { filledFields };
  if (!sharedSpouse) return { filledFields, mfsSpouseStatus: "unmapped" };
  const hasSpouseTags = Object.values(tags).some(isSpouseTag);
  return { filledFields, mfsSpouseStatus: hasSpouseTags && spouseFieldsFilled > 0 ? "filled" : hasSpouseTags ? "missing" : "unmapped" };
}

function dropOrphanWidgets(doc: PDFDocument): void {
  const pageRefs = new Set(doc.getPages().map((page) => page.ref));
  for (const field of doc.getForm().getFields()) {
    const widgets = field.acroField.getWidgets();
    for (let index = widgets.length - 1; index >= 0; index -= 1) {
      const widget = widgets[index];
      if (widget === undefined) continue;
      const parent = widget.P();
      const widgetRef = doc.context.getObjectRef(widget.dict);
      const onPage = (parent !== undefined && pageRefs.has(parent)) || (widgetRef !== undefined && doc.findPageForAnnotationRef(widgetRef));
      if (!onPage) field.acroField.removeWidget(index);
    }
  }
}

function spouseOnlyFormKeys(input: TaxReturnInput | undefined, result?: TaxCalculationResult): ReadonlySet<string> {
  const keys = new Set<string>();
  if (input === undefined || !isJointSpouseReturn(input)) return keys;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const se = summarizeNecAndMisc(input, params, makeLineMath(input.roundingMode));
  if (se.primarySeProfitCents === 0 && se.spouseSeProfitCents !== 0) {
    keys.add("f1040sc");
    keys.add("f1040sse");
  }
  const { federal } = result ?? calculateReturn(input);
  const hsa = federal.hsa;
  if (hsa?.spouse && !hasHsaAccountActivity(hsa.primary) && hasHsaAccountActivity(hsa.spouse)) keys.add("f8889");
  const form2555Owners = (federal.form2555?.people ?? []).filter(claimsForm2555).map((person) => person.owner);
  if (form2555Owners.length === 1 && form2555Owners[0] === "spouse") keys.add("f2555");
  const primary5329 = federal.form5329?.primary.hasActivity || hasHsaPartSevenActivity(hsa?.primary);
  const spouse5329 = federal.form5329?.spouse?.hasActivity || hasHsaPartSevenActivity(hsa?.spouse);
  if (!primary5329 && spouse5329) keys.add("f5329");
  const f4137 = input.form4137;
  if (f4137) {
    const singleton = [
      f4137.cashTipsReceivedCents,
      f4137.tipsReportedToEmployerCents,
      f4137.tipsUnder20MonthlyCents,
      f4137.allocatedTipsCents,
    ].some((cents) => cents > 0);
    const primaryTips = (f4137.employers ?? []).some((employer) => employer.owner !== "spouse") || (singleton && f4137.owner !== "spouse");
    const spouseTips = (f4137.employers ?? []).some((employer) => employer.owner === "spouse") || (singleton && f4137.owner === "spouse");
    if (!primaryTips && spouseTips) keys.add("f4137");
  }
  const f8919 = input.form8919;
  if (f8919) {
    const rows = f8919.employers?.length ? f8919.employers : (f8919.entries ?? []);
    const singleton = f8919.totalWagesCents !== undefined && f8919.reasonCode !== undefined;
    const primaryWages = rows.some((row) => row.owner !== "spouse") || (singleton && f8919.owner !== "spouse");
    const spouseWages = rows.some((row) => row.owner === "spouse") || (singleton && f8919.owner === "spouse");
    if (!primaryWages && spouseWages) keys.add("f8919");
  }
  return keys;
}

function applyFilerToFederalDocument(
  doc: PDFDocument,
  filer: FilerIdentity,
  flatten: boolean,
  input?: TaxReturnInput,
  result?: TaxCalculationResult,
  defaultKey = "f8949",
): void {
  const form = doc.getForm();
  const spouseOnly = spouseOnlyFormKeys(input, result);
  const communityMfs = input !== undefined && isCommunityPropertyMfsReturn(input);
  const spouseCopyOwner = input?.filingStatus === "mfs" && !communityMfs ? undefined : filer.spouse;
  for (const field of form.getFields()) {
    const match = FEDERAL_FIELD_NAME.exec(field.getName());
    if (!match) continue;
    const key = match[1] ?? defaultKey;
    const spouseCopy = match[2]?.startsWith("spouse") === true || (match[2] === undefined && spouseOnly.has(key));
    const tag = FEDERAL_IDENTITY_TAGS[key]?.[match[3] ?? ""];
    if (tag === undefined) continue;
    const owner = spouseCopy ? spouseCopyOwner : filer.primary;
    const allowSpouse = key === "f8958" && communityMfs;
    const jointBase = input === undefined || isJointSpouseReturn(input);
    const joint = jointBase && (!spouseCopy || key === "f8889") && !PER_PERSON_FORMS.has(key) && !allowSpouse;
    const separate = (key === "f1040" || key === "f1040x") && input?.filingStatus === "mfs";
    fill(field, tag, filer, owner, joint, allowSpouse, separate);
  }
  if (flatten) {
    dropOrphanWidgets(doc);
    form.flatten();
  } else {
    form.updateFieldAppearances();
  }
}

export async function applyFilerToFederalPacket(
  bytes: Uint8Array,
  filer: FilerIdentity,
  flatten: boolean,
  input?: TaxReturnInput,
  result?: TaxCalculationResult,
  defaultKey = "f8949",
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  applyFilerToFederalDocument(doc, filer, flatten, input, result, defaultKey);
  return doc.save();
}

export async function applyFilerToPrefixedStatePacket(
  bytes: Uint8Array,
  templateKeys: readonly string[],
  filer: FilerIdentity,
  input: TaxReturnInput,
): Promise<Uint8Array> {
  if (templateKeys.length === 0) return bytes;
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const form = doc.getForm();
  const joint = isJointSpouseReturn(input);
  const mfs = input.filingStatus === "mfs";
  let filledFields = 0;
  for (const field of form.getFields()) {
    const fullName = field.getName();
    for (const key of templateKeys) {
      const prefix = `${key}.`;
      const rawName = fullName.startsWith(prefix) ? fullName.slice(prefix.length) : templateKeys.length === 1 ? fullName : undefined;
      if (rawName === undefined) continue;
      const sharedSpouse = mfs && STATE_MFS_SHARED_SPOUSE_KEYS.has(key);
      const mfsTag = mfs ? stateMfsSpouseTagsFor(key, input.taxYear)?.[rawName] : undefined;
      const tag = mfsTag ?? stateIdentityTagsFor(key, input.taxYear)?.[rawName];
      if (tag !== undefined && fill(field, tag, filer, filer.primary, joint, false, false, sharedSpouse || mfsTag !== undefined)) {
        filledFields += 1;
        break;
      }
    }
  }
  if (filledFields === 0) return bytes;
  form.updateFieldAppearances();
  return doc.save();
}

export async function applyFilerToFederalPacketWithForm8949(
  bytes: Uint8Array,
  filer: FilerIdentity,
  flatten: boolean,
  input: TaxReturnInput | undefined,
  result: TaxCalculationResult | undefined,
  extract: { pageIndices: readonly number[]; taxYear: number },
): Promise<{ federalBytes: Uint8Array; form8949Bytes: Uint8Array }> {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  applyFilerToFederalDocument(doc, filer, flatten, input, result);
  const form8949Bytes = await extractDocumentPages(doc, extract.pageIndices, extract.taxYear, flatten);
  const federalBytes = await doc.save();
  return { federalBytes, form8949Bytes };
}
