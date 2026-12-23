import {
  type CapabilityBinding,
  type CapabilityStatus,
  HEADLESS_CAPABILITY_MANIFEST,
  HEADLESS_CAPABILITY_MANIFEST_VERSION,
  HEADLESS_SCENARIOS,
  HEADLESS_UI_CAPABILITIES,
  HEADLESS_WORKFLOW_AREAS,
  type HeadlessScenario,
  type HeadlessWorkflowArea,
} from "./capability-manifest-data.js";

export {
  type CapabilityBinding,
  HEADLESS_CAPABILITY_MANIFEST,
  HEADLESS_CAPABILITY_MANIFEST_VERSION,
  HEADLESS_SCENARIOS,
  HEADLESS_UI_CAPABILITIES,
  HEADLESS_WORKFLOW_AREAS,
  type HeadlessScenario,
};

export const REQUIRED_HEADLESS_TOOLS: readonly string[] = [
  "taxharness_amend_return",
  "taxharness_calculate",
  "taxharness_check_gaps",
  "taxharness_cross_check",
  "taxharness_diff_returns",
  "taxharness_explain_line",
  "taxharness_filing_packet",
  "taxharness_filing_plan",
  "taxharness_fill_wallet_basis",
  "taxharness_hub_archive",
  "taxharness_hub_lineage",
  "taxharness_hub_list",
  "taxharness_hub_manage",
  "taxharness_ingest_files",
  "taxharness_inspect_wash_sales",
  "taxharness_interview",
  "taxharness_receipts",
  "taxharness_reconcile_equity_comp",
  "taxharness_reconcile_external",
  "taxharness_roll_forward",
  "taxharness_second_opinion",
  "taxharness_submit_extraction",
  "taxharness_template",
  "taxharness_transfer_sheet",
  "taxharness_txf",
  "taxharness_validate",
  "taxharness_workpaper_verify",
  "taxharness_workspace_confirm",
  "taxharness_workspace_export_carryforward",
  "taxharness_workspace_export_snapshot",
  "taxharness_workspace_export_workpaper",
  "taxharness_workspace_open",
  "taxharness_workspace_patch",
  "taxharness_workspace_redo",
  "taxharness_workspace_status",
  "taxharness_workspace_undo",
];

export const REQUIRED_SEMANTIC_CHECKS: readonly string[] = [
  "ui-merge-nonempty",
  "ui-merge-dedupe",
  "ui-interview-checklist",
  "editor-interview-checklist",
  "full-federal-calculation",
  "full-state-calculation",
  "workspace-amendment",
];

export const REQUIRED_RECOVERY_CHECKS: readonly string[] = [
  "sigkill-restart",
  "staged-batch-restart",
  "zero-byte-lock-recovery",
  "stale-lock-break-recovery",
  "non-root-cwd-pdf-export",
];

export function sortedHeadlessIds(ids: Iterable<string>): string[] {
  return [...new Set(ids)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export interface HeadlessReceipt {
  readonly scenario: string;
  readonly tools: readonly string[];
  readonly capabilities: readonly string[];
  readonly advertisedBridgeTools: readonly string[];
  readonly semanticChecks: readonly string[];
  readonly semanticDiscrepancies: readonly string[];
  readonly recoveryChecks: readonly string[];
  readonly recoveryFailures: readonly string[];
}

interface HeadlessScenarioEvidence {
  readonly advertisedBridgeTools?: Iterable<string>;
  readonly semanticChecks?: Iterable<string>;
  readonly semanticDiscrepancies?: Iterable<string>;
  readonly recoveryChecks?: Iterable<string>;
  readonly recoveryFailures?: Iterable<string>;
}

interface ManifestValidationSummary {
  readonly ok: boolean;
  readonly version: string;
  readonly capabilityCount: number;
  readonly areaCount: number;
  readonly mappedTools: readonly string[];
  readonly statusCounts: Readonly<Record<CapabilityStatus, number>>;
  readonly errors: readonly string[];
}

export function validateCapabilityManifest(
  manifest: readonly CapabilityBinding[] = HEADLESS_CAPABILITY_MANIFEST,
): ManifestValidationSummary {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const areas = new Set<HeadlessWorkflowArea>();
  const mappedToolSet = new Set<string>();
  const statusCounts: Record<CapabilityStatus, number> = { covered: 0, partial: 0, missing: 0 };

  for (const item of manifest) {
    if (seenIds.has(item.id)) errors.push(`duplicate-id:${item.id}`);
    seenIds.add(item.id);
    areas.add(item.area);
    statusCounts[item.status] += 1;
    if (item.status === "missing" && item.tools.length > 0) errors.push(`missing-has-tools:${item.id}`);
    if (item.status !== "missing" && item.tools.length === 0) errors.push(`empty-tools:${item.id}`);
    for (const tool of item.tools) {
      if (tool.startsWith("taxharness_ui_bridge_")) errors.push(`ui-bridge-tool:${item.id}:${tool}`);
      mappedToolSet.add(tool);
    }
  }

  for (const area of HEADLESS_WORKFLOW_AREAS) {
    if (!areas.has(area)) errors.push(`missing-area:${area}`);
  }
  for (const tool of REQUIRED_HEADLESS_TOOLS) {
    if (!mappedToolSet.has(tool)) errors.push(`unmapped-tool:${tool}`);
  }
  if (manifest.length !== 55) errors.push(`expected-55-capabilities:${manifest.length}`);
  if (areas.size !== 12) errors.push(`expected-12-areas:${areas.size}`);

  return {
    ok: errors.length === 0,
    version: HEADLESS_CAPABILITY_MANIFEST_VERSION,
    capabilityCount: manifest.length,
    areaCount: areas.size,
    mappedTools: sortedHeadlessIds(mappedToolSet),
    statusCounts,
    errors,
  };
}

export function bindingFailure(mapping: CapabilityBinding, receipt: HeadlessReceipt): string | null {
  if (mapping.status === "missing") return "capability-missing";
  if (mapping.status === "partial") return "capability-partial";
  if (receipt.scenario !== mapping.scenario) return "wrong-scenario";
  if (mapping.tools.length === 0) return "empty-mapping";
  if (receipt.advertisedBridgeTools.length > 0) return "ui-bridge-advertised";
  if ([...mapping.tools, ...receipt.tools].some((tool) => tool.startsWith("taxharness_ui_bridge_"))) return "ui-bridge";
  if (receipt.semanticDiscrepancies.length > 0) return "semantic-discrepancy";
  if (receipt.recoveryFailures.length > 0) return "recovery-failure";
  if (!receipt.capabilities.includes(mapping.id)) return "capability-not-asserted";
  const missing = mapping.tools.find((tool) => !receipt.tools.includes(tool));
  return missing ? `unobserved:${missing}` : null;
}

export function coveredCapabilitiesForScenario(scenario: HeadlessScenario): string[] {
  return HEADLESS_CAPABILITY_MANIFEST.filter((mapping) => mapping.scenario === scenario && mapping.status === "covered").map(
    (mapping) => mapping.id,
  );
}

export function assertHeadlessScenario(
  scenario: HeadlessScenario,
  calledToolNames: Iterable<string>,
  checkedCapabilities: Iterable<string>,
  evidence: HeadlessScenarioEvidence = {},
): HeadlessReceipt {
  const receipt: HeadlessReceipt = {
    scenario,
    tools: sortedHeadlessIds(calledToolNames),
    capabilities: sortedHeadlessIds(checkedCapabilities),
    advertisedBridgeTools: sortedHeadlessIds(evidence.advertisedBridgeTools ?? []),
    semanticChecks: sortedHeadlessIds(evidence.semanticChecks ?? []),
    semanticDiscrepancies: sortedHeadlessIds(evidence.semanticDiscrepancies ?? []),
    recoveryChecks: sortedHeadlessIds(evidence.recoveryChecks ?? []),
    recoveryFailures: sortedHeadlessIds(evidence.recoveryFailures ?? []),
  };
  const mappings = HEADLESS_CAPABILITY_MANIFEST.filter((mapping) => mapping.scenario === scenario && mapping.status === "covered");
  if (mappings.length === 0) throw new Error(`No covered capabilities for ${scenario}`);
  for (const mapping of mappings) {
    const failure = bindingFailure(mapping, receipt);
    if (failure) throw new Error(`${mapping.id}: ${failure}`);
  }
  return receipt;
}
