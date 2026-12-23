export type HeadlessScenario = "household-filing" | "extraction-crossfoot" | "second-opinion" | "annual-transitions" | "workspace-recovery";

export const HEADLESS_SCENARIOS: readonly HeadlessScenario[] = [
  "household-filing",
  "extraction-crossfoot",
  "second-opinion",
  "annual-transitions",
  "workspace-recovery",
];

export const HEADLESS_WORKFLOW_AREAS = [
  "setup-profile",
  "document-intake",
  "interview-and-gaps",
  "income-and-records",
  "deductions-and-credits",
  "investor-and-equity",
  "calculation-and-provenance",
  "readiness-and-diagnostics",
  "verification-and-reconciliation",
  "exports-and-filing",
  "annual-transitions",
  "workspace-lifecycle",
] as const;

export type HeadlessWorkflowArea = (typeof HEADLESS_WORKFLOW_AREAS)[number];
export type CapabilityStatus = "covered" | "partial" | "missing";

export interface CapabilityBinding {
  readonly id: string;
  readonly area: HeadlessWorkflowArea;
  readonly description: string;
  readonly status: CapabilityStatus;
  readonly scenario: HeadlessScenario;
  readonly tools: readonly string[];
}

export const HEADLESS_CAPABILITY_MANIFEST_VERSION = "2.1.0";

type CapabilityRow = readonly [
  id: string,
  area: HeadlessWorkflowArea,
  status: CapabilityStatus,
  scenario: HeadlessScenario,
  tools: readonly string[],
  description: string,
];

const open = "taxharness_workspace_open";
const patch = "taxharness_workspace_patch";
const status = "taxharness_workspace_status";
const calc = "taxharness_calculate";
const validate = "taxharness_validate";
const ingest = "taxharness_ingest_files";
const submit = "taxharness_submit_extraction";
const confirm = "taxharness_workspace_confirm";
const gaps = "taxharness_check_gaps";
const c: CapabilityStatus = "covered";
const p: CapabilityStatus = "partial";
const m: CapabilityStatus = "missing";
const hh: HeadlessScenario = "household-filing";
const ex: HeadlessScenario = "extraction-crossfoot";
const so: HeadlessScenario = "second-opinion";
const at: HeadlessScenario = "annual-transitions";
const wr: HeadlessScenario = "workspace-recovery";

const CAPABILITY_ROWS: readonly CapabilityRow[] = [
  ["setup-profile", "setup-profile", c, hh, [open, "taxharness_template"], "Tax year, filing status, state, and starter template"],
  ["part-year-residency", "setup-profile", c, hh, [open, patch], "Part-year and nonresident state allocations"],
  ["rounding-mode", "setup-profile", c, hh, [open, patch], "Return rounding mode (cents vs wholeDollar)"],
  ["calculator-import-handoff", "setup-profile", m, hh, [], "Import return draft from browser tax calculator handoff"],
  ["document-ingest", "document-intake", c, hh, [ingest, patch], "Import structured tax documents (CSV, XLS/XLSX, TXF, ZIP, JSON)"],
  ["pdf-page-triage", "document-intake", c, ex, [ingest], "Triage and read paginated PDF documents"],
  ["extraction-submit", "document-intake", c, ex, [submit], "Submit document extraction into draft or workspace"],
  ["cross-foot-reconciliation", "document-intake", c, ex, [submit], "Reconcile source summary totals against extracted detail rows"],
  ["staged-extraction-batch", "document-intake", c, wr, [submit], "Stage, append, finalize, and read extraction batches across restarts"],
  ["interview-answers", "interview-and-gaps", c, hh, ["taxharness_interview", patch], "Answer the filing interview and persist answers"],
  ["document-gap-check", "interview-and-gaps", c, hh, [gaps], "Detect missing expected tax documents from prior clues and inventory"],
  ["unread-pages-confirmation", "interview-and-gaps", p, ex, [confirm], "Confirm resolved unread pages and uncertain W-2 owners"],
  ["prior-year-clues-import", "interview-and-gaps", c, at, [ingest, gaps], "Extract prior-year Form 1040 clues to seed expected documents"],
  ["review-edits", "income-and-records", c, hh, [patch], "Add, update, and remove extracted records"],
  ["w2-and-info-returns", "income-and-records", c, hh, [patch], "Edit W-2 and 1099 information return records"],
  ["capital-lots-and-8949", "income-and-records", c, hh, [patch, calc], "Edit capital lots, wash sales, and Form 8949 boxes"],
  [
    "business-and-rental-schedules",
    "income-and-records",
    c,
    hh,
    [patch],
    "Edit Schedule C businesses, Schedule E rentals, and K-1 entries",
  ],
  ["broker-import-diff-preview", "income-and-records", c, hh, [ingest], "Non-mutating broker import diff preview before merge"],
  ["pdf-source-bounding-highlight", "income-and-records", m, ex, [], "Visual PDF source page and bounding-box provenance viewer"],
  ["deductions", "deductions-and-credits", c, hh, [patch], "Set standard or itemized deductions and MFS elections"],
  [
    "contextual-tax-breaks-235",
    "deductions-and-credits",
    c,
    hh,
    [patch],
    "Sales tax, gambling losses, HSA, QSBS, surviving spouse, blindness",
  ],
  ["business-investor-breaks-246", "deductions-and-credits", c, hh, [patch], "Mileage, meals, startup, NOL, MIP, Sec 1256/1244, Form 982"],
  ["dependents-and-education-credits", "deductions-and-credits", c, hh, [patch, calc], "Dependent, education, care credits, and EITC"],
  ["obbb-and-energy-credits", "deductions-and-credits", c, hh, [patch, calc], "OBBB deductions, energy credits, and Schedule R"],
  [
    "advanced-forms-and-elections",
    "deductions-and-credits",
    c,
    hh,
    [patch, calc],
    "Forms 1116, 2210, 4137, 8582, 8615, 8919, 8958, 8962, PAB",
  ],
  [
    "equity-comp-iso-rsu",
    "investor-and-equity",
    c,
    hh,
    [patch, calc, "taxharness_reconcile_equity_comp", "taxharness_fill_wallet_basis", "taxharness_inspect_wash_sales"],
    "ISO AMT bargain element, RSU basis adjustments, and ESPP",
  ],
  ["qbi-trades-editor", "investor-and-equity", c, hh, [patch, calc], "Form 8995 and 8995-A QBI trade aggregation, SSTB, wages, UBIA"],
  [
    "capital-lots-insights",
    "investor-and-equity",
    c,
    hh,
    ["taxharness_reconcile_equity_comp", "taxharness_fill_wallet_basis", "taxharness_inspect_wash_sales"],
    "Interactive capital-lot tax-loss and holding-period insights panel",
  ],
  ["calculation", "calculation-and-provenance", c, hh, [calc], "Calculate federal and state returns"],
  [
    "calculation-receipts",
    "calculation-and-provenance",
    c,
    hh,
    ["taxharness_receipts"],
    "Inspect line-by-line calculation receipts and schedules",
  ],
  [
    "line-provenance-explain",
    "calculation-and-provenance",
    c,
    hh,
    ["taxharness_explain_line"],
    "Explain individual form lines with upstream, downstream, and transitive provenance",
  ],
  [
    "return-diff-comparison",
    "calculation-and-provenance",
    c,
    hh,
    ["taxharness_diff_returns"],
    "Diff two return inputs or workspace revisions",
  ],
  ["tax-waterfall-visualization", "calculation-and-provenance", m, hh, [], "Visual tax bracket and waterfall breakdown chart"],
  ["readiness", "readiness-and-diagnostics", c, hh, [validate, status], "Assess filing readiness, blocking reasons, and invariants"],
  ["filing-plan", "readiness-and-diagnostics", c, hh, ["taxharness_filing_plan"], "Inspect the filing plan, attachments, and manual steps"],
  [
    "guided-review-queue",
    "readiness-and-diagnostics",
    p,
    hh,
    [validate, confirm],
    "Guided review queue for blocking items and confirmations",
  ],
  [
    "second-opinion",
    "verification-and-reconciliation",
    c,
    so,
    ["taxharness_second_opinion"],
    "Compare workspace against a filed return or PDF",
  ],
  [
    "cross-check",
    "verification-and-reconciliation",
    c,
    so,
    ["taxharness_cross_check"],
    "Cross-check calculated lines against filed return amounts",
  ],
  [
    "external-reconciliation",
    "verification-and-reconciliation",
    c,
    so,
    ["taxharness_reconcile_external"],
    "Reconcile external tax software outputs",
  ],
  ["pdf-packet", "exports-and-filing", c, hh, ["taxharness_filing_packet"], "Export mail-ready federal, state, and voucher PDF packets"],
  ["txf-export", "exports-and-filing", c, hh, ["taxharness_txf"], "Export TXF tax exchange file"],
  [
    "transfer-sheet-export",
    "exports-and-filing",
    c,
    hh,
    ["taxharness_transfer_sheet"],
    "Export structured transfer sheet for manual e-file",
  ],
  ["interactive-form-preview", "exports-and-filing", m, hh, [], "Interactive browser preview of populated IRS and state forms"],
  ["filing-tracker-checklist", "exports-and-filing", c, hh, [confirm, status], "Post-export filing and mailing status tracker"],
  ["roll-forward", "annual-transitions", c, at, ["taxharness_roll_forward"], "Roll forward a prior-year workspace and carryover ledger"],
  [
    "1040x-amendment",
    "annual-transitions",
    c,
    at,
    ["taxharness_amend_return"],
    "Preview and export a Form 1040-X amended return and packet",
  ],
  [
    "carryforward-json-export",
    "annual-transitions",
    c,
    at,
    ["taxharness_workspace_export_carryforward"],
    "Export carryforward JSON artifact",
  ],
  ["workspace-persistence", "workspace-lifecycle", c, wr, [open, status], "Reopen persisted workspace revisions after process restart"],
  ["workspace-locking", "workspace-lifecycle", c, wr, [patch], "Protect concurrent updates and recover stale lock files"],
  ["workspace-deduplication", "workspace-lifecycle", c, wr, [patch], "Avoid duplicate application of identical workspace records"],
  ["workspace-recovery", "workspace-lifecycle", c, wr, [open, status], "Recover valid workspace state after abrupt process termination"],
  [
    "workspace-undo-redo-snapshot",
    "workspace-lifecycle",
    p,
    wr,
    ["taxharness_workspace_undo", "taxharness_workspace_redo", "taxharness_workspace_export_snapshot"],
    "Undo and redo workspace revisions and export snapshot files",
  ],
  [
    "returns-hub",
    "workspace-lifecycle",
    c,
    wr,
    ["taxharness_hub_list", "taxharness_hub_manage", "taxharness_hub_archive"],
    "Manage households, returns, statuses, and archives",
  ],
  ["household-lineage", "annual-transitions", c, at, ["taxharness_hub_lineage"], "Household timeline, stale roll-forward check, cent diff"],
  [
    "audit-workpapers",
    "exports-and-filing",
    c,
    hh,
    ["taxharness_workspace_export_workpaper", "taxharness_workpaper_verify"],
    "Deterministic audit workpaper ZIP and offline verify",
  ],
];

export const HEADLESS_CAPABILITY_MANIFEST: readonly CapabilityBinding[] = CAPABILITY_ROWS.map(
  ([id, area, capabilityStatus, scenario, tools, description]) => ({ id, area, description, status: capabilityStatus, scenario, tools }),
);

export const HEADLESS_UI_CAPABILITIES: Readonly<Record<string, string>> = Object.fromEntries(
  HEADLESS_CAPABILITY_MANIFEST.map((binding) => [binding.id, binding.description]),
);
