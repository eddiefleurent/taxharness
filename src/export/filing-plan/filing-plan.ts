import { sumSafeCents } from "../../tax/core/money.js";
import type { StateCode, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { type FilingReadinessReason, form1040BalanceLines, form1040NetBalanceCents, parseReturnDraft } from "../../tax/index.js";
import { NO_INCOME_TAX_STATES } from "../../tax/states/client.js";
import { hasOfficialAcroFormTemplates, SUPPORTED_ACROFORM_YEARS } from "../acroform-years.js";
import { evaluateExportReadiness } from "../export-readiness.js";
import { expandExportInput } from "../parse-export-input.js";
import { type ExportReadiness2026, evaluateReturn2026Readiness } from "../readiness-matrix-2026.js";
import { type StateFilingPortal, stateFilingPortalsFor } from "../state-filing-portals.js";
import { buildPaperPacketAttachments } from "./filing-plan-attachments.js";
import {
  type FilingOptionPlan,
  HAND_FILL_PII_FIELDS,
  IRS_DIRECT_PAY_URL,
  type IrsMailingAddress,
  irsMailingAddressFor,
  MFS_SPOUSE_HAND_FILL_FIELD,
  MFS_STATE_SPOUSE_HAND_FILL_FIELD,
  residenceStateForMailing,
} from "./filing-plan-data.js";
import { buildFilingPlanSections, type FilingPlanSection } from "./filing-plan-sections.js";
import { describeTxfCoverage as computeTxfCoverage } from "./filing-plan-txf.js";

export { scheduleDForm8949Lots, scheduleDForm8949Pages } from "../federal/capital-form-amounts.js";
export {
  type FilingOptionId,
  type FilingOptionPlan,
  type IrsMailingAddress,
  MFS_SPOUSE_HAND_FILL_FIELD,
  MFS_STATE_SPOUSE_HAND_FILL_FIELD,
} from "./filing-plan-data.js";
export type { FilingPlanField, FilingPlanSection } from "./filing-plan-sections.js";
export { describeTxfCoverage, type TxfCategoryId, type TxfCoverage } from "./filing-plan-txf.js";

export interface ExpectedFederalTotals {
  wagesCents: number;
  totalIncomeCents: number;
  agiCents: number;
  deductionUsed: "standard" | "itemized";
  deductionCents: number;
  obbbDeductionsCents?: number;
  qbiDeductionCents?: number;
  taxableIncomeCents: number;
  totalTaxCents: number;
  totalWithheldCents: number;
  totalPaymentsCents: number;
  refundOrOwedCents: number;
}

interface ExpectedStateTotals {
  code: StateCode;
  status: string;
  residency: string;
  taxableIncomeCents: number;
  totalTaxCents: number;
  taxBeforeRefundableCreditsCents?: number;
  refundableCreditsCents?: number;
  withholdingCents: number;
  refundOrOwedCents: number;
}

export function stateRefundableCreditSummary(state: {
  totalTaxCents: number;
  refundableCreditsCents?: number;
  absorbedRefundableCreditsCents?: number;
}) {
  const absorbed = state.absorbedRefundableCreditsCents ?? 0;
  const refundableCreditsCents = sumSafeCents([state.refundableCreditsCents ?? 0, absorbed]);
  return refundableCreditsCents > 0
    ? { taxBeforeRefundableCreditsCents: sumSafeCents([state.totalTaxCents, absorbed]), refundableCreditsCents }
    : {};
}

interface PaperPacketMetadata {
  supported: boolean;
  irsMailingAddress: IrsMailingAddress;
  directPayUrl: string;
  requiredAttachments: string[];
  handFillPiiFields: readonly string[];
}

export interface FilingPlan {
  taxYear: number;
  filingStatus: string;
  readyToFile: boolean;
  readinessStatus: "ready" | "draft";
  blockingReasons: FilingReadinessReason[];
  manualSteps: FilingReadinessReason[];
  options: FilingOptionPlan[];
  officialChannels: readonly OfficialFilingChannel[];
  statePortals: StateFilingPortal[];
  sections: FilingPlanSection[];
  expectedTotals: { federal: ExpectedFederalTotals; states: ExpectedStateTotals[] };
  paperPacket: PaperPacketMetadata;
  exportReadiness2026?: ExportReadiness2026;
}

interface OfficialFilingChannel {
  id: "irs_direct_file" | "state_revenue_portal";
  name: string;
  status: string;
  guidance: string;
  statePortals?: StateFilingPortal[];
}

export const OFFICIAL_FILING_CHANNELS: readonly OfficialFilingChannel[] = [
  {
    id: "irs_direct_file",
    name: "IRS Direct File",
    status: "availability_unverified",
    guidance:
      "IRS Direct File was an IRS-run free filing pilot limited to certain states and tax situations. Its availability has varied by tax year and TaxHarness does not assume it is offered; verify current status and eligibility on irs.gov before planning around it.",
  },
  {
    id: "state_revenue_portal",
    name: "Official state revenue portal / direct e-file",
    status: "check_state",
    guidance:
      "Many states run a free official portal or direct e-file program. Check your state revenue department's website for current-year eligibility; TaxHarness totals can be used to cross-check what the portal computes.",
  },
];

interface BuildFilingPlanOptions {
  irsFreeFileAgiLimitCents?: number;
}

function activeIncomeStates(input: TaxReturnInputDraft, result: TaxCalculationResult): StateCode[] {
  const noTax = new Set<string>(NO_INCOME_TAX_STATES);
  if (result.stateReturns && result.stateReturns.length > 0) {
    return result.stateReturns
      .filter((s) => s.status === "calculated" || (s.status !== "no_income_tax" && !noTax.has(s.code)))
      .map((s) => s.code);
  }
  const code = input.state ?? "none";
  if (code === "none" || result.state.status === "no_income_tax") return [];
  if (noTax.has(code) && result.state.status !== "calculated") return [];
  return [code];
}

function hasActiveForm1116(result: TaxCalculationResult): boolean {
  const { federal } = result;
  return [federal.form1116, federal.form1116General, federal.form1116ForeignBranch, federal.form1116Section951a].some((form) =>
    Boolean(form && (form.foreignTaxPaidCents > 0 || form.priorCarryforwardCents > 0 || form.carryforwardOutCents > 0)),
  );
}

function buildOptions(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  agiLimitCents: number,
  preParsedInput?: TaxReturnInput,
): FilingOptionPlan[] {
  const incomeStates = activeIncomeStates(input, result);
  const hasStateReturn = incomeStates.length > 0;
  const isMultiStateOrPartYear = (input.partYearStates?.length ?? 0) > 0 || incomeStates.length > 1;
  const hasComplex1116 = hasActiveForm1116(result);
  const txfCoverage = computeTxfCoverage(input, result, preParsedInput);
  const hasTxfRecords = txfCoverage.hasRecords;
  const paperSupported = hasOfficialAcroFormTemplates(input.taxYear);
  const oltFreeState = result.federal.agiCents <= agiLimitCents;

  const isPriorFilingYear = !hasOfficialAcroFormTemplates(input.taxYear) && input.taxYear < Math.min(...SUPPORTED_ACROFORM_YEARS);
  const cashAppDisqualifiers: string[] = [];
  if (isPriorFilingYear) {
    cashAppDisqualifiers.push(`Cash App Taxes only supports current-year filing, not prior tax year ${input.taxYear}.`);
  }
  if (isMultiStateOrPartYear) {
    cashAppDisqualifiers.push("Cash App Taxes does not support multiple states or part-year/nonresident state returns.");
  }
  if (hasComplex1116) {
    cashAppDisqualifiers.push("Cash App Taxes has limited Form 1116 foreign tax credit support.");
  }
  const cashAppEligible = cashAppDisqualifiers.length === 0;

  const ffffDisqualifiers: string[] = [];
  if (isPriorFilingYear) {
    ffffDisqualifiers.push(
      `IRS Free File Fillable Forms only supports current-year returns (Jan–Oct), not prior tax year ${input.taxYear}.`,
    );
  }
  if (hasStateReturn) {
    ffffDisqualifiers.push(`IRS Free File Fillable Forms is federal-only and does not prepare ${incomeStates.join("/")} state returns.`);
  }
  const ffffEligible = ffffDisqualifiers.length === 0;

  const paperDisqualifiers = paperSupported ? [] : [`Official AcroForm templates are not bundled for tax year ${input.taxYear}.`];
  const txfDisqualifiers = hasTxfRecords
    ? []
    : ["No W-2, 1099-INT/DIV/R/NEC/MISC/G, SSA-1099, 1098-E, 1099-B capital lot, Schedule A/C/E, or K-1 records to export as TXF."];

  return [
    {
      id: "freetaxusa",
      name: "FreeTaxUSA",
      eligible: true,
      recommended: isMultiStateOrPartYear || !cashAppEligible,
      disqualifiers: [],
      estimatedCostUsd: hasStateReturn
        ? `$0 federal / $15.99 per state (${incomeStates.length} ${incomeStates.length === 1 ? "state" : "states"}: ${incomeStates.join(", ")})`
        : "$0 federal",
      pros: [
        "Supports full federal + multi-state + part-year/nonresident returns",
        "Allows 1099-B summary entry with Form 8949 PDF upload",
        "Supports Schedule C, 1099-R, Form 8606, and Form 1116",
      ],
      cons: [
        hasStateReturn
          ? "Charges $15.99 per state return; does not support Form 1040-NR"
          : "Requires manual wizard entry; does not support Form 1040-NR",
      ],
    },
    {
      id: "cashapp",
      name: "Cash App Taxes",
      eligible: cashAppEligible,
      recommended: cashAppEligible && hasStateReturn,
      disqualifiers: cashAppDisqualifiers,
      estimatedCostUsd: "$0 federal / $0 state",
      pros: ["$0 federal and $0 state filing", "Supports most common W-2, 1099, and single-state returns"],
      cons: ["No multi-state or part-year/nonresident returns; limited K-1/foreign income support", "Requires a Cash App account"],
    },
    {
      id: "olt",
      name: "OLT (OnLine Taxes)",
      eligible: true,
      recommended: false,
      disqualifiers: [],
      estimatedCostUsd: hasStateReturn
        ? oltFreeState
          ? "$0 federal / $0 state (subject to IRS Free File AGI & eligibility rules)"
          : "$0 federal / $9.95 per state"
        : "$0 federal",
      pros: ["Low-cost state filing ($9.95, or $0 under IRS Free File eligibility rules)", "Supports multi-state and part-year returns"],
      cons: [
        "Older wizard UI; Free File $0 state requires meeting current-year IRS Free File AGI/criteria",
        "Manual entry for most schedules",
      ],
    },
    {
      id: "ffff",
      name: "IRS Free File Fillable Forms",
      eligible: ffffEligible,
      recommended: ffffEligible,
      disqualifiers: ffffDisqualifiers,
      estimatedCostUsd: "$0 federal-only",
      pros: ["$0 direct IRS e-file with no commercial upsells", "Line-for-line Form 1040 transfer from TaxHarness"],
      cons: ["Federal-only (no state returns)", "Current tax year only, available Jan–Oct; requires manual form math checks"],
    },
    {
      id: "paper",
      name: "Paper Filing (TaxHarness PDF Packet)",
      eligible: paperSupported,
      recommended: false,
      disqualifiers: paperDisqualifiers,
      estimatedCostUsd: "$0 federal + state (postage only)",
      pros: ["Zero third-party accounts", "Available year-round", "Pre-filled official IRS & state PDFs"],
      cons: ["Must print, hand-fill PII, attach W-2 Copy B, and mail", "Slower IRS refund processing than e-file"],
    },
    {
      id: "txf",
      name: "TXF Investment Import (TurboTax / H&R Block Desktop / CPA)",
      eligible: hasTxfRecords,
      recommended: false,
      disqualifiers: txfDisqualifiers,
      estimatedCostUsd: "$0 TXF export (desktop software or CPA fees apply)",
      pros: [
        "Imports W-2, 1099-INT/DIV/R/NEC/MISC/G, SSA-1099, 1098-E, 1099-B lots, and Schedule A/C/E and K-1 records directly into desktop software",
      ],
      cons: ["Exports the TXF record types listed above; state returns entered separately", ...txfCoverage.manualEntryNotices],
    },
  ];
}

function exportReadiness2026For(input: TaxReturnInputDraft, result: TaxCalculationResult): ExportReadiness2026 {
  const { officialPacketReady, missingOfficialForms, provisionalStateParams, usableFallback } = evaluateReturn2026Readiness(input, result);
  return { officialPacketReady, missingOfficialForms, provisionalStateParams, usableFallback };
}

export function buildFilingPlan(input: TaxReturnInputDraft, result: TaxCalculationResult, options?: BuildFilingPlanOptions): FilingPlan {
  const reportedInput = parseReturnDraft(input);
  const parsedInput = expandExportInput(reportedInput);
  const gate = evaluateExportReadiness(input, result, { parsedInput });
  const mapReason = (item: FilingReadinessReason): FilingReadinessReason => ({
    code: item.code,
    message: item.message,
    ...(item.confirmable !== undefined ? { confirmable: item.confirmable } : {}),
    ...(item.confirmLabel !== undefined ? { confirmLabel: item.confirmLabel } : {}),
  });
  const blockingReasons = gate.readiness.reasons.map(mapReason);
  const readyToFile = result.invariants.length === 0 && gate.ok;
  const f = result.federal;

  const expectedStates: ExpectedStateTotals[] =
    result.stateReturns && result.stateReturns.length > 0
      ? result.stateReturns.map((s) => ({
          code: s.code,
          status: s.status,
          residency: s.residency,
          taxableIncomeCents: s.taxableIncomeCents,
          totalTaxCents: s.totalTaxCents,
          ...stateRefundableCreditSummary(s),
          withholdingCents: s.withholdingCents,
          refundOrOwedCents: sumSafeCents([s.refundCents, -s.amountOwedCents]),
        }))
      : input.state && input.state !== "none"
        ? [
            {
              code: input.state,
              status: result.state.status,
              residency: "full_year",
              taxableIncomeCents: result.state.taxableIncomeCents,
              totalTaxCents: result.state.totalTaxCents,
              ...stateRefundableCreditSummary(result.state),
              withholdingCents: result.state.withholdingCents,
              refundOrOwedCents: sumSafeCents([result.state.refundCents, -result.state.amountOwedCents]),
            },
          ]
        : [];

  const requiredAttachments = buildPaperPacketAttachments(parsedInput, result, reportedInput.w2s);

  const owesTax = form1040BalanceLines(f).owedCents > 0;
  const primaryState: StateCode = residenceStateForMailing(input.state, input.partYearStates);
  const statePortals = stateFilingPortalsFor(activeIncomeStates(input, result));
  const officialChannelsWithPortals: OfficialFilingChannel[] = OFFICIAL_FILING_CHANNELS.map((channel) =>
    channel.id === "state_revenue_portal" ? { ...channel, statePortals } : channel,
  );

  return {
    taxYear: input.taxYear,
    filingStatus: result.filingStatus,
    readyToFile,
    readinessStatus: gate.readiness.status,
    blockingReasons,
    manualSteps: gate.readiness.manualSteps.map(mapReason),
    options: buildOptions(input, result, options?.irsFreeFileAgiLimitCents ?? 5_100_000, parsedInput),
    officialChannels: officialChannelsWithPortals,
    statePortals,
    sections: buildFilingPlanSections(input, result, parsedInput),
    expectedTotals: {
      federal: {
        wagesCents: f.wagesCents,
        totalIncomeCents: f.totalIncomeCents,
        agiCents: f.agiCents,
        deductionUsed: f.deductionUsed,
        deductionCents: f.deductionCents,
        ...(f.obbbDeductionsCents > 0 ? { obbbDeductionsCents: f.obbbDeductionsCents } : {}),
        ...(f.qbiDeductionCents > 0 ? { qbiDeductionCents: f.qbiDeductionCents } : {}),
        taxableIncomeCents: f.taxableIncomeCents,
        totalTaxCents: f.totalTaxCents,
        totalWithheldCents: f.totalWithheldCents,
        totalPaymentsCents: f.totalPaymentsCents,
        refundOrOwedCents: form1040NetBalanceCents(f),
      },
      states: expectedStates,
    },
    paperPacket: {
      supported: hasOfficialAcroFormTemplates(input.taxYear),
      irsMailingAddress: irsMailingAddressFor(primaryState, owesTax, input.taxYear),
      directPayUrl: IRS_DIRECT_PAY_URL,
      requiredAttachments,
      handFillPiiFields:
        input.filingStatus === "mfs"
          ? [...HAND_FILL_PII_FIELDS, MFS_SPOUSE_HAND_FILL_FIELD, ...(primaryState !== "none" ? [MFS_STATE_SPOUSE_HAND_FILL_FIELD] : [])]
          : HAND_FILL_PII_FIELDS,
    },
    ...(input.taxYear === 2026 ? { exportReadiness2026: exportReadiness2026For(input, result) } : {}),
  };
}
