import { FILING_STATUSES, STATE_CODES, TAX_YEARS } from "../../tax/core/schemas.js";
import { ALL_FILING_STATES, CALCULATED_STATES, NO_INCOME_TAX_STATES } from "../../tax/states/client.js";
import { taxInputJsonSchema } from "./input-diagnostics.js";
import type { McpResource, McpResourceContent } from "./protocol.js";
import { MCP_TOOLS } from "./tools.js";

const CATALOG_RESOURCE: McpResource = {
  uri: "taxharness://catalog",
  name: "catalog",
  title: "TaxHarness catalog",
  description:
    "Supported tax years, filing statuses, state codes, and every tool name: the 19 HTTP tools plus the stdio-only packet, ingest, workspace, hub, amendment, and UI bridge tools.",
  mimeType: "application/json",
};

const HEADLESS_CATALOG_RESOURCE: McpResource = {
  ...CATALOG_RESOURCE,
  description:
    "Supported tax years, filing statuses, state codes, and every tool name: the 19 HTTP tools plus the stdio-only packet, ingest, workspace, hub, and amendment tools.",
};

export const MCP_RESOURCES: readonly McpResource[] = [
  CATALOG_RESOURCE,
  {
    uri: "taxharness://schema/tax-return-input",
    name: "tax-return-input-schema",
    title: "TaxReturnInput schema",
    description:
      "Full JSON schema for TaxReturnInput (over 200 KB). Prefer taxharness_template with fields: [...] for the fields you need.",
    mimeType: "application/json",
  },
  {
    uri: "taxharness://guides/interview",
    name: "interview-guide",
    title: "Interview guide",
    description: "Concise deterministic interview and privacy workflow guide.",
    mimeType: "text/markdown",
  },
  {
    uri: "taxharness://guides/filing",
    name: "filing-guide",
    title: "Filing bridge guide",
    description: "Last-mile filing bridge workflow for e-file transfer, external reconciliation, and local paper packets.",
    mimeType: "text/markdown",
  },
];

export const WORKSPACE_GUIDE_URI = "taxharness://guides/workspace";
export const EXTRACTION_RECORDS_GUIDE_URI = "taxharness://guides/extraction-records";
const WORKSPACE_RESOURCE: McpResource = {
  uri: WORKSPACE_GUIDE_URI,
  name: "workspace-guide",
  title: "Local workspace guide",
  description: "Local stdio workspace workflow: open, patch, explain, compare, check readiness, and opt in to local browser review.",
  mimeType: "text/markdown",
};
const HEADLESS_WORKSPACE_RESOURCE: McpResource = {
  ...WORKSPACE_RESOURCE,
  description: "Local stdio workspace workflow: open, patch, explain, compare, and check readiness.",
};
const EXTRACTION_RECORDS_RESOURCE: McpResource = {
  uri: EXTRACTION_RECORDS_GUIDE_URI,
  name: "extraction-records-guide",
  title: "Extraction records guide",
  description: "Compact field guide for taxharness_submit_extraction record arrays and taxharness_ingest_files brokerage CSV headers.",
  mimeType: "text/markdown",
};
export const LOCAL_MCP_RESOURCES = [...MCP_RESOURCES, WORKSPACE_RESOURCE, EXTRACTION_RECORDS_RESOURCE];
const HEADLESS_MCP_RESOURCES: readonly McpResource[] = [HEADLESS_CATALOG_RESOURCE, ...MCP_RESOURCES.slice(1)];
const HEADLESS_LOCAL_MCP_RESOURCES: readonly McpResource[] = [
  ...HEADLESS_MCP_RESOURCES,
  HEADLESS_WORKSPACE_RESOURCE,
  EXTRACTION_RECORDS_RESOURCE,
];

export function listMcpResources(localStdio = false, headless = false): readonly McpResource[] {
  if (localStdio) return headless ? HEADLESS_LOCAL_MCP_RESOURCES : LOCAL_MCP_RESOURCES;
  return headless ? HEADLESS_MCP_RESOURCES : MCP_RESOURCES;
}

const WORKSPACE_NOTE =
  "Available only over local stdio (bun run mcp; equivalent to bun src/mcp/server.ts); keeps a return in a local workspace with a revision log.";
const STDIO_ONLY_TOOLS: ReadonlyArray<{ name: string; note: string }> = [
  {
    name: "taxharness_filing_packet",
    note: "Available only over local stdio (bun run mcp; equivalent to bun src/mcp/server.ts); writes PDFs to a local outputDir.",
  },
  {
    name: "taxharness_ingest_files",
    note: "Available only over local stdio (bun run mcp; equivalent to bun src/mcp/server.ts); reads tax documents from local paths.",
  },
  {
    name: "taxharness_submit_extraction",
    note: "Available only over local stdio (bun run mcp; equivalent to bun src/mcp/server.ts); merges records your agent read from documents into a draft or workspace.",
  },
  ...[
    "taxharness_workspace_open",
    "taxharness_workspace_patch",
    "taxharness_workspace_undo",
    "taxharness_workspace_redo",
    "taxharness_workspace_status",
    "taxharness_workspace_export_snapshot",
    "taxharness_workspace_export_carryforward",
    "taxharness_workspace_confirm",
    "taxharness_roll_forward",
  ].map((name) => ({ name, note: WORKSPACE_NOTE })),
  {
    name: "taxharness_amend_return",
    note: "Local stdio only: prepare a Form 1040-X amendment draft (2022–2026; full multi-form packets for 2025). Nothing filed.",
  },
  ...[
    "taxharness_hub_list",
    "taxharness_hub_manage",
    "taxharness_hub_archive",
    "taxharness_hub_lineage",
    "taxharness_workspace_export_workpaper",
  ].map((name) => ({ name, note: WORKSPACE_NOTE })),
  ...["taxharness_ui_bridge_start", "taxharness_ui_bridge_stop"].map((name) => ({
    name,
    note: "Available only over local stdio (bun run mcp; equivalent to bun src/mcp/server.ts); links a local browser tab to a workspace over 127.0.0.1.",
  })),
];

let cachedSchema: string | null = null;

function schemaText(): string {
  if (cachedSchema === null) cachedSchema = JSON.stringify(taxInputJsonSchema());
  return cachedSchema;
}

function catalogText(headless = false): string {
  const stdioTools = headless ? STDIO_ONLY_TOOLS.filter((tool) => !tool.name.startsWith("taxharness_ui_bridge_")) : STDIO_ONLY_TOOLS;
  return JSON.stringify(
    {
      taxYears: [...TAX_YEARS],
      filingStatuses: [...FILING_STATUSES],
      stateCodes: [...STATE_CODES],
      filingStates: [...ALL_FILING_STATES],
      calculatedStates: [...CALCULATED_STATES],
      noIncomeTaxStates: [...NO_INCOME_TAX_STATES],
      tools: [...MCP_TOOLS.map((tool) => tool.name), ...stdioTools.map((tool) => tool.name)],
      httpTools: MCP_TOOLS.map((tool) => tool.name),
      stdioOnlyTools: stdioTools.map(({ name, note }) => ({ name, stdioOnly: true, note })),
    },
    null,
    2,
  );
}

const INTERVIEW_GUIDE = [
  "# TaxHarness interview guide",
  "",
  '1. Start from `taxharness_template` and remove example records. For exact record shapes call it with `fields: ["w2s", ...]` instead of reading the full schema resource (over 200 KB).',
  "2. Call `taxharness_interview` with `input` and caller-held `answers` (plus optional non-PII `intent`); ask the question it returns as `next`, then repeat with confirmed answers.",
  "3. Never send real SSNs, passwords, PINs, or bank details. Use anonymous local labels for people, employers, and accounts.",
  "4. Keep all tax arithmetic in TaxHarness: call `taxharness_validate` then `taxharness_calculate`. Do not compute taxes in the agent.",
  "5. For filing prep, call `taxharness_transfer_sheet` for reconciled filing lines and `taxharness_txf` for a TXF exchange file; both block on unresolved invariants and never echo caller labels such as employer or payer names.",
  "6. Treat every result as provisional until the taxpayer reviews and files with a filing provider. TaxHarness never files for anyone.",
  "7. Never interpret a missing document as zero income, and discard dependent answers after household or tax-year changes.",
  "",
].join("\n");

const FILING_GUIDE = [
  "# TaxHarness filing bridge guide",
  "",
  "1. Pre-flight: call `taxharness_validate`, `taxharness_calculate`, and `taxharness_filing_plan` with the default `compact: true` for readiness checks. If `readyToFile` is `false`, resolve `blockingReasons` before transferring.",
  "2. Choose a path: call `taxharness_filing_plan` with `compact: false` when comparing providers so every option includes its full `pros` and portal guidance, then present all eligible `options[]` (FreeTaxUSA, Cash App Taxes, OLT, IRS Free File Fillable Forms, Paper Filing, TXF) with costs, pros, and cons.",
  "3. Transfer: follow `sections[]` in wizard order. Keep SSNs, bank numbers, 2FA, CAPTCHAs, and final Submit strictly in human control; never bypass CAPTCHAs, bot checks, or provider Terms of Service.",
  "4. Reconcile: before handing off to the human to sign and submit an e-file return, call `taxharness_reconcile_external` with the provider's Summary totals (default $1 / 100-cent tolerance) and require `readyToSubmit === true`.",
  "5. Paper packet (local stdio MCP only): call `taxharness_filing_packet` with an absolute `outputDir` to write `00-cover-checklist.pdf`, `01-federal-1040-packet.pdf`, and one `02-state-<CODE>-packet.pdf` (or `02-state-<CODE>-worksheet-DO-NOT-MAIL.pdf`, which is not mail-ready) per income-tax state (2 + N PDFs). Optionally pass `filer` (name, SSN, address, direct deposit) to pre-fill identity fields locally; it is never stored or echoed.",
  "6. Free/direct options: `taxharness_filing_plan` takes an optional `irsFreeFileAgiLimitCents` (default 5,100,000 = $51,000) for IRS Free File guided-software eligibility. IRS Direct File is not an option TaxHarness can check or assume; confirm current availability and your state's participation on irs.gov. For state returns, use your state revenue department's official portal or direct e-file program where offered.",
  "7. `taxharness_reconcile_external` sign convention: `refundOrOwedCents` is positive for a refund and negative for an amount owed, for both federal and each state; `taxharness_calculate` returns this field for federal and every state result. Use the bottom-line federal amount (Form 1040 line 35a or 37), which includes any line 38 estimated tax penalty.",
  "",
].join("\n");

const WORKSPACE_GUIDE_BASE = [
  "# TaxHarness local workspace guide",
  "",
  "Workspaces are local stdio only. Start with `bun run mcp` from the TaxHarness checkout (equivalent to `bun src/mcp/server.ts`). Workspaces live under `taxharness/workspaces/<id>` in the OS per-user app-data directory by default; set `TAXHARNESS_WORKSPACE_DIR` to change the root, or pass an absolute directory path as `workspace`.",
  "",
  "`taxharness_workspace_patch` examples (blank drafts already open in `wholeDollar`, so the `roundingMode` op applies only to drafts opened or rolled forward in `cents`; `field` is a top-level `TaxReturnInput` key, never a dotted path; replace whole nested objects, shallow-merge with `merge`, or use `add`/`update`/`remove` with `collection` — `add`/`update`/`remove` apply to every collection, including `ssa1099s`, `scheduleCBusinesses`, `passiveActivities`, and `form1099SAs`; `set` with an array is also allowed, for record collections and scalar ones such as `reviewedWarnings`, only while the collection is empty or absent):",
  "```json",
  '{"workspace":"my-return","expectedRevision":1,"operations":[',
  '  {"op":"set","field":"roundingMode","value":"wholeDollar"},',
  '  {"op":"set","field":"scheduleA","value":{"charitableCashCents":50000}}',
  "]}",
  "```",
  "```json",
  '{"workspace":"my-return","expectedRevision":2,"operations":[',
  '  {"op":"add","collection":"form1099Ints","record":{"id":"int-1","payer":"Bank","box1InterestCents":1200}},',
  '  {"op":"update","collection":"w2s","id":"w2-1","changes":{"box1WagesCents":8500000}}',
  "]}",
  "```",
  "```json",
  '{"workspace":"my-return","expectedRevision":3,"operations":[',
  '  {"op":"merge","field":"scheduleA","value":{"charitableCashCents":75000}}',
  "]}",
  "```",
  "",
  '1. Create a blank draft with `taxharness_workspace_open` and `{"workspace":"my-return","taxYear":2025,"filingStatus":"single","state":"NC"}`. Use the taxpayer’s confirmed year, filing status and state. Pass only `{"workspace":"my-return"}` to reopen it, or seed a new workspace with `input` or `inputPath`. To roll an existing workspace forward, call `taxharness_roll_forward` with `workspace` (or `targetWorkspace`) set to the new target workspace being created and `rollForwardFrom` (or `sourceWorkspace`) set to the existing source workspace; never pass both names for either role.',
  "2. Keep the returned `revision`. Use `taxharness_workspace_patch` with `expectedRevision` and typed `operations`. Amounts are integer cents. If the revision moved, read `taxharness_workspace_status` and inspect the changes before retrying.",
  '3. A blank draft opens in `wholeDollar` by default (ready for filing without a `roundingMode` patch, though it starts with an unconfirmed dependent roster). Only a draft explicitly opened with `roundingMode: "cents"` or rolled forward in `cents` produces a `CENTS_ESTIMATE` blocker and needs `roundingMode` switched to `wholeDollar`. Supply the confirmed `federalDependentCredits` roster; use `{dependents:[]}` only when confirmed. Recheck `blockingReasons`.',
  "4. For a filed packet, use `taxharness_second_opinion` with workspace and either `packet` (required `taxYear` matching the workspace year plus typed JSON lines) or `packetPdfPath` (absolute path to a local TaxHarness 2025 or 2026 AcroForm PDF, max 25 MB). For flattened, scanned, or non-TaxHarness PDFs, triage pages with `taxharness_ingest_files` pdfPages (form_1040, schedule_d, form_8949, form_1116, form_8582, form_8801, state_return), then transcribe printed amounts into packet with line evidence `{page,printedLabel,legibility}`, one verified year at a time; do not merge prior packets or invent omitted amounts. `amendReadiness` lists differing, hard-to-read and unsourced lines before a 1040-X. To seed next year from a confirmed prior-year packet, pass it to `taxharness_workspace_open` as `rollForwardFromPacket`; show the user its unreviewed carryover ledger, then after they confirm it and this year’s records are in, call `taxharness_workspace_confirm` with `confirmCarryoverLedger: {sourceYear, entryCount}` (adding records clears the review). Confirm all filed source inputs before replay. Unresolved differences are not evidence of preparer error.",
  "5. Explain a line with `taxharness_explain_line {workspace,line}`; add `state` and omit `line` to list state lines. Compare with `taxharness_diff_returns {before:{workspace,revision},after:{workspace}}`. Use `taxharness_check_gaps {workspace}` for questions to ask; an unreported category does not mean a document is missing.",
  "6. `taxharness_workspace_undo` and `taxharness_workspace_redo` move the head. Workspace `intent` is ignored, not stored or echoed; don’t send sensitive notes in it.",
  "7. Call `taxharness_validate`, `taxharness_calculate` and `taxharness_filing_plan` with `{workspace}`. Review results and blockers with the taxpayer; TaxHarness never files.",
];

const WORKSPACE_GUIDE_UI_BRIDGE_STEP =
  "8. If asked for live review, run the local UI on the same machine; call `taxharness_ui_bridge_start` with `{workspace,uiOrigin}` (default `http://127.0.0.1:8787`). Give `uiUrl` privately to that user because it contains a temporary credential. `docs/MCP.md` (Local UI Bridge Protocol) documents the routes. Call `taxharness_ui_bridge_stop` when done.";

const WORKSPACE_GUIDE = [...WORKSPACE_GUIDE_BASE, WORKSPACE_GUIDE_UI_BRIDGE_STEP, ""].join("\n");
const HEADLESS_WORKSPACE_GUIDE = [...WORKSPACE_GUIDE_BASE, ""].join("\n");

const EXTRACTION_RECORDS_GUIDE = [
  "# Extraction records & CSV headers",
  "",
  "`Cents` fields are **integer cents** (`$1`=`100`); `Micros` are micro-dollars (`$1`=`1000000`).",
  "`capitalLots[].accountId` is masked in drafts. Never put SSNs, full account numbers, or passwords in `id`, `payer`, `employer`, or `description`.",
  "",
  "## `taxharness_submit_extraction` wrapper",
  "`documents: [{pageNumber,pageKind,legibility,...recordArrays}]` or `batch`. `workspace` omits `draft` (`includeInput`, 32KB max).",
  "MFJ: set `owner`.",
  "",
  "## Record arrays",
  "",
  "### `w2s`",
  "Req: `id`, `owner` (`primary`|`spouse`), `employer`, `box1WagesCents`, `box2FedWithheldCents`. Opt: `box3SsWagesCents`, `socialSecurityTaxWithheldCents`, `box5MedicareWagesCents`, `box6MedicareWithheldCents`, `state`, `box16StateWagesCents`, `box17StateWithheldCents`, `additionalStates` (`[{state,incomeCents,withheldCents}]`), `box12` (`[{code,amountCents}]`), `box14Items`.",
  "```json",
  '{"w2s":[{"id":"w2-1","owner":"primary","employer":"Acme","box1WagesCents":8500000,"box2FedWithheldCents":1200000,"state":"NC","box16StateWagesCents":8500000,"box17StateWithheldCents":350000}]}',
  "```",
  "",
  "### `form1099Ints`",
  "Req: `id`, `payer`, `box1InterestCents` (**exclude** Box 3 Treasury). Opt: `owner`, `box2EarlyWithdrawalPenaltyCents`, `box3UsTreasuryInterestCents`, `box4FedWithheldCents`, `box6ForeignTaxPaidCents`, `box8TaxExemptInterestCents`, `state`, `box17StateWithholdingCents`.",
  "```json",
  '{"form1099Ints":[{"id":"int-1","payer":"Bank","box1InterestCents":42500,"box3UsTreasuryInterestCents":10000}]}',
  "```",
  "",
  "### `form1099Divs`",
  "Req: `id`, `payer`, `box1aOrdinaryDividendsCents`. Opt: `owner`, `box1bQualifiedDividendsCents`, `box2aCapitalGainDistCents`, `box3NondividendDistributionsCents`, `box4FedWithheldCents`, `section199aDividendsCents`, `box7ForeignTaxPaidCents`, `exemptInterestDividendsCents`, `usTreasuryDividendCents`, `state`, `box16StateWithholdingCents`.",
  "```json",
  '{"form1099Divs":[{"id":"div-1","payer":"Fund","box1aOrdinaryDividendsCents":200000,"box1bQualifiedDividendsCents":180000}]}',
  "```",
  "",
  "### `form1099Rs`",
  'Req: `id`, `payer`, `box1GrossDistributionCents`. Opt: `owner`, `box2aTaxableAmountCents`, `box2bTaxableAmountNotDetermined`, `box2bTotalDistribution`, `box4FedWithheldCents`, `box7DistributionCode` (default `"7"`), `iraSepSimple`, `isRothConversion`, `state`, `stateWithheldCents`.',
  "```json",
  '{"form1099Rs":[{"id":"r-1","payer":"Trust","owner":"primary","box1GrossDistributionCents":1500000,"box2aTaxableAmountCents":1500000,"box4FedWithheldCents":150000,"box7DistributionCode":"7"}]}',
  "```",
  "",
  "### `form1099Necs`",
  "Req: `id`, `payer`, `box1NonemployeeCompensationCents`. Opt: `owner`, `box4FedWithheldCents`, `state`, `stateWithheldCents`, `scheduleCBusinessId`.",
  "```json",
  '{"form1099Necs":[{"id":"nec-1","payer":"Client","owner":"primary","box1NonemployeeCompensationCents":500000}]}',
  "```",
  "",
  "### `form1099Miscs`",
  "Req: `id`, `payer`. Opt: `owner`, `box1RentsCents`, `box2RoyaltiesCents`, `box3OtherIncomeCents`, `box4FedWithheldCents`, `box5FishingBoatProceedsCents` (Sch C/SE), `box6MedicalHealthCarePaymentsCents` (`box6SubjectToSeTax`: `true`=Sch C/SE, `false`=Sch 1 8z; omit warns), `box8SubstitutePaymentsCents`, `subjectToSeTax`, `state`, `stateWithheldCents`. Do not duplicate SE receipts in `scheduleCBusinesses`. Boxes 9-12/14/15 warn if non-zero.",
  "```json",
  '{"form1099Miscs":[{"id":"misc-1","payer":"Plan","owner":"primary","box6MedicalHealthCarePaymentsCents":400000,"box6SubjectToSeTax":true}]}',
  "```",
  "",
  "### `ssa1099s`",
  "Req: `box5NetBenefitsCents` (no `id`/`payer`). Opt: `box6FederalTaxWithheldCents`, `recipient` (`primary`|`spouse`).",
  "```json",
  '{"ssa1099s":[{"box5NetBenefitsCents":2400000,"box6FederalTaxWithheldCents":240000,"recipient":"primary"}]}',
  "```",
  "",
  "### `form1098s`",
  "Req: `id`, `lender`, `box1MortgageInterestCents`, `box6PointsPaidCents`, `box10PropertyTaxesCents` (`0` if blank). Opt: `box2OutstandingPrincipalCents`, `box5MortgageInsurancePremiumsCents`. Auto-populates `scheduleA` when empty.",
  "```json",
  '{"form1098s":[{"id":"m-1","lender":"Bank","box1MortgageInterestCents":1200000,"box6PointsPaidCents":0,"box10PropertyTaxesCents":450000}]}',
  "```",
  "",
  "### `form3921s`",
  "ISO exercises -> `isoExercises` + `isoBargainElementCents` (Form 6251 AMT; exclude same-year disqualifying sales). Req: `corporation`, `exercisePricePerShareMicros` (Box 3), `fmvPerShareAtExerciseMicros` (Box 4), `sharesTransferred` (Box 5, **share count**). Opt: `id`, `dateGranted`, `dateExercised`.",
  "```json",
  '{"form3921s":[{"id":"iso-1","corporation":"Acme","dateGranted":"2022-01-15","dateExercised":"2025-03-15","exercisePricePerShareMicros":10000000,"fmvPerShareAtExerciseMicros":50000000,"sharesTransferred":100}]}',
  "```",
  "",
  "### `capitalLots`",
  'Req: `id`, `source` (`1099-b`|`crypto`), `broker`, `description`, `term` (`short`|`long`), `proceedsCents`, `costBasisCents`. Opt: `accountId`, `symbol`, `cusip`, `quantity`, `form8949Box` (`"A"`-`"L"`, `taxharness_submit_extraction`-only shorthand normalized to `source`/`term`/`covered`/`reportedOn1099B` and omitted from `TaxReturnInput`), `covered`, `reportedOn1099B` (`true`=B/E, `false`=C/F), `dateAcquired`, `dateSold`, `washSaleDisallowedCents`, `adjustmentCode`, `adjustmentCents` (negative increases basis), `box4FedWithheldCents`, `state`, `box16StateWithholdingCents` (payer total on one lot), `owner`.',
  "```json",
  '{"capitalLots":[{"id":"lot-1","source":"1099-b","broker":"Broker","accountId":"1234","description":"ETF","term":"long","covered":true,"dateAcquired":"2023-01-10","dateSold":"2025-06-15","proceedsCents":500000,"costBasisCents":400000}]}',
  "```",
  "",
  "## Broker CSV headers (`taxharness_ingest_files`)",
  "Case/punctuation-insensitive. Req: description, proceeds, cost basis.",
  "- **Description:** `Description`, `Security Description`, `Symbol`, `Ticker`",
  "- **Account:** `Account Number`, `Account`, `Account ID` (`accountId`)",
  "- **Dates:** `Date Acquired`, `Date Sold` | **Amounts:** `Proceeds`, `Cost Basis`, `Wash Sale`, `Quantity`/`Shares`",
  "- **Class:** `Term`, `Covered`/`Basis Reported to IRS`, `Noncovered`, `Box`, `Codes` (missing coverage -> `covered: true`, crypto `false`).",
  "",
].join("\n");

const COMPACT_GUIDE_PREFIX = [
  "## Compact tool mode",
  "",
  'This session exposes only `taxharness_tool_search`, `taxharness_tool_call`, and `taxharness_code_execute` in `tools/list`. `taxharness_tool_search` with `names: [...]` returns compact `argKeys` summaries; pass `detail: "full"` (or `includeSchema: true`) when full nested JSON Schema is needed (e.g. `taxharness_workspace_patch`). Run any tool named below through `taxharness_tool_call`, or chain read-only local tools in `taxharness_code_execute` (mutating and file-writing tools must use `taxharness_tool_call`).',
  "",
].join("\n");

function withCompactGuidePrefix(text: string, compact: boolean): string {
  return compact ? `${COMPACT_GUIDE_PREFIX}\n${text}` : text;
}

export function readMcpResource(
  uri: unknown,
  localStdio = false,
  headless = false,
  compact = false,
): { ok: true; content: McpResourceContent } | { ok: false } {
  if (typeof uri !== "string") return { ok: false };
  if (localStdio && uri === WORKSPACE_GUIDE_URI)
    return {
      ok: true,
      content: {
        uri,
        mimeType: WORKSPACE_RESOURCE.mimeType,
        text: withCompactGuidePrefix(headless ? HEADLESS_WORKSPACE_GUIDE : WORKSPACE_GUIDE, compact),
      },
    };
  if (localStdio && uri === EXTRACTION_RECORDS_GUIDE_URI)
    return { ok: true, content: { uri, mimeType: EXTRACTION_RECORDS_RESOURCE.mimeType, text: EXTRACTION_RECORDS_GUIDE } };
  const resource = MCP_RESOURCES.find((entry) => entry.uri === uri);
  if (!resource) return { ok: false };
  const text =
    uri === "taxharness://catalog"
      ? catalogText(headless)
      : uri === "taxharness://schema/tax-return-input"
        ? schemaText()
        : uri === "taxharness://guides/filing"
          ? withCompactGuidePrefix(FILING_GUIDE, compact)
          : withCompactGuidePrefix(INTERVIEW_GUIDE, compact);
  return { ok: true, content: { uri: resource.uri, mimeType: resource.mimeType, text } };
}
