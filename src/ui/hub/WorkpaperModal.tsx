import { type DragEvent, useId, useState } from "react";
import { z } from "zod";
import { JSON_BODY_MAX_BYTES } from "../../security/json-guard.js";
import { Badge, Button, Dialog } from "../components/primitives.js";
import { flushPendingCommits } from "../draft/use-debounced-commit.js";
import { triggerBlobDownload } from "../shared/api.js";
import { formatCents } from "../shared/format-cents.js";
import { apiFetch, readErrorCode } from "../shared/local-client.js";
import type { HubSyncStatus } from "./hub-sync.js";
import "./hub-drawer.css";

const ReportSchema = z.object({
  ok: z.boolean(),
  error: z.string().optional(),
  mode: z.enum(["full", "redacted"]).optional(),
  taxYear: z.number().optional(),
  artifacts: z.array(
    z.object({
      path: z.string(),
      status: z.enum(["ok", "hash_mismatch", "missing", "unexpected"]),
      expectedSha256: z.string().optional(),
      actualSha256: z.string().optional(),
    }),
  ),
  recomputation: z.object({
    status: z.enum(["match", "drift", "skipped"]),
    driftCents: z.number(),
    mismatches: z.array(z.object({ path: z.string(), recorded: z.number().optional(), recomputed: z.number().optional() })),
  }),
});
type Report = z.infer<typeof ReportSchema>;

const FAILURES: Readonly<Record<string, string>> = {
  not_a_workpaper_zip: "This file is not a TaxHarness workpaper ZIP.",
  non_canonical_archive: "The ZIP was changed or rebuilt after TaxHarness wrote it.",
  unsafe_entry_path: "The ZIP contains a file name that could escape its folder.",
  duplicate_entry_path: "The ZIP lists the same file twice.",
  invalid_manifest: "The manifest is missing or malformed.",
  artifact_hash_mismatch: "One or more files do not match their SHA-256 in the manifest.",
  invalid_snapshot: "The return snapshot is missing or does not match the manifest.",
  non_canonical_snapshot: "The return snapshot was edited after export.",
  redaction_incomplete: "The bundle says it is redacted but still contains private identifiers.",
  calculation_drift: "Recalculating the return gives different amounts than the bundle records.",
  derived_artifact_drift: "A derived file no longer matches what the return produces.",
};
const EXPORT_ERRORS: Readonly<Record<string, string>> = {
  export_blocked_not_ready: "Review and confirm pending extraction findings before exporting workpapers.",
  filing_packet_unavailable: "The filing packet PDF could not be built for this return. Export without it or resolve the readiness items.",
  pdf_not_allowed_in_redacted_mode: "A redacted bundle cannot include the filing packet PDF.",
  sidecar_corrupt: "The workspace metadata file is corrupted. Repair or reopen the return before exporting workpapers.",
  invalid_return: "Complete the return before exporting workpapers.",
  calculation_invariants: "Resolve the calculation errors before exporting workpapers.",
  redaction_changes_calculation: "Redaction would change a calculated amount, so a redacted bundle was not built.",
  revision_conflict: "This return changed elsewhere. Reopen it from the Returns Hub.",
};
const SYNC_EXPORT_ERRORS: Partial<Readonly<Record<HubSyncStatus, string>>> = {
  blocked: "Fix invalid entries so your edits can save to the Returns Hub before exporting workpapers.",
  conflict: "Resolve the Returns Hub conflict (reload latest or keep mine) before exporting workpapers.",
  filed: "Use Save changes in the Returns Hub to save updates to this filed return before exporting workpapers.",
  missing: "This return is no longer in the Returns Hub. Save it again before exporting workpapers.",
  retrying: "Your latest edits are not saved to the Returns Hub yet. Wait for the Returns Hub to reconnect before exporting workpapers.",
};
const UNSAVED_EXPORT_ERROR = "Your latest edits are not saved to the Returns Hub yet. Check the save status at the top of the page.";
const STATUS_LABEL = { ok: "Verified", hash_mismatch: "Hash mismatch", missing: "Missing", unexpected: "Not in manifest" } as const;

function loopbackPage(): boolean {
  return typeof window !== "undefined" && ["127.0.0.1", "localhost", "[::1]"].includes(window.location.hostname);
}

export function WorkpaperModal({
  activeReturn,
  syncStatus,
  onFlush,
}: {
  activeReturn: { workspaceId: string; label: string; taxYear: number } | null;
  syncStatus?: HubSyncStatus;
  onFlush?: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"full" | "redacted">("redacted");
  const [includePdf, setIncludePdf] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [dragging, setDragging] = useState(false);
  const titleId = useId();
  if (!loopbackPage()) return null;

  async function exportBundle() {
    if (!activeReturn) return;
    const syncError = syncStatus ? SYNC_EXPORT_ERRORS[syncStatus] : undefined;
    if (syncError) {
      setNotice(syncError);
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      flushPendingCommits();
      if (onFlush) {
        let flushed = false;
        try {
          flushed = await onFlush();
        } catch {
          flushed = false;
        }
        if (!flushed) {
          setNotice(UNSAVED_EXPORT_ERROR);
          return;
        }
      }
      const response = await apiFetch(`/api/hub/workspaces/${encodeURIComponent(activeReturn.workspaceId)}/workpaper`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, ...(mode === "full" && includePdf && { includeFilingPacket: true }) }),
      });
      if (!response.ok) {
        const code = await readErrorCode(response);
        setNotice((code && EXPORT_ERRORS[code]) ?? "The workpaper bundle could not be exported.");
        return;
      }
      triggerBlobDownload(await response.blob(), `taxharness-workpaper-${activeReturn.taxYear}-${mode}.zip`);
      setNotice(`Downloaded the ${mode} workpaper bundle for ${activeReturn.label}.`);
    } catch {
      setNotice("The workpaper bundle could not be exported.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(file: File) {
    setNotice(null);
    setReport(null);
    if (file.size > JSON_BODY_MAX_BYTES) {
      setNotice(`${file.name} is larger than the ${Math.round(JSON_BODY_MAX_BYTES / (1024 * 1024))} MB workpaper ZIP limit.`);
      return;
    }
    setBusy(true);
    try {
      const response = await apiFetch("/api/hub/workpaper/verify", {
        method: "POST",
        headers: { "Content-Type": "application/zip" },
        body: await file.arrayBuffer(),
      });
      const parsed = ReportSchema.safeParse(await response.json());
      if (!parsed.success) {
        setNotice("The verifier is not available. Start the local TaxHarness server and try again.");
        return;
      }
      setReport(parsed.data);
      setNotice(
        parsed.data.ok
          ? `${file.name} verified: every hash matches and recalculation shows $0.00 drift.`
          : `${file.name} failed verification.`,
      );
    } catch {
      setNotice("The verifier is not available. Start the local TaxHarness server and try again.");
    } finally {
      setBusy(false);
    }
  }

  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void verify(file);
  };

  return (
    <>
      <Button variant="secondary" size="sm" data-testid="workpaper-open" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        Audit workpapers
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} labelledBy={titleId} variant="drawer" overlayClassName="hub-drawer-overlay">
        <div className="hub-drawer" data-testid="workpaper-modal">
          <header className="hub-drawer-header">
            <h2 id={titleId}>Audit workpapers</h2>
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Close
            </Button>
          </header>
          <p className="hub-drawer-status" role="status" aria-live="polite">
            {notice ?? ""}
          </p>
          <section className="hub-save" aria-labelledby="workpaper-export-title">
            <h3 id="workpaper-export-title">Export a bundle</h3>
            {activeReturn ? (
              <>
                <fieldset className="hub-return-actions">
                  <legend>Bundle contents for {activeReturn.label}</legend>
                  <label>
                    <input type="radio" name="workpaper-mode" checked={mode === "redacted"} onChange={() => setMode("redacted")} />
                    Redacted: names, addresses and identification numbers replaced
                  </label>
                  <label>
                    <input type="radio" name="workpaper-mode" checked={mode === "full"} onChange={() => setMode("full")} />
                    Full: everything needed to file
                  </label>
                  {mode === "full" && (
                    <label>
                      <input type="checkbox" checked={includePdf} onChange={(event) => setIncludePdf(event.target.checked)} />
                      Include the filing packet PDF
                    </label>
                  )}
                </fieldset>
                <Button variant="primary" size="sm" disabled={busy} data-testid="workpaper-export" onClick={() => void exportBundle()}>
                  Download workpaper ZIP
                </Button>
              </>
            ) : (
              <p>Save this return to the Returns Hub first. Workpapers are exported from a saved return.</p>
            )}
          </section>
          <section className="hub-save" aria-labelledby="workpaper-verify-title">
            <h3 id="workpaper-verify-title">Verify a bundle</h3>
            <label
              className={`workpaper-drop${dragging ? " workpaper-drop-active" : ""}`}
              data-testid="workpaper-drop"
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={onDrop}
            >
              <span>Drop a workpaper ZIP here, or choose one. It is checked on this computer and never uploaded anywhere else.</span>
              <input
                type="file"
                accept=".zip,application/zip"
                data-testid="workpaper-file"
                disabled={busy}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void verify(file);
                  event.target.value = "";
                }}
              />
            </label>
            {report && <VerificationReport report={report} />}
          </section>
        </div>
      </Dialog>
    </>
  );
}

function VerificationReport({ report }: { report: Report }) {
  return (
    <div className="workpaper-report" data-testid="workpaper-report">
      <p>
        <Badge tone={report.ok ? "success" : "danger"}>{report.ok ? "Verified" : "Failed"}</Badge>{" "}
        {report.ok
          ? `${report.mode ?? ""} bundle for ${report.taxYear ?? ""}`
          : (FAILURES[report.error ?? ""] ?? "The bundle failed verification.")}
      </p>
      {report.artifacts.length > 0 && (
        <div className="hub-table-wrap">
          <table className="workpaper-artifacts">
            <caption>Files and SHA-256 digests</caption>
            <thead>
              <tr>
                <th scope="col">File</th>
                <th scope="col">Status</th>
                <th scope="col">SHA-256</th>
              </tr>
            </thead>
            <tbody>
              {report.artifacts.map((artifact) => (
                <tr key={artifact.path}>
                  <th scope="row">{artifact.path}</th>
                  <td>
                    <Badge tone={artifact.status === "ok" ? "success" : "danger"}>{STATUS_LABEL[artifact.status]}</Badge>
                  </td>
                  <td>
                    <code>{artifact.actualSha256 ?? artifact.expectedSha256 ?? ""}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p data-testid="workpaper-recompute">
        {report.recomputation.status === "match"
          ? "Recalculated the return: $0.00 drift on every line."
          : report.recomputation.status === "drift"
            ? `Recalculated the return: ${formatCents(report.recomputation.driftCents)} of drift across ${report.recomputation.mismatches.length} line${report.recomputation.mismatches.length === 1 ? "" : "s"}.`
            : "Recalculation was skipped because the file checks failed."}
      </p>
      {report.recomputation.mismatches.length > 0 && (
        <ul>
          {report.recomputation.mismatches.map((mismatch) => (
            <li key={mismatch.path}>
              <code>{mismatch.path}</code>: recorded {mismatch.recorded ?? "none"}, recalculated {mismatch.recomputed ?? "none"}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
