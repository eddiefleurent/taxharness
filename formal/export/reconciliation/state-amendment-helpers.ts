import type { OfficialStateTemplateKey } from "../../../src/export/acroform-manifest.js";
import { type GeneratedStateAmendmentPacket, OFFICIAL_STATE_AMENDMENT_CODES } from "../../../src/export/amendments/state-amendment-packet.js";
import { planStateAmendmentEntries } from "../../../src/export/amendments/state-amendment-plans.js";
import { generateAmendmentPacket } from "../../../src/export/f1040x-fields.js";
import type { FormFieldValues } from "../../../src/export/field-format.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { type TaxCalculationResult, calculateReturn } from "../../../src/tax/engine.js";
import type { StateAmendmentReport } from "../../../src/tax/index.js";
import { type AmendmentStateTemplateKey, mustGet } from "./shared.js";
import { PDFCheckBox, PDFDocument, type PDFForm, PDFName, PDFRadioGroup, PDFTextField, ParseSpeeds } from "pdf-lib";

export type OfficialStateAmendmentCode = (typeof OFFICIAL_STATE_AMENDMENT_CODES)[number];

export type StateAmendmentFixtureProfileId = "balance_due" | "refund_increase" | "refundable_credit" | "state_only";

export interface StateAmendmentPdfVector {
  label: string;
  stateCode: OfficialStateAmendmentCode;
  expectedTemplates: readonly AmendmentStateTemplateKey[];
  extraStateTemplates?: readonly OfficialStateTemplateKey[];
  contractVerified?: boolean;
  run: (loadTemplate: (key: string) => Promise<Uint8Array | undefined>) => Promise<number>;
}

export type StateAmendmentReadback = ReturnType<typeof readStateAmendmentReadback>;

export interface StateAmendmentContractContext {
  stateCode: OfficialStateAmendmentCode;
  profile: StateAmendmentFixtureProfileId;
  label: string;
  original: TaxReturnInput;
  corrected: TaxReturnInput;
  before: TaxCalculationResult;
  after: TaxCalculationResult;
  packet: Awaited<ReturnType<typeof generateAmendmentPacket>>;
  sp: GeneratedStateAmendmentPacket;
  reportState: StateAmendmentReport;
  settlement: NonNullable<StateAmendmentReport["settlement"]>;
  netDollars: number;
  correctedTaxDollars: number;
  asIfOriginalNetDollars: number;
  priorPaidDollars: number;
  priorOverpaymentDollars: number;
  doc: PDFDocument;
  form: PDFForm;
  readbackByTemplate: Record<string, StateAmendmentReadback>;
}

export interface StateAmendmentContract {
  stateCode: OfficialStateAmendmentCode;
  label: string;
  expectedTemplates: readonly AmendmentStateTemplateKey[];
  extraStateTemplates?: readonly OfficialStateTemplateKey[];
  expectedPageCount: number;
  profiles: readonly StateAmendmentFixtureProfileId[];
  expectedMappedFields: (ctx: StateAmendmentContractContext) => ReadonlyArray<{
    templateKey: string;
    label: string;
    expected: FormFieldValues;
  }>;
  verifyStatusFields: (ctx: StateAmendmentContractContext) => number;
  verifySettlement: (ctx: StateAmendmentContractContext) => number;
  verifyLineSums: (ctx: StateAmendmentContractContext) => number;
}

export function readStateAmendmentReadback(form: PDFForm, prefix: string): {
  text: Record<string, string>;
  checkboxes: Record<string, { checked: boolean; exportValue: string }>;
  radios: Record<string, string>;
} {
  const text: Record<string, string> = {};
  const checkboxes: Record<string, { checked: boolean; exportValue: string }> = {};
  const radios: Record<string, string> = {};
  for (const field of form.getFields()) {
    const rawName = field.getName();
    if (!rawName.startsWith(prefix)) continue;
    const name = rawName.slice(prefix.length);
    if (field instanceof PDFTextField && !field.isRichFormatted()) {
      text[name] = field.getText() ?? "";
    } else if (field instanceof PDFCheckBox) {
      const exported = field.acroField.dict.get(PDFName.of("V"))?.toString().slice(1) ?? "Off";
      checkboxes[name] = { checked: Boolean(exported && exported !== "Off"), exportValue: exported };
    } else if (field instanceof PDFRadioGroup) {
      radios[name] = field.getSelected() ?? "";
    }
  }
  return { text, checkboxes, radios };
}

export function verifyStateAmendmentMappedReadback(
  label: string,
  expected: FormFieldValues,
  readback: StateAmendmentReadback,
): number {
  let checked = 0;
  for (const [name, expectedVal] of Object.entries(expected.text)) {
    const actual = readback.text[name] ?? "";
    const normActual = actual.replace(/\s+/g, " ").trim();
    const normExpected = expectedVal.replace(/\s+/g, " ").trim();
    if (normActual !== normExpected) {
      throw new Error(`${label} text ${name}: "${actual}" !== "${expectedVal}"`);
    }
    checked++;
  }
  for (const [name, expectedChecked] of Object.entries(expected.checkboxes)) {
    if (typeof expectedChecked === "string") {
      const actualExport = readback.checkboxes[name]?.exportValue ?? "";
      if (actualExport !== expectedChecked) {
        throw new Error(`${label} checkbox ${name}: "${actualExport}" !== "${expectedChecked}"`);
      }
    } else {
      const actual = readback.checkboxes[name]?.checked === true;
      if (actual !== expectedChecked) {
        throw new Error(`${label} checkbox ${name}: ${String(actual)} !== ${String(expectedChecked)}`);
      }
    }
    checked++;
  }
  for (const [name, expectedRadio] of Object.entries(expected.radios ?? {})) {
    const actual = readback.radios[name] ?? "";
    if (actual !== expectedRadio) {
      throw new Error(`${label} radio ${name}: "${actual}" !== "${expectedRadio}"`);
    }
    checked++;
  }
  return checked;
}

export function readDollarInt(readback: StateAmendmentReadback, field: string, label: string): number {
  const raw = (readback.text[field] ?? "").trim();
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`${label} field ${field}: expected integer dollar string, got "${raw}"`);
  }
  return Number(raw);
}

export function readOptionalDollarInt(readback: StateAmendmentReadback, field: string): number {
  const raw = (readback.text[field] ?? "").trim();
  if (raw === "") return 0;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new Error(`field ${field}: invalid numeric "${raw}"`);
  return parsed;
}

export function assertLineEquation(label: string, actual: number, expected: number): void {
  if (actual !== expected) throw new Error(`${label}: ${actual} !== ${expected}`);
}

export function assertStatusCheckbox(
  readback: StateAmendmentReadback,
  field: string,
  expected: boolean | string,
  label: string,
): void {
  if (typeof expected === "string") {
    const actual = readback.checkboxes[field]?.exportValue ?? "";
    if (actual !== expected) throw new Error(`${label} checkbox ${field}: "${actual}" !== "${expected}"`);
    return;
  }
  const actual = readback.checkboxes[field]?.checked === true;
  if (actual !== expected) throw new Error(`${label} checkbox ${field}: ${String(actual)} !== ${String(expected)}`);
}

export function assertStatusRadio(readback: StateAmendmentReadback, field: string, expected: string, label: string): void {
  const actual = readback.radios[field] ?? "";
  if (actual !== expected) throw new Error(`${label} radio ${field}: "${actual}" !== "${expected}"`);
}

export function stateAmendmentDraft(
  state: OfficialStateAmendmentCode,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    ...(state === "MD" ? { mdCounty: "Montgomery" } : {}),
    ...(state === "IN" ? { inCounty: "Marion" } : {}),
    ...(state === "IA" ? { iaSchoolDistrictSurtaxRate: 0 } : {}),
    ...(state === "OR" ? { orLocalResidency: { metroShsResident: false, multnomahPfaResident: false } } : {}),
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 8_000_000,
        box2FedWithheldCents: 1_200_000,
        state,
        box16StateWagesCents: 8_000_000,
        box17StateWithheldCents: 300_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...overrides,
  };
}

const STATE_AMENDMENT_CREDIT_DEPENDENTS = [
  {
    age: 5,
    qualifyingChildUnder17: true,
    tin: "work_ssn" as const,
    meetsCitizenshipRequirement: true,
    eicDetails: {
      firstName: "Ari",
      lastName: "Example",
      ssn: "000-00-0001",
      birthYear: 2020,
      relationship: "Child",
      monthsInUs: 12,
      qualifyingForEic: true,
      youngerChild: true,
    },
  },
];

function buildProfileInputs(
  state: OfficialStateAmendmentCode,
  profile: StateAmendmentFixtureProfileId,
): {
  original: TaxReturnInput;
  corrected: TaxReturnInput;
  priorPaidCents: number;
  priorOverpaymentCents: number;
} {
  if (profile === "balance_due") {
    const w2s = [
      {
        id: "w1",
        owner: "primary" as const,
        employer: "Acme Corp",
        box1WagesCents: 8_000_000,
        box2FedWithheldCents: 1_200_000,
        state,
        box16StateWagesCents: 8_000_000,
        box17StateWithheldCents: state === "ND" ? 10_000 : 100_000,
      },
    ];
    return {
      original: TaxReturnInputSchema.parse(
        stateAmendmentDraft(state, { w2s, form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 100_000 }] }),
      ),
      corrected: TaxReturnInputSchema.parse(
        stateAmendmentDraft(state, { w2s, form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 900_000 }] }),
      ),
      priorPaidCents: 40_000,
      priorOverpaymentCents: 15_000,
    };
  }
  if (profile === "refund_increase") {
    const w2s = [
      {
        id: "w1",
        owner: "primary" as const,
        employer: "Acme Corp",
        box1WagesCents: 8_000_000,
        box2FedWithheldCents: 1_200_000,
        state,
        box16StateWagesCents: 8_000_000,
        box17StateWithheldCents: 600_000,
      },
    ];
    return {
      original: TaxReturnInputSchema.parse(
        stateAmendmentDraft(state, { w2s, form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 1_500_000 }] }),
      ),
      corrected: TaxReturnInputSchema.parse(stateAmendmentDraft(state, { w2s, form1099Ints: [] })),
      priorPaidCents: 10_000,
      priorOverpaymentCents: 5_000,
    };
  }
  if (profile === "state_only") {
    const baseW2 = {
      id: "w1",
      owner: "primary" as const,
      employer: "Acme Corp",
      box1WagesCents: 8_000_000,
      box2FedWithheldCents: 1_200_000,
      state,
      box16StateWagesCents: 8_000_000,
    };
    const interest = [{ id: "i1", payer: "Bank", box1InterestCents: 100_000 }];
    return {
      original: TaxReturnInputSchema.parse(
        stateAmendmentDraft(state, { w2s: [{ ...baseW2, box17StateWithheldCents: 300_000 }], form1099Ints: interest }),
      ),
      corrected: TaxReturnInputSchema.parse(
        stateAmendmentDraft(state, { w2s: [{ ...baseW2, box17StateWithheldCents: 100_000 }], form1099Ints: interest }),
      ),
      priorPaidCents: 40_000,
      priorOverpaymentCents: 15_000,
    };
  }
  const creditBase = stateAmendmentDraft(state, {
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 2_500_000,
        box2FedWithheldCents: 200_000,
        state,
        box16StateWagesCents: 2_500_000,
        box17StateWithheldCents: 100_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: STATE_AMENDMENT_CREDIT_DEPENDENTS },
    earnedIncomeCredit: {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
    },
  });
  return {
    original: TaxReturnInputSchema.parse({ ...creditBase, form1099Ints: [] }),
    corrected: TaxReturnInputSchema.parse({
      ...creditBase,
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 100_000 }],
    }),
    priorPaidCents: 0,
    priorOverpaymentCents: 0,
  };
}

export async function dedicatedAmendmentPacket(
  state: OfficialStateAmendmentCode,
  loadTemplate: (key: string) => Promise<Uint8Array | undefined>,
) {
  const original = TaxReturnInputSchema.parse(
    stateAmendmentDraft(state, { form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 100_000 }] }),
  );
  const corrected = TaxReturnInputSchema.parse(
    stateAmendmentDraft(state, { form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 900_000 }] }),
  );
  const packet = await generateAmendmentPacket(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { [state]: { paidCents: 40_000, overpaymentCents: 15_000 } },
      reason: "income",
      confirmed: true,
    },
    loadTemplate,
  );
  const sp = mustGet(packet.statePackets.find((p) => p.code === state), `${state} state packet`);
  if (sp.tier !== "official" || sp.fallback) {
    throw new Error(`${state} amendment packet fell back to ${sp.tier}: ${sp.fallbackReason ?? "unknown"}`);
  }
  const reportState = mustGet(packet.report.states.find((s) => s.code === state), `${state} amendment report`);
  const settlement = mustGet(reportState.settlement ?? undefined, `${state} settlement`);
  const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
  return {
    original,
    corrected,
    packet,
    sp,
    reportState,
    settlement,
    netDollars: (settlement.additionalRefundCents - settlement.additionalOwedCents) / 100,
    doc,
    form: doc.getForm(),
  };
}

export function assertAmendmentNet(label: string, actual: number, expected: number): void {
  if (actual !== expected) throw new Error(`${label} settlement ${actual} !== engine ${expected}`);
}

export function plannedEntriesFor(ctx: StateAmendmentContractContext): ReadonlyArray<{
  templateKey: string;
  label: string;
  expected: FormFieldValues;
}> {
  const entries = mustGet(
    planStateAmendmentEntries({
      code: ctx.stateCode,
      input: ctx.corrected,
      beforeState: ctx.before.state,
      before: ctx.before,
      afterState: ctx.after.state,
      after: ctx.after,
      stateReport: ctx.reportState,
      report: ctx.packet.report,
      amendInput: {
        isAmended: true,
        priorPaidCents: ctx.settlement.priorPaidCents,
        priorOverpaymentCents: ctx.settlement.priorOverpaymentCents,
        explanation: ctx.packet.report.explanation,
      },
    }),
    `${ctx.stateCode} planned amendment entries`,
  );
  return entries.map((entry) => ({ templateKey: entry.templateKey, label: `${ctx.label} (${entry.label})`, expected: entry.values }));
}

export async function buildStateAmendmentContractContext(
  contract: StateAmendmentContract,
  profile: StateAmendmentFixtureProfileId,
  loadTemplate: (key: string) => Promise<Uint8Array | undefined>,
): Promise<StateAmendmentContractContext> {
  const label = `${contract.label} [${profile}]`;
  const { original, corrected, priorPaidCents, priorOverpaymentCents } = buildProfileInputs(contract.stateCode, profile);
  const packet = await generateAmendmentPacket(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { [contract.stateCode]: { paidCents: priorPaidCents, overpaymentCents: priorOverpaymentCents } },
      reason: "income",
      confirmed: true,
    },
    loadTemplate,
  );
  const sp = mustGet(packet.statePackets.find((p) => p.code === contract.stateCode), `${label} state packet`);
  if (sp.tier !== "official" || sp.fallback) {
    throw new Error(`${label} fell back to ${sp.tier}: ${sp.fallbackReason ?? "unknown"}`);
  }
  const reportState = mustGet(packet.report.states.find((s) => s.code === contract.stateCode), `${label} amendment report`);
  const settlement = mustGet(reportState.settlement ?? undefined, `${label} settlement`);
  const before = calculateReturn(original);
  const after = calculateReturn(corrected);
  const netDollars = (settlement.additionalRefundCents - settlement.additionalOwedCents) / 100;
  const correctedTaxDollars = Math.round(after.state.totalTaxCents / 100);
  const asIfOriginalNetDollars = Math.round((after.state.refundCents - after.state.amountOwedCents) / 100);
  if (profile === "balance_due" && netDollars >= 0) {
    throw new Error(`${label} expected balance-due fixture (netDollars < 0), got ${netDollars}`);
  }
  if (profile === "refund_increase" && netDollars <= 0) {
    throw new Error(`${label} expected refund-increase fixture (netDollars > 0), got ${netDollars}`);
  }
  if (profile === "refundable_credit" && (after.state.refundableCreditsCents ?? 0) <= 0) {
    throw new Error(`${label} expected positive refundableCreditsCents, got ${after.state.refundableCreditsCents ?? 0}`);
  }
  if (profile === "state_only" && packet.report.rows.some((row) => row.changeCents !== 0)) {
    throw new Error(`${label} expected state-only fixture (no federal changes)`);
  }
  const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
  const form = doc.getForm();
  const templateKeys = [...contract.expectedTemplates, ...(contract.extraStateTemplates ?? [])];
  const readbackByTemplate = Object.fromEntries(
    templateKeys.map((key) => [key, readStateAmendmentReadback(form, `${key}.`)]),
  );
  return {
    stateCode: contract.stateCode,
    profile,
    label,
    original,
    corrected,
    before,
    after,
    packet,
    sp,
    reportState,
    settlement,
    netDollars,
    correctedTaxDollars,
    asIfOriginalNetDollars,
    priorPaidDollars: Math.round(settlement.priorPaidCents / 100),
    priorOverpaymentDollars: Math.round(settlement.priorOverpaymentCents / 100),
    doc,
    form,
    readbackByTemplate,
  };
}

export function verifyStateAmendmentContractReadback(
  contract: StateAmendmentContract,
  ctx: StateAmendmentContractContext,
): number {
  if (ctx.sp.pageCount !== contract.expectedPageCount) {
    throw new Error(`${ctx.label} sp.pageCount ${ctx.sp.pageCount} !== expected ${contract.expectedPageCount}`);
  }
  if (ctx.doc.getPageCount() !== contract.expectedPageCount) {
    throw new Error(`${ctx.label} doc.getPageCount() ${ctx.doc.getPageCount()} !== expected ${contract.expectedPageCount}`);
  }
  let checked = 2;
  for (const item of contract.expectedMappedFields(ctx)) {
    const readback = mustGet(ctx.readbackByTemplate[item.templateKey], `${ctx.label} readback for ${item.templateKey}`);
    checked += verifyStateAmendmentMappedReadback(item.label, item.expected, readback);
  }
  checked += contract.verifyStatusFields(ctx);
  checked += contract.verifySettlement(ctx);
  checked += contract.verifyLineSums(ctx);
  return checked;
}

export function compileStateAmendmentContract(contract: StateAmendmentContract): StateAmendmentPdfVector[] {
  return contract.profiles.map((profile) => ({
    label: `${contract.label} [${profile}]`,
    stateCode: contract.stateCode,
    expectedTemplates: contract.expectedTemplates,
    ...(contract.extraStateTemplates ? { extraStateTemplates: contract.extraStateTemplates } : {}),
    contractVerified: true,
    run: async (loadTemplate) => {
      const ctx = await buildStateAmendmentContractContext(contract, profile, loadTemplate);
      return verifyStateAmendmentContractReadback(contract, ctx);
    },
  }));
}

