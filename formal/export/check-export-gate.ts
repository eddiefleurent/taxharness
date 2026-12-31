import assert from "node:assert/strict";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { app, type Env } from "../../src/server/app.js";
import type { OfficialIrsFormKey } from "../../src/export/acroform-filler.js";
import { mapSchedule3Fields } from "../../src/export/federal/f1040s3-fields.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import {
  form8949RowFields,
  mapForm1040Fields,
  mapForm8949Sheets,
  mapScheduleBFields,
  mapScheduleDFields,
  SCHEDULE_8812_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { evaluateExportReadiness, generateAmendmentPacket, SUPPORTING_FORMS as EXPORT_SUPPORTING_FORMS, type SupportingIrsFormKey } from "../../src/export/index.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { SUPPORTING_FORMS, warningReadinessPolicy } from "../../src/tax/index.js";
import { PROVISIONAL_2026_PARAMS, type Provisional2026WarningCode } from "../../src/tax/states/provisional-params.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { defaultSyntheticStateTemplate } from "../../tests/helpers/synthetic-templates.js";
import { CSV } from "../../tests/helpers/hardening-harness.js";
import { verifyAmendmentMissingStatePaymentsGate } from "./check-amendment-state-payments.js";
import { verifyDivergenceParity } from "./check-divergence-parity.js";
import { verifyExtractionReviewParity } from "./check-extraction-review-parity.js";
import { verifyRealWarningFixturesHttpGate } from "./real-warning-http-gate.js";

const routes = [
  { path: "/api/export/sheet", query: "" },
  { path: "/api/export/txf", query: "" },
  { path: "/api/export/pdf", query: "" },
  { path: "/api/export/pdf", query: "?form=8949" },
] as const;
const years = [2024, 2025, 2026] as const;
const flags = [false, true] as const;
const scopeFences = [
  "none",
  "MULTI_STATE_APPORTIONMENT_UNSUPPORTED",
  "FORM_8863_DETAILS_INCOMPLETE",
  "COMMUNITY_PROPERTY_FORM_8958_REQUIRED",
  "MFS_SPOUSE_ITEMIZING_CHECK",
  "FORM_2210_PENALTY_UNRESOLVED",
  "FORM_2210_UNDERPAYMENT_REVIEW",
] as const;
type ScopeFenceKind = (typeof scopeFences)[number];
const SUPPORTED_PDF_YEAR = 2025;

interface GateRow {
  path: (typeof routes)[number]["path"];
  query: (typeof routes)[number]["query"];
  taxYear: (typeof years)[number];
  persistedUnreadPages: boolean;
  unconfirmedW2Owner: boolean;
  scopeFence: ScopeFenceKind;
}

interface Observed {
  status: number;
  error: string | null;
  readiness: string | null;
  reasons: string | null;
  bodyReadiness: string | null;
  bodyStatus: string | null;
  bodyReasonCodes: string[] | null;
  bodyHasManualSteps: boolean;
  disposition: string | null;
  pages: number | null;
}

export interface ExportGateReport {
  combinations: number;
}

function* gateRows(): Generator<GateRow> {
  for (const { path, query } of routes) {
    for (const taxYear of years) {
      for (const persistedUnreadPages of flags) {
        for (const unconfirmedW2Owner of flags) {
          for (const scopeFence of scopeFences) {
            yield { path, query, taxYear, persistedUnreadPages, unconfirmedW2Owner, scopeFence };
          }
        }
      }
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSupportingKey(key: string): key is SupportingIrsFormKey {
  return key in EXPORT_SUPPORTING_FORMS;
}

function asStringField(obj: Record<string, unknown> | null, key: string): string | null {
  if (!obj) return null;
  const val = obj[key];
  return typeof val === "string" ? val : null;
}

function asNumberField(obj: Record<string, unknown> | null, key: string): number | undefined {
  if (!obj) return undefined;
  const val = obj[key];
  return typeof val === "number" ? val : undefined;
}

function asReasonList(obj: Record<string, unknown> | null, key: string): Array<{ code: string; message: string }> | null {
  if (!obj) return null;
  const val = obj[key];
  if (!Array.isArray(val)) return null;
  const out: Array<{ code: string; message: string }> = [];
  for (const item of val) {
    if (isRecord(item) && typeof item.code === "string" && typeof item.message === "string") {
      out.push({ code: item.code, message: item.message });
    }
  }
  return out;
}

const TEMPLATE_INPUT = TaxReturnInputSchema.parse(
  returnBody(
    {
      path: "/api/export/pdf",
      query: "",
      taxYear: SUPPORTED_PDF_YEAR,
      persistedUnreadPages: false,
      unconfirmedW2Owner: false,
      scopeFence: "none",
    },
    "none",
  ),
);
const TEMPLATE_RESULT = calculateReturn(TEMPLATE_INPUT);
const TEMPLATE_MAPS: Partial<Record<OfficialIrsFormKey, FormFieldValues>> = {
  f1040: mapForm1040Fields(TEMPLATE_INPUT, TEMPLATE_RESULT),
  f1040s3: mapSchedule3Fields(TEMPLATE_INPUT, TEMPLATE_RESULT),
  f1040s8: { text: { [SCHEDULE_8812_FIELDS[14]]: "" }, checkboxes: {}, warnings: [] },
  f1040sb: mapScheduleBFields(TEMPLATE_INPUT, TEMPLATE_RESULT),
  f1040sd: mapScheduleDFields(TEMPLATE_INPUT, TEMPLATE_RESULT),
  f8949: mapForm8949Sheets(TEMPLATE_INPUT, TEMPLATE_RESULT).sheets[0]?.part1?.fields ?? {
    text: { [form8949RowFields(1, 0).description]: "" },
    checkboxes: {},
    warnings: [],
  },
};
const TEMPLATE_CACHE = new Map<OfficialIrsFormKey, Promise<Uint8Array>>();

async function buildSyntheticPdfFromFields(fields: FormFieldValues, twoPages: boolean): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  if (twoPages) doc.addPage();
  const form = doc.getForm();
  for (const name of Object.keys(fields.text)) form.createTextField(name).addToPage(page);
  for (const name of Object.keys(fields.checkboxes)) form.createCheckBox(name).addToPage(page);
  return doc.save();
}

async function syntheticTemplate(key: OfficialIrsFormKey): Promise<Uint8Array | undefined> {
  const fields = TEMPLATE_MAPS[key];
  if (!fields) return undefined;
  let cached = TEMPLATE_CACHE.get(key);
  if (!cached) {
    cached = buildSyntheticPdfFromFields(fields, key !== "f1040sb");
    TEMPLATE_CACHE.set(key, cached);
  }
  return cached;
}

function dynamicTemplateLoader(rawBody: Record<string, unknown>): (key: OfficialIrsFormKey) => Promise<Uint8Array | undefined> {
  const parsed = TaxReturnInputSchema.parse(rawBody);
  const result = calculateReturn(parsed);
  return async (key) => {
    if (key === "f1040") return buildSyntheticPdfFromFields(mapForm1040Fields(parsed, result), true);
    if (key === "f1040sb") return buildSyntheticPdfFromFields(mapScheduleBFields(parsed, result), false);
    if (key === "f1040sd") return buildSyntheticPdfFromFields(mapScheduleDFields(parsed, result), true);
    if (key === "f1040s8") return syntheticTemplate("f1040s8");
    if (key === "f8949") {
      const sheets = mapForm8949Sheets(parsed, result).sheets[0];
      const merged: FormFieldValues = {
        text: { ...(sheets?.part1?.fields.text ?? {}), ...(sheets?.part2?.fields.text ?? {}) },
        checkboxes: { ...(sheets?.part1?.fields.checkboxes ?? {}), ...(sheets?.part2?.fields.checkboxes ?? {}) },
        warnings: [],
      };
      if (Object.keys(merged.text).length === 0) merged.text[form8949RowFields(1, 0).description] = "";
      return buildSyntheticPdfFromFields(merged, true);
    }
    const def = isSupportingKey(key) ? EXPORT_SUPPORTING_FORMS[key] : undefined;
    if (!def) return undefined;
    const mapped = def.map(parsed, result);
    const merged: FormFieldValues = {
      text: { ...mapped.text },
      checkboxes: { ...mapped.checkboxes },
      warnings: [],
    };
    for (const copy of mapped.extraCopies ?? []) {
      Object.assign(merged.text, copy.values.text);
      Object.assign(merged.checkboxes, copy.values.checkboxes);
    }
    return buildSyntheticPdfFromFields(merged, true);
  };
}

function returnBody(row: GateRow, scopeFence: ScopeFenceKind): Record<string, unknown> {
  return {
    ...(row.persistedUnreadPages ? { unreadPages: [{ document: 0, page: 1, reason: "empty_read" }] } : {}),
    taxYear: row.taxYear,
    roundingMode: "wholeDollar",
    state: "NC",
    ...(scopeFence === "COMMUNITY_PROPERTY_FORM_8958_REQUIRED" ? { filingStatus: "mfs", state: "CA", spouseItemizes: false } : {}),
    ...(scopeFence === "MFS_SPOUSE_ITEMIZING_CHECK" ? { filingStatus: "mfs" } : {}),
    w2s: [1, 2].map((i) => ({
      ...(row.unconfirmedW2Owner && i === 1 ? { ownerUncertain: true } : {}),
      id: `w${i}`,
      owner: "primary",
      employer: `Employer ${i}`,
      box1WagesCents: 100_000_00,
      box2FedWithheldCents: scopeFence.startsWith("FORM_2210_") ? 0 : 25_000_00,
      socialSecurityTaxWithheldCents: 6_200_00,
      ...(scopeFence === "MULTI_STATE_APPORTIONMENT_UNSUPPORTED" ? { state: i === 1 ? "NC" : "VA" } : {}),
    })),
    ...(scopeFence === "FORM_8863_DETAILS_INCOMPLETE"
      ? {
          form8863: {
            students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 400_000, meetsAotcEligibility: true }],
          },
        }
      : {}),
    ...(scopeFence === "FORM_2210_PENALTY_UNRESOLVED"
      ? { form2210: { priorYearTaxCents: 100_000_00, priorYearAgiCents: 200_000_00 } }
      : {}),
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    form1099Ints: [{ id: "interest", payer: "Bank", box1InterestCents: 2_000_00 }],
    capitalLots: [{
      id: "lot", broker: "Broker", description: "TEST LOT", source: "1099-b", term: "short",
      covered: false, proceedsCents: 2_000_00, costBasisCents: 1_500_00,
    }],
  };
}

async function observe(row: GateRow): Promise<Observed> {
  const env: Env = { LOAD_OFFICIAL_IRS_TEMPLATE: syntheticTemplate, LOAD_OFFICIAL_STATE_TEMPLATE: defaultSyntheticStateTemplate };
  const response = await app.request(`http://localhost${row.path}${row.query}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
    body: JSON.stringify(returnBody(row, row.scopeFence)),
  }, env);
  const type = response.headers.get("content-type") ?? "";
  const rawJson: unknown = type.includes("json") ? await response.json() : null;
  const json = isRecord(rawJson) ? rawJson : null;
  const pages = type.includes("pdf") ? (await PDFDocument.load(await response.arrayBuffer())).getPageCount() : null;
  const readinessObj = json && isRecord(json.readiness) ? json.readiness : null;
  const reasonsList = asReasonList(json, "reasons");
  return {
    status: response.status,
    error: asStringField(json, "error"),
    readiness: response.headers.get("X-TaxHarness-Readiness"),
    reasons: response.headers.get("X-TaxHarness-Readiness-Reasons"),
    bodyReadiness: asStringField(readinessObj, "status"),
    bodyStatus: asStringField(json, "status"),
    bodyReasonCodes: reasonsList ? reasonsList.map((r) => r.code) : null,
    bodyHasManualSteps: Array.isArray(json?.manualSteps),
    disposition: response.headers.get("Content-Disposition"),
    pages,
  };
}

function expectedStatus(row: GateRow): { status: number; error: string | null } {
  const isPdf = row.path === "/api/export/pdf";
  if (isPdf && row.query !== "" && row.taxYear !== SUPPORTED_PDF_YEAR) {
    return { status: 400, error: "export_year_unsupported" };
  }
  if (expectedReasons(row) !== "") {
    return { status: 422, error: "export_blocked_not_ready" };
  }
  return { status: 200, error: null };
}

function expectedReasons(row: GateRow): string {
  return [
    row.scopeFence !== "none" ? row.scopeFence : null,
    row.scopeFence === "COMMUNITY_PROPERTY_FORM_8958_REQUIRED" ? "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED" : null,
    row.scopeFence === "MULTI_STATE_APPORTIONMENT_UNSUPPORTED" ? "STATE_W2_STATE_MISMATCH" : null,
    row.persistedUnreadPages ? "EXTRACTION_FAILED" : null,
    row.unconfirmedW2Owner ? "W2_OWNER_UNCONFIRMED" : null,
  ].filter((code) => code !== null).join(",");
}

function expectedDisposition(row: GateRow): string {
  const base = `taxharness-${row.taxYear}`;
  if (row.path === "/api/export/txf") return `attachment; filename="${base}.txf"`;
  if (row.query !== "") return `attachment; filename="${base}-form-8949.pdf"`;
  return `attachment; filename="${base}-${row.taxYear === SUPPORTED_PDF_YEAR ? "filing-packet" : "transfer-sheet"}.pdf"`;
}

function expectedPages(row: GateRow): number {
  if (row.query !== "") return 1;
  if (row.taxYear !== SUPPORTED_PDF_YEAR) return 1;
  return row.unconfirmedW2Owner ? 8 : 11;
}

function assertObserved(row: GateRow, seen: Observed): void {
  const expected = expectedStatus(row);
  assert.equal(seen.status, expected.status, "HTTP status");
  assert.equal(seen.error, expected.error, "Error code");
  if (expected.status === 400) {
    assert.equal(seen.readiness, null, "No readiness header on a 400 refusal");
    assert.equal(seen.reasons, null, "No readiness reasons on a 400 refusal");
    return;
  }
  const reasons = expectedReasons(row);
  if (expected.status === 422) {
    assert.equal(seen.readiness, "draft", "X-TaxHarness-Readiness on 422");
    assert.equal(seen.reasons, reasons, "X-TaxHarness-Readiness-Reasons on 422");
    assert.equal(seen.bodyStatus, "draft", "422 body status");
    assert.deepEqual(seen.bodyReasonCodes, reasons.split(","), "422 body reasons");
    assert.equal(seen.bodyHasManualSteps, true, "422 body manualSteps");
    assert.equal(seen.disposition, null, "No Content-Disposition on 422");
    assert.equal(seen.pages, null, "No PDF payload on 422");
    return;
  }
  assert.equal(seen.readiness, "ready", "X-TaxHarness-Readiness");
  assert.equal(seen.reasons, "", "X-TaxHarness-Readiness-Reasons");
  assert.equal(seen.bodyReadiness, row.path === "/api/export/sheet" ? "ready" : null, "Sheet body readiness");
  if (row.path === "/api/export/sheet") return;
  assert.equal(seen.disposition, expectedDisposition(row), "Content-Disposition");
  if (row.path === "/api/export/pdf") assert.equal(seen.pages, expectedPages(row), "PDF page count");
}

async function verifySchedule8812NoSourceGate(): Promise<void> {
  const env: Env = {};
  const base = {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer 1", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
  };
  const dependent = { tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true };
  const headers = { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" };
  const required = await app.request("http://localhost/api/export/pdf", {
    method: "POST",
    headers,
    body: JSON.stringify({
      ...base,
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [dependent, dependent] },
    }),
  }, env);
  assert.equal(required.status, 503, "Schedule-8812-required no-source packet export must fail closed, never 200 ready");
  assert.equal(required.headers.get("Content-Disposition"), null);
  const requiredRaw: unknown = await required.json();
  const requiredBody = isRecord(requiredRaw) ? requiredRaw : null;
  assert.equal(asStringField(requiredBody, "error"), "irs_template_unavailable");
  const missingTemplates = requiredBody && Array.isArray(requiredBody.missingTemplates) ? requiredBody.missingTemplates : [];
  assert.ok(missingTemplates.includes("f1040s8"));

  const plain = await app.request("http://localhost/api/export/pdf?mode=transfer-sheet", {
    method: "POST",
    headers,
    body: JSON.stringify({ ...base, federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] } }),
  }, env);
  assert.equal(plain.status, 200, "No-source transfer-sheet fallback stays available without Schedule 8812");
  assert.equal(plain.headers.get("X-TaxHarness-Readiness"), "ready");
  assert.equal(plain.headers.get("Content-Disposition"), 'attachment; filename="taxharness-2025-transfer-sheet.pdf"');
  await plain.arrayBuffer();
}

function supportingFormFixture(formCode: string): Record<string, unknown> {
  const base: Record<string, unknown> = {
    taxYear: SUPPORTED_PDF_YEAR,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    fedEstimatedPaymentsCents: 40_000_00,
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer 1",
        box1WagesCents: 90_000_00,
        box2FedWithheldCents: 15_000_00, box3SsWagesCents: 90_000_00,
        state: "NC",
        box16StateWagesCents: 90_000_00,
        box17StateWithheldCents: 4_000_00,
      },
    ],
  };
  switch (formCode) {
    case "461":
      return {
        ...base,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Employer 1",
            box1WagesCents: 500_000_00,
            box2FedWithheldCents: 100_000_00,
            state: "NC",
            box16StateWagesCents: 500_000_00,
            box17StateWithheldCents: 20_000_00,
          },
        ],
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -400_000_00,
      };
    case "4562":
      return { ...base, form4562: { assets: [{ costBasisCents: 10_000_00, recoveryPeriodYears: 5, placedInServiceYear: 2025 }] } };
    case "4952":
      return {
        ...base,
        investmentInterestExpenseCents: 1_000_00,
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 5_000_00 }],
      };
    case "6252":
      return {
        ...base,
        form6252: {
          sellingPriceCents: 100_000_00,
          adjustedBasisCents: 60_000_00,
          paymentsReceivedCurrentYearCents: 20_000_00,
          isYearOfSale: true,
          term: "long",
        },
      };
    case "8815":
      return {
        ...base,
        form8815: {
          totalProceedsCents: 10_000_00,
          interestRedeemedCents: 1_000_00,
          qualifiedHigherEducationExpensesCents: 10_000_00,
          ownerAge24BeforeIssue: true,
        },
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 5_000_00 }],
      };
    case "8824":
      return {
        ...base,
        form8824: {
          relinquishedBasisCents: 50_000_00,
          likeKindFmvReceivedCents: 80_000_00,
          cashBootReceivedCents: 10_000_00,
          isRealProperty: true,
        },
      };
    case "8829":
      return {
        ...base,
        scheduleCNetProfitCents: 100_000_00,
        homeOffice: {
          method: "regular",
          squareFeet: 200,
          totalHomeSquareFeet: 2000,
          indirectMortgageInterestCents: 12_000_00,
          indirectUtilitiesCents: 4_000_00,
        },
      };
    case "5695":
      return { ...base, form5695: { solarElectricCostCents: 10_000_00 } };
    case "8958":
      return {
        ...base,
        filingStatus: "mfs",
        spouseItemizes: false,
        state: "TX",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Employer 1",
            box1WagesCents: 50_000_00,
            box2FedWithheldCents: 8_000_00,
            state: "TX",
            box16StateWagesCents: 50_000_00,
            box17StateWithheldCents: 0,
          },
        ],
        form8958: {
          spouseAllocationConfirmed: true,
          wages: { totalCents: 100_000_00, taxpayerCents: 50_000_00, spouseCents: 50_000_00 },
          taxesWithheld: { totalCents: 16_000_00, taxpayerCents: 8_000_00, spouseCents: 8_000_00 },
        },
      };
    case "8396":
      return { ...base, form8396: { mortgageInterestPaidCents: 10_000_00, certificateCreditRatePercent: 20 } };
    case "8880":
      return {
        ...base,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Employer 1",
            box1WagesCents: 20_000_00,
            box2FedWithheldCents: 1_000_00,
            state: "NC",
            box16StateWagesCents: 20_000_00,
            box17StateWithheldCents: 500_00,
          },
        ],
        saversCredit: { primary: { contributionsCents: 2_000_00, distributionsCents: 0 } },
      };
    case "8839":
      return { ...base, adoptionCredit: { children: [{ id: "c1", qualifiedExpensesCents: 10_000_00 }] } };
    case "7206":
      return { ...base, scheduleCNetProfitCents: 40_000_00, seHealthInsurance: { premiumsPaidCents: 6_000_00 } };
    case "1202":
      return {
        ...base,
        capitalLots: [
          {
            id: "qsbs-1",
            source: "1099-b",
            broker: "Broker",
            description: "Acme QSBS",
            symbol: "ACME",
            term: "long",
            dateAcquired: "2018-01-15",
            dateSold: "2025-06-01",
            proceedsCents: 300_000_00,
            costBasisCents: 100_000_00,
            isQsbs: true,
          },
        ],
      };
    case "C":
    case "SE":
    case "8995":
      return { ...base, scheduleCNetProfitCents: 40_000_00 };
    case "8995-A":
      return {
        ...base,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Employer 1",
            box1WagesCents: 220_000_00,
            box2FedWithheldCents: 45_000_00, box3SsWagesCents: 176_100_00,
            state: "NC",
            box16StateWagesCents: 220_000_00,
            box17StateWithheldCents: 10_000_00,
          },
        ],
        scheduleCNetProfitCents: 50_000_00,
        qbiW2WagesCents: 40_000_00,
      };
    case "E":
      return { ...base, scheduleEOrdinaryIncomeCents: 12_000_00 };
    case "J":
      return {
        ...base,
        fedEstimatedPaymentsCents: 35_000_00,
        scheduleF: { raisedProductsSalesCents: 120_000_00, otherFarmExpensesCents: 20_000_00 },
        scheduleJ: {
          electedFarmIncomeCents: 80_000_00,
          baseYear1TaxableIncomeCents: 10_000_00,
          baseYear1TaxCents: 1_000_00,
          baseYear2TaxableIncomeCents: 12_000_00,
          baseYear2TaxCents: 1_220_00,
          baseYear3TaxableIncomeCents: 15_000_00,
          baseYear3TaxCents: 1_568_00,
        },
      };
    case "4684":
      return {
        ...base,
        form4684: {
          sectionAEvents: [
            {
              description: "Hurricane",
              femaDisasterCode: "DR-4820",
              federallyDeclaredDisaster: true,
              isQualifiedDisasterLoss: true,
              properties: [
                {
                  description: "Residence",
                  costOrAdjustedBasisCents: 250_000_00,
                  insuranceOrReimbursementCents: 10_000_00,
                  fmvBeforeCents: 250_000_00,
                  fmvAfterCents: 200_000_00,
                },
              ],
            },
          ],
        },
      };
    case "8915-F":
      return {
        ...base,
        form1099Rs: [
          {
            id: "r-dis-spread",
            payer: "Employer 401k",
            box1GrossDistributionCents: 21_000_00,
            box2aTaxableAmountCents: 21_000_00,
            box7DistributionCode: "1",
            iraSepSimple: false,
            qualifiedDisasterRecoveryDistribution: true,
          },
        ],
      };
    case "8853-C":
      return {
        ...base,
        acceleratedDeathBenefits: {
          grossBenefitsReceivedCents: 42_000_00,
          illnessStatus: "chronically_ill",
          qualifiedLongTermCareCostsCents: 42_000_00,
          reimbursementsCents: 0,
          certifiedDays: 100,
          isPerDiem: true,
          viaticalSettlementProviderLicensed: true,
          form1099LtcReceived: true,
        },
      };
    case "8283":
      return {
        ...base,
        scheduleA: {
          stateAndLocalTaxesCents: 10_000_00,
          mortgageInterestCents: 10_000_00,
          charitableNonCashCents: 1_500_00,
        },
      };
    default:
      throw new Error(`Missing export-gate fixture for SUPPORTING_FORMS entry ${formCode}`);
  }
}

async function verifySupportingFormsGate(): Promise<number> {
  const supportingRoutes = ["/api/export/sheet", "/api/export/txf", "/api/export/pdf"] as const;
  let checked = 0;
  for (const entry of SUPPORTING_FORMS) {
    const body = supportingFormFixture(entry.formCode);
    const parsed = TaxReturnInputSchema.parse(body);
    const result = calculateReturn(parsed);
    const expectedCode = `SUPPORTING_FORM_EXPORT_INCOMPLETE:${entry.formCode}`;

    if (entry.formCode === "8829") {
      const simplifiedBody = { ...body, homeOffice: { squareFeet: 200 } };
      const simplifiedResult = calculateReturn(TaxReturnInputSchema.parse(simplifiedBody));
      assert.equal(simplifiedResult.federal.individualBreaks?.form8829?.method, "simplified", "Omitted method without actual expenses must resolve to simplified");
      assert.equal(entry.isRequired(simplifiedResult.federal), false, "Simplified 8829 fixture must not require Form 8829");
      assert.equal(result.federal.individualBreaks?.form8829?.method, "regular", "Explicit regular 8829 must resolve to regular");
      assert.equal(entry.isRequired(result.federal), true, "Regular 8829 fixture must trigger isRequired");
      const gate = evaluateExportReadiness(parsed, result, { parsedInput: parsed });
      assert.equal(gate.ok, true, "Mapped regular 8829 must pass export gate");
    } else {
      assert.equal(entry.isRequired(result.federal), true, `Fixture for ${entry.formCode} must trigger isRequired`);
    }

    const shouldBlock = !entry.hasPdfFieldMap && entry.isRequired(result.federal);
    for (const path of supportingRoutes) {
      const env:Env={
        LOAD_OFFICIAL_IRS_TEMPLATE: dynamicTemplateLoader(body),
        LOAD_OFFICIAL_STATE_TEMPLATE: defaultSyntheticStateTemplate,
      };
      const response = await app.request(
        `http://localhost${path}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
          body: JSON.stringify(body),
        },
        env,
      );
      const reasonsHeader = response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "";
      if (shouldBlock) {
        assert.equal(response.status, 422, `${entry.formCode} on ${path} must block with 422`);
        assert.equal(response.headers.get("X-TaxHarness-Readiness"), "draft", `${entry.formCode} on ${path} readiness`);
        assert.ok(reasonsHeader.split(",").includes(expectedCode), `${entry.formCode} on ${path} must report ${expectedCode}`);
      } else {
        assert.equal(response.status, 200, `${entry.formCode} on ${path} must pass with 200, got ${response.status}`);
        assert.equal(response.headers.get("X-TaxHarness-Readiness"), "ready", `${entry.formCode} on ${path} readiness`);
        assert.ok(!reasonsHeader.split(",").includes(expectedCode), `${entry.formCode} on ${path} must not report ${expectedCode}`);
      }
      checked++;
    }
  }
  return checked;
}

async function verifyReviewedWarningsHttpGate(): Promise<number> {
  const httpRoutes = ["/api/export/sheet", "/api/export/txf", "/api/export/pdf"] as const;
  const baseW2 = {
    id: "w1",
    owner: "primary",
    employer: "Employer 1",
    box1WagesCents: 60_000_00,
    box2FedWithheldCents: 10_000_00,
    state: "NC",
    box16StateWagesCents: 60_000_00,
    box17StateWithheldCents: 3_000_00,
  };
  const base: Record<string, unknown> = {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    w2s: [baseW2],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  };
  const cases: Array<{ code: string; disposition: "confirmable" | "blocking"; body: Record<string, unknown> }> = [
    {
      code: "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
      disposition: "confirmable",
      body: {
        ...base,
        form1099SAs: [{ id: "sa1", trustee: "HSA Bank", box1GrossDistributionCents: 100_000, distributionCode: "1", accountType: "hsa" }],
      },
    },
    {
      code: "EQUITY_COMP_BASIS_MISMATCH",
      disposition: "confirmable",
      body: {
        ...base,
        w2s: [{ ...baseW2, box12: [{ code: "V", amountCents: 40_000 }] }],
        capitalLots: [
          {
            id: "nso-mismatch",
            source: "1099-b",
            broker: "Broker",
            description: "ACME",
            quantity: 5,
            term: "short",
            covered: true,
            dateAcquired: "2025-02-01",
            dateSold: "2025-05-01",
            proceedsCents: 60_000,
            costBasisCents: 10_000,
            washSaleDisallowedCents: 0,
          },
        ],
        equityCompFacts: [{ id: "eq-1", lotId: "nso-mismatch", plan: "nso", quantity: 5, actualCostCents: 10_000, acquisitionFmvCents: 50_000 }],
      },
    },
    {
      code: "CAPITAL_LOT_DATE_ORDER",
      disposition: "blocking",
      body: {
        ...base,
        capitalLots: [
          {
            id: "bad-order",
            source: "1099-b",
            broker: "Broker",
            description: "Bad Date",
            term: "short",
            covered: true,
            dateAcquired: "2025-09-01",
            dateSold: "2025-03-01",
            proceedsCents: 500_000,
            costBasisCents: 400_000,
          },
        ],
      },
    },
    {
      code: "FORM_1099SA_DEATH_DISTRIBUTION_REVIEW",
      disposition: "blocking",
      body: {
        ...base,
        form1099SAs: [{ id: "sa-death", trustee: "HSA Bank", box1GrossDistributionCents: 100_000, distributionCode: "4", accountType: "hsa" }],
      },
    },
  ];
  let checked = 0;
  for (const item of cases) {
    const policy = warningReadinessPolicy(item.code);
    assert.equal(policy?.disposition, item.disposition, `${item.code} policy must be ${item.disposition}`);
    for (const reviewed of [false, true]) {
      const requestBody = reviewed ? { ...item.body, reviewedWarnings: [item.code] } : item.body;
      const shouldPass = reviewed && item.disposition === "confirmable";
      for (const path of httpRoutes) {
        const env:Env={
          LOAD_OFFICIAL_IRS_TEMPLATE: dynamicTemplateLoader(requestBody),
          LOAD_OFFICIAL_STATE_TEMPLATE: defaultSyntheticStateTemplate,
        };
        const response = await app.request(
          `http://localhost${path}`,
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
            body: JSON.stringify(requestBody),
          },
          env,
        );
        const reasonsHeader = (response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "").split(",").filter(Boolean);
        if (shouldPass) {
          assert.equal(response.status, 200, `${item.code} reviewed=${String(reviewed)} on ${path} must pass with 200`);
          assert.equal(response.headers.get("X-TaxHarness-Readiness"), "ready", `${item.code} on ${path} must be ready`);
          assert.ok(!reasonsHeader.includes(item.code), `${item.code} on ${path} must clear from reasons`);
        } else {
          assert.equal(response.status, 422, `${item.code} reviewed=${String(reviewed)} on ${path} must block with 422`);
          assert.equal(response.headers.get("X-TaxHarness-Readiness"), "draft", `${item.code} on ${path} must stay draft`);
          assert.ok(reasonsHeader.includes(item.code), `${item.code} on ${path} must report ${item.code}`);
          const rawJson: unknown = await response.json();
          const json = isRecord(rawJson) ? rawJson : null;
          assert.equal(asStringField(json, "error"), "export_blocked_not_ready", `${item.code} on ${path} error code`);
        }
        checked++;
      }
    }
  }
  return checked;
}

async function verifyProvisional2026ParamsHttpGate(): Promise<number> {
  const httpRoutes = ["/api/export/sheet", "/api/export/txf", "/api/export/pdf"] as const;
  const childAge2 = { age: 2, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true };
  const orChildCare = {
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childAge2] },
    dependentCareExpensesCents: 600_000,
    dependentCareQualifyingPersons: 1,
  };
  const make2026Body = (
    state: "AR" | "CA" | "DC" | "ID" | "MD" | "MI" | "NY" | "OR",
    wagesCents: number,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    taxYear: 2026,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...extra,
  });
  const fixtures: Record<Provisional2026WarningCode, Record<string, unknown>> = {
    AR_ADDITIONAL_CREDIT_2026_ESTIMATE: make2026Body("AR", 3_000_000, {
      w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "AR", box1WagesCents: 3_000_000, box2FedWithheldCents: 500_000 }],
    }),
    AR_LOW_INCOME_TABLE_2026_ESTIMATE: make2026Body("AR", 1_500_000, {
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
    }),
    AR_TAX_TABLES_2026_ESTIMATE: make2026Body("AR", 7_000_000, {
      w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "AR", box1WagesCents: 7_000_000, box2FedWithheldCents: 1_200_000 }],
    }),
    CA_CALEITC_YCTC_2026_ESTIMATE: make2026Body("CA", 1_500_000, {
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
    }),
    DC_STANDARD_DEDUCTION_2026_ESTIMATE: make2026Body("DC", 7_000_000, {
      w2s: [{ id: "w1", owner: "primary", employer: "Example Co", state: "DC", box1WagesCents: 7_000_000, box2FedWithheldCents: 1_200_000 }],
    }),
    ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE: make2026Body("ID", 7_000_000),
    MD_CDCC_AGI_CAP_2026_ESTIMATE: make2026Body("MD", 11_500_000, {
      mdCounty: "Montgomery",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [childAge2] },
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    }),
    MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE: make2026Body("MI", 5_000_000, {
      primaryAge: 83,
      form1099Ints: [{ id: "i1", payer: "Example Bank", box1InterestCents: 1_000_000 }],
    }),
    NY_IT214_2026_ESTIMATE: make2026Body("NY", 900_000, {
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
      nyRealPropertyTaxCredit: {
        tenure: "renter",
        rentPaidCents: 480_000,
        monthsRentPaid: 12,
        occupiedSixMonthsOrMore: true,
        ownedRealPropertyOver85k: false,
        residenceExemptFromRealPropertyTax: false,
        householdMember65OrOlder: false,
      },
    }),
    OR_KIDS_CREDIT_2026_ESTIMATE: make2026Body("OR", 2_500_000, orChildCare),
    OR_MULTNOMAH_PFA_2026_RATE_REVIEW: make2026Body("OR", 30_000_000, {
      orLocalResidency: { metroShsResident: false, multnomahPfaResident: true },
    }),
    OR_TAX_TABLES_2026_ESTIMATE: make2026Body("OR", 7_000_000),
    OR_WFHDC_2026_ESTIMATE: make2026Body("OR", 2_500_000, orChildCare),
  };
  const entries = Object.entries(PROVISIONAL_2026_PARAMS);
  assert.ok(entries.length > 0, "Expected at least one PROVISIONAL_2026_PARAMS entry");
  const fixturesByCode = new Map<string, Record<string, unknown>>(Object.entries(fixtures));
  assert.equal(
    fixturesByCode.size,
    entries.length,
    `Expected HTTP gate fixtures for all ${entries.length} PROVISIONAL_2026_PARAMS entries`,
  );
  let checked = 0;
  for (const [code, entry] of entries) {
    const baseBody = fixturesByCode.get(code);
    assert.ok(baseBody, `Missing HTTP gate fixture for ${code}`);
    assert.equal(baseBody.state, entry.state, `${code} fixture state must match ${entry.state}`);
    for (const reviewed of [false, true]) {
      const requestBody = reviewed ? { ...baseBody, reviewedWarnings: [code] } : baseBody;
      for (const path of httpRoutes) {
        const env:Env={
          LOAD_OFFICIAL_IRS_TEMPLATE: dynamicTemplateLoader(requestBody),
          LOAD_OFFICIAL_STATE_TEMPLATE: defaultSyntheticStateTemplate,
        };
        const response = await app.request(
          `http://localhost${path}`,
          {
            method: "POST",
            headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
            body: JSON.stringify(requestBody),
          },
          env,
        );
        const reasonsHeader = (response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "").split(",").filter(Boolean);
        if (entry.status === "confirmed") {
          assert.ok(!reasonsHeader.includes(code), `Confirmed ${code} on ${path} must not block export, got [${reasonsHeader.join(",")}]`);
          const otherUnconfirmedInState = entries.some(
            ([otherCode, otherEntry]) =>
              otherCode !== code && otherEntry.state === entry.state && otherEntry.status !== "confirmed",
          );
          if (!otherUnconfirmedInState || entry.state === "NY") {
            assert.equal(response.status, 200, `Confirmed ${code} reviewed=${String(reviewed)} on ${path} must allow export`);
            assert.equal(response.headers.get("X-TaxHarness-Readiness"), "ready", `Confirmed ${code} on ${path} must be ready`);
          }
        } else {
          assert.equal(response.status, 422, `${code} reviewed=${String(reviewed)} on ${path} must block with 422`);
          assert.equal(response.headers.get("X-TaxHarness-Readiness"), "draft", `${code} on ${path} must be draft`);
          assert.ok(reasonsHeader.includes(code), `${code} on ${path} must report ${code}, got [${reasonsHeader.join(",")}]`);
          const rawJson: unknown = await response.json();
          const json = isRecord(rawJson) ? rawJson : null;
          assert.equal(asStringField(json, "error"), "export_blocked_not_ready", `${code} on ${path} error`);
        }
        checked++;
      }
    }
  }
  return checked;
}

async function verifyAmendmentDualReturnGate(): Promise<number> {
  const readyBase = {
    taxYear: 2025 as const,
    filingStatus: "mfs" as const,
    spouseItemizes: false,
    state: "none" as const,
    roundingMode: "wholeDollar" as const,
    federalDependentCredits: { primaryTin: "work_ssn" as const, specialSituations: false, dependents: [] },
    form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 120_000 }],
  };
  const unreadyMfs = {
    taxYear: 2025 as const,
    filingStatus: "mfs" as const,
    state: "none" as const,
    roundingMode: "wholeDollar" as const,
    federalDependentCredits: { primaryTin: "work_ssn" as const, specialSituations: false, dependents: [] },
    form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: 120_000 }],
  };
  const unreadyDateOrder = {
    ...readyBase,
    capitalLots: [
      {
        id: "bad-lot",
        broker: "Broker",
        description: "Bad Lot",
        source: "1099-b" as const,
        term: "short" as const,
        covered: true,
        dateAcquired: "2025-09-01",
        dateSold: "2025-03-01",
        proceedsCents: 500_000,
        costBasisCents: 400_000,
      },
    ],
  };
  const scenarios = [
    {
      label: "baseline unready, corrected ready",
      corrected: readyBase,
      original: { ...unreadyMfs, form1099Ints: [] },
      expectedBaselineCodes: ["MFS_SPOUSE_ITEMIZING_CHECK"],
      expectedCorrectedCodes: [],
    },
    {
      label: "baseline ready, corrected unready",
      corrected: unreadyMfs,
      original: { ...readyBase, form1099Ints: [] },
      expectedBaselineCodes: [],
      expectedCorrectedCodes: ["MFS_SPOUSE_ITEMIZING_CHECK"],
    },
    {
      label: "both baseline and corrected unready",
      corrected: unreadyDateOrder,
      original: { ...unreadyMfs, form1099Ints: [] },
      expectedBaselineCodes: ["MFS_SPOUSE_ITEMIZING_CHECK"],
      expectedCorrectedCodes: ["CAPITAL_LOT_DATE_ORDER"],
    },
  ];
  const noTemplates = async () => undefined;
  let checked = 0;
  const root = realpathSync(mkdtempSync(join(tmpdir(), "export-gate-amend-")));
  try {
    for (const scenario of scenarios) {
      const amendment = {
        original: scenario.original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        reason: "income" as const,
        confirmed: true as const,
      };
      await assert.rejects(
        () => generateAmendmentPacket(TaxReturnInputSchema.parse(scenario.corrected), amendment, noTemplates),
        /Amendment export blocked/,
        `${scenario.label}: generateAmendmentPacket must block`,
      );
      checked++;

      const draftResult = await amendReturn({ input: scenario.corrected, amendment, outputDir: root });
      assert.equal(draftResult.isError, true, `${scenario.label}: amendReturn with outputDir must return error`);
      assert.equal(existsSync(join(root, "f1040x-draft.pdf")), false, `${scenario.label}: must not write f1040x-draft.pdf`);
      const parsedRaw: unknown = JSON.parse(draftResult.content[0]?.text ?? "{}");
      const parsed = isRecord(parsedRaw) ? parsedRaw : null;
      assert.equal(asStringField(parsed, "error"), "export_blocked_not_ready", `${scenario.label}: error code`);
      const baselineObj = parsed && isRecord(parsed.baseline) ? parsed.baseline : null;
      const correctedObj = parsed && isRecord(parsed.corrected) ? parsed.corrected : null;
      const baselineCodes = (asReasonList(baselineObj, "reasons") ?? []).map((r) => r.code);
      const correctedCodes = (asReasonList(correctedObj, "reasons") ?? []).map((r) => r.code);
      for (const code of scenario.expectedBaselineCodes) {
        assert.ok(baselineCodes.includes(code), `${scenario.label}: baseline reasons must include ${code}`);
      }
      for (const code of scenario.expectedCorrectedCodes) {
        assert.ok(correctedCodes.includes(code), `${scenario.label}: corrected reasons must include ${code}`);
      }
      checked++;
    }

    const previewResult = await amendReturn({
      input: unreadyMfs,
      amendment: {
        original: { ...readyBase, form1099Ints: [] },
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        reason: "income",
        confirmed: true,
      },
    });
    assert.equal(previewResult.isError, undefined, "amendReturn without outputDir must still allow preview");
    checked++;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return checked;
}

export async function verifyExportGate(): Promise<ExportGateReport> {
  let combinations = 0;
  for (const row of gateRows()) {
    try {
      assertObserved(row, await observe(row));
      combinations++;
    } catch (error) {
      throw new Error(`Export gate counterexample ${JSON.stringify(row)}\n${String(error)}`, { cause: error });
    }
  }
  combinations += await verifySupportingFormsGate();
  await verifySchedule8812NoSourceGate();
  combinations += await verifyReviewedWarningsHttpGate();
  combinations += await verifyProvisional2026ParamsHttpGate();
  combinations += await verifyRealWarningFixturesHttpGate(dynamicTemplateLoader, defaultSyntheticStateTemplate);
  combinations += await verifyAmendmentDualReturnGate();
  combinations += await verifyAmendmentMissingStatePaymentsGate();
  combinations += await verifyDivergenceParity();
  combinations += await verifyExtractionReviewParity(dynamicTemplateLoader);
  return { combinations };
}

if ("main" in import.meta && import.meta.main === true) {
  const report = await verifyExportGate();
  const floor = 1_050;
  if (report.combinations < floor) throw new Error(`export gate coverage drift: ${report.combinations} combinations, expected >= ${floor}`);
  console.log(report.combinations, "local export gate combinations");
  console.log("RESULT ok");
}
