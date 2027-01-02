import { isRecord } from "../../tax/core/guards.js";
import { FILING_STATUSES, STATE_CODES, TAX_YEARS } from "../../tax/core/schemas.js";
import type { McpPrompt, McpPromptMessage } from "./protocol.js";

const TAX_YEAR_ARGUMENT = { name: "taxYear", description: `Supported tax year (${TAX_YEARS.join(", ")}).`, required: false };
const HOUSEHOLD_ARGUMENTS = [
  TAX_YEAR_ARGUMENT,
  {
    name: "filingStatus",
    description: `Filing status (${FILING_STATUSES.join(", ")}). For Qualifying Surviving Spouse (QSS), use filingStatus "mfj" with qualifyingSurvivingSpouse: true.`,
    required: false,
  },
  { name: "state", description: `State code or none (${STATE_CODES.join(", ")}).`, required: false },
];

export const MCP_PROMPTS: readonly McpPrompt[] = [
  {
    name: "tax_interview",
    title: "Tax interview",
    description: "Guide an agent through interviewing a household and calculating a provisional return with TaxHarness tools.",
    arguments: HOUSEHOLD_ARGUMENTS,
  },
  {
    name: "cross_check_1040",
    title: "Cross-check filed Form 1040",
    description: "Guide an agent through comparing a filed Form 1040 against a TaxHarness calculation.",
    arguments: [TAX_YEAR_ARGUMENT],
  },
  {
    name: "file_return",
    title: "File return bridge",
    description:
      "Guide an agent through choosing an eligible filing option, transferring return data, reconciling totals, or generating a local paper packet.",
    arguments: HOUSEHOLD_ARGUMENTS,
  },
  {
    name: "folder_to_filed",
    title: "Folder to filed return",
    description: "Take a folder of tax documents through a Returns Hub workspace, review, exports and provider reconciliation.",
    arguments: HOUSEHOLD_ARGUMENTS,
  },
  {
    name: "roll_forward_review",
    title: "Roll forward and review lineage",
    description: "Seed next year from a prior return, review the lineage diff and verify every carryforward.",
    arguments: [TAX_YEAR_ARGUMENT],
  },
  {
    name: "second_opinion_reconcile",
    title: "Second opinion on an external filing",
    description: "Audit a return prepared in other software or on paper and reconcile its totals against TaxHarness.",
    arguments: [TAX_YEAR_ARGUMENT],
  },
];

function parseTaxYear(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value === "number") {
    return Number.isInteger(value) && TAX_YEARS.some((candidate) => candidate === value) ? value : null;
  }
  if (typeof value === "string" && /^\d{4}$/.test(value)) {
    const parsed = Number(value);
    return TAX_YEARS.some((candidate) => candidate === parsed) ? parsed : null;
  }
  return null;
}

function message(text: string): { description: string; messages: McpPromptMessage[] } {
  return { description: "TaxHarness guided workflow.", messages: [{ role: "user", content: { type: "text", text } }] };
}

const COMPACT_MODE_NOTE =
  'If tools/list shows only taxharness_tool_search, taxharness_tool_call and taxharness_code_execute, run the tools below through taxharness_tool_call; call taxharness_tool_search with names: [...] for compact argKeys summaries, and add detail: "full" (or includeSchema: true) for full nested JSON Schema such as taxharness_workspace_patch.';
const COMPACT_MODE_ACTIVE_NOTE =
  'Compact tool mode is active: tools/list exposes only taxharness_tool_search, taxharness_tool_call, and taxharness_code_execute. Call taxharness_tool_search with names: [...] for compact argKeys summaries, or add detail: "full" (or includeSchema: true) for full nested JSON Schema such as taxharness_workspace_patch; run the tools below through taxharness_tool_call, or chain read-only local tools in taxharness_code_execute.';

function withCompactNote(rawLines: readonly string[], compact: boolean | undefined): string[] {
  const filtered = rawLines.filter(Boolean);
  const note = compact === true ? COMPACT_MODE_ACTIVE_NOTE : compact === false ? null : COMPACT_MODE_NOTE;
  if (note === null) return filtered;
  const stepIndex = filtered.findIndex((line) => line.startsWith("Step 1"));
  if (stepIndex === -1) return [note, ...filtered];
  return [...filtered.slice(0, stepIndex), note, ...filtered.slice(stepIndex)];
}

const CLOUD_PRIVACY_NOTE =
  "Before reading raw taxpayer documents, if you are a cloud-backed assistant, remind the user that while TaxHarness itself is local-first with zero network calls, documents shared with a cloud assistant pass through that assistant's provider.";

const PROMPT_LINES: Record<string, (context: string, year: string) => string[]> = {
  tax_interview: (context) => [
    "Interview this household for a TaxHarness tax calculation.",
    context,
    "Never ask for real SSNs, passwords, PINs, or bank details; use anonymous local labels.",
    CLOUD_PRIVACY_NOTE,
    "Step 1: call taxharness_template for the tax year, remove example records, then call taxharness_interview with input and caller-held answers (plus optional non-PII intent). Ask the returned next question and repeat.",
    "Step 2: call taxharness_validate on the completed TaxReturnInput.",
    "Step 3: call taxharness_calculate and keep all arithmetic in TaxHarness. Report formatted dollar figures from summaryUsd / taxharness_transfer_sheet rather than hand-converting integer cents. Label results provisional until filed.",
    "Step 4: for filing prep, call taxharness_transfer_sheet for the reconciled line-by-line amounts to copy into filing software and taxharness_txf for a TXF exchange file. Both anonymize caller labels and block on unresolved invariants; never treat either as filed.",
  ],
  file_return: (context) => [
    "Bridge this completed TaxHarness return to e-file or a local paper filing packet.",
    context,
    "Never send real SSNs, passwords, PINs, or bank details through TaxHarness.",
    "Step 1 (Pre-flight): run taxharness_validate, taxharness_calculate, and taxharness_filing_plan with the default compact: true for readiness checks. Stop if readyToFile is false and resolve blockingReasons first.",
    "Step 2 (Choose option): call taxharness_filing_plan with compact: false to get each option's full pros and portal guidance when comparing providers, then present all eligible options from options[] with costs, pros, and cons, and let the user choose (FreeTaxUSA, Cash App Taxes, OLT, IRS Free File Fillable Forms, Paper Packet, or TXF).",
    "Step 3 (Transfer): walk through sections[] in wizard order. In browser-assisted HITL mode, the human owns login, 2FA, CAPTCHA, SSN, bank details, e-signature, and Submit; never bypass CAPTCHAs, bot checks, or provider Terms of Service.",
    "Step 4 (Verify): run taxharness_reconcile_external on the provider Summary screen totals and require readyToSubmit === true before handing off to the human to sign and submit. For paper filing on local stdio MCP, call taxharness_filing_packet to write the separated PDFs (2 for no-income-tax states, 3 for income-tax states) and share hand-fill/mailing instructions (noting that 02-state-<CODE>-worksheet-DO-NOT-MAIL.pdf worksheets are not mail-ready).",
  ],
  cross_check_1040: (_context, year) => [
    `Cross-check an already-filed Form 1040 against TaxHarness.${year}`,
    "Never send real SSNs or taxpayer PII; use anonymous local labels and only the filed line values needed.",
    "Step 1: build the TaxReturnInput from taxharness_template and taxharness_interview, then taxharness_validate.",
    "Step 2: call taxharness_cross_check with filedText (extracted Form 1040 text) or filedLines in integer cents (and optional non-PII intent).",
    "Step 3: call taxharness_receipts for statutory citations; it returns headline receipts only, so pass lines: [...] with the disputed Form 1040 line numbers (or includeAll: true) for full citations. Report only matched/mismatch counts and line differences, without echoing PII.",
  ],
  folder_to_filed: (context) => [
    "Take this household's tax document folder from raw files to a reviewed, exportable return.",
    context,
    "Never send SSNs, passwords, PINs or bank details, and never echo names or account numbers. If a blocking reason asks only for names or SSNs, leave it for the human to complete and report it. All tax arithmetic stays in TaxHarness; amounts are integer cents.",
    CLOUD_PRIVACY_NOTE,
    "This workflow needs local stdio MCP (Returns Hub, file ingest, workspaces and exports are local-only). On HTTP MCP, build the input with taxharness_template and use taxharness_validate and taxharness_calculate instead.",
    'Step 1 (Workspace): call taxharness_hub_list to find an existing return. Otherwise call taxharness_hub_manage with action create_return, householdLabel, taxYear, label and input holding taxYear, filingStatus, state and roundingMode (use roundingMode: "wholeDollar" for filing readiness; for Qualifying Surviving Spouse, set filingStatus: "mfj" with qualifyingSurvivingSpouse: true). Keep entry.workspaceId, entry.revision (hub metadata revision), and entry.workspaceRevision (current workspace revision).',
    "Step 2 (Structured files): call taxharness_ingest_files with workspace, expectedRevision and absolute paths or directories for CSV/XLS/XLSX/TXF/JSON. Pass includeInput false unless you need the draft. Read every warning; each commit returns the next revision.",
    "Step 3 (PDFs and images): read them yourself, check taxharness://guides/extraction-records for exact W-2/1099/capitalLots field names, and call taxharness_submit_extraction with workspace, expectedRevision, includeInput: false and documents. Set legibility honestly and resolve every needs_review item from the source; never guess or zero-fill an amount.",
    "Step 4 (Calculate): call taxharness_calculate with workspace. Report formatted dollar figures from summaryUsd / taxharness_transfer_sheet rather than hand-converting integer cents.",
    "Step 5 (Review): call taxharness_check_gaps with workspace, then taxharness_workspace_status. Resolve every blockingReasons and invariants entry with taxharness_workspace_patch and expectedRevision, then recalculate. Show the human every warning and missing-document hint; call taxharness_workspace_confirm only for items the human verified. Confirm last, because later input changes clear earlier confirmations.",
    "Step 6 (Export): only when filingReadiness is ready, call taxharness_filing_plan with compact: false and present eligible free and low-cost e-file options (such as Cash App Taxes, FreeTaxUSA, or OLT) with their federal/state costs, TXF (taxharness_txf), and paper (taxharness_filing_packet) so the user chooses their filing path before downloading paper PDF templates. Then export the chosen path (taxharness_filing_packet for paper PDFs, taxharness_txf for TXF, or taxharness_transfer_sheet for software entry), and call taxharness_workspace_export_workpaper with mode redacted or full. Check the ZIP with taxharness_workpaper_verify.",
    "Step 7 (Reconcile): ask the human for the totals shown by their filing software or filled forms and pass those, not TaxHarness output, to taxharness_reconcile_external. Require readyToSubmit === true. The human signs and submits.",
  ],
  roll_forward_review: (_context, year) => [
    `Roll a prior-year return forward and verify what carried over.${year}`,
    "Never send SSNs or taxpayer PII. This workflow needs local stdio MCP.",
    "Step 1: call taxharness_hub_list and pick the prior-year return. Confirm with the human that it matches what was actually filed.",
    "Step 2: call taxharness_hub_manage with action roll_forward and the parent workspace. For standalone workspaces, call taxharness_roll_forward with workspace or targetWorkspace set to the new target being created and rollForwardFrom or sourceWorkspace set to the existing source return.",
    "Step 3: call taxharness_hub_lineage on the new workspace. Review the lineage diff and timeline. If lineage.stale or parentHeadChanged is true, the parent changed after roll-forward: report each delta and roll forward again before relying on balances.",
    "Step 4: call taxharness_workspace_status with includeInput. Go through each carryoverLedger balance and warning with the human against last year's filed forms. If a balance is wrong, correct the prior-year return and roll forward again.",
    "Step 5: ask the human whether filing status, state and dependents changed. Collect this year's documents, then follow the folder_to_filed prompt from its structured-files step.",
    "Step 6: once the last document is in and the human has verified every balance, call taxharness_workspace_confirm with confirmCarryoverLedger holding the ledger's sourceYear and entryCount (its number of entries). Adding records clears this review, so do not confirm earlier. Then recalculate and check that no blockingReasons remain.",
  ],
  second_opinion_reconcile: (_context, year) => [
    `Give a second opinion on a return prepared elsewhere (FreeTaxUSA, Cash App Taxes, OLT, other software or paper).${year}`,
    "Never send SSNs or taxpayer PII. A difference is something to investigate, not proof that either side is wrong.",
    "Step 1: build the return from source documents, not from the filing being audited (local: taxharness_ingest_files and taxharness_submit_extraction; otherwise taxharness_template), then taxharness_validate with explicit taxYear, filingStatus, state and roundingMode. If the filing shows a Form 1040 line 38 penalty, use taxharness_workspace_patch to enter form2210 with the prior-year tax and AGI and the dated payments.",
    "Step 2: call taxharness_second_opinion with a typed packet that includes required taxYear matching the return year and filed lines in integer cents, each with evidence page, printedLabel, legibility and optional sourceKind. Use the line numbers printed on the form, and set state on State lines only. On local stdio MCP a filled AcroForm PDF can go in packetPdfPath instead.",
    "Step 3: call taxharness_reconcile_external with the filed federal agiCents, taxableIncomeCents, totalTaxCents and refundOrOwedCents (line 35a as a positive refund, or line 37 as a negative amount, so it includes any line 38 penalty), plus totalTaxCents and refundOrOwedCents per state.",
    "Step 4: explain each difference with taxharness_explain_line or taxharness_receipts. taxharness_receipts returns headline receipts only, so pass lines: [...] (federal line numbers, or the state code such as CA for any State line) or includeAll: true for full statutory citations. Re-read the source before blaming the filing, and suggest professional review before any amendment.",
  ],
};

const PROMPT_NAMES = MCP_PROMPTS.map((prompt) => prompt.name).join(", ");
const UNKNOWN_PROMPT_ERROR = `Unknown prompt. Allowed prompts: ${PROMPT_NAMES}.`;
const TAX_YEAR_ERROR = `Invalid argument "taxYear". Allowed values: ${TAX_YEARS.join(", ")}.`;
const FILING_STATUS_ERROR = `Invalid argument "filingStatus". Allowed values: ${FILING_STATUSES.join(", ")}.`;
const QSS_FILING_STATUS_ALIASES = new Set(["qss", "qualifying_surviving_spouse", "qualifying_widower"]);
const QSS_FILING_STATUS_ERROR = `${FILING_STATUS_ERROR} For Qualifying Surviving Spouse, pass filingStatus "mfj" and set qualifyingSurvivingSpouse: true on the return input.`;
const STATE_ERROR = `Invalid argument "state". Allowed values: ${STATE_CODES.join(", ")}.`;

export function getMcpPrompt(
  name: unknown,
  args: unknown,
  compact?: boolean,
): { ok: true; prompt: { description: string; messages: McpPromptMessage[] } } | { ok: false; error: string } {
  if (typeof name !== "string") return { ok: false, error: UNKNOWN_PROMPT_ERROR };
  const definition = MCP_PROMPTS.find((prompt) => prompt.name === name);
  const lines = PROMPT_LINES[name];
  if (definition === undefined || lines === undefined) return { ok: false, error: UNKNOWN_PROMPT_ERROR };
  if (args !== undefined && !isRecord(args)) return { ok: false, error: "Prompt arguments must be an object." };
  const values: Record<string, unknown> = isRecord(args) ? args : {};
  const taxYear = parseTaxYear(values.taxYear);
  if (taxYear === null) return { ok: false, error: TAX_YEAR_ERROR };
  const declares = (field: string) => definition.arguments?.some((argument) => argument.name === field) === true;
  const context = [taxYear !== undefined ? `Tax year: ${taxYear}.` : null];
  if (declares("filingStatus") && values.filingStatus !== undefined) {
    const filingStatus = FILING_STATUSES.find((candidate) => candidate === values.filingStatus);
    if (filingStatus === undefined) {
      const normalized = typeof values.filingStatus === "string" ? values.filingStatus.trim().toLowerCase() : "";
      return { ok: false, error: QSS_FILING_STATUS_ALIASES.has(normalized) ? QSS_FILING_STATUS_ERROR : FILING_STATUS_ERROR };
    }
    context.push(`Filing status: ${filingStatus}.`);
  }
  if (declares("state") && values.state !== undefined) {
    const state = STATE_CODES.find((candidate) => candidate === values.state);
    if (state === undefined) return { ok: false, error: STATE_ERROR };
    context.push(`State: ${state}.`);
  }
  const year = taxYear !== undefined ? ` Tax year: ${taxYear}.` : "";
  return { ok: true, prompt: message(withCompactNote(lines(context.filter(Boolean).join(" "), year), compact).join("\n")) };
}
