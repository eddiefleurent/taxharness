import { useState } from "react";
import { INGEST_MAX_FILE_BYTES } from "../../security/pdf-preflight.js";
import { type FiledPacket, type FiledPacketDraft, FiledPacketDraftSchema } from "../../tax/index.js";
import { useRequestGuard } from "../shared/async-guard.js";
import { apiFetch, readErrorDetail } from "../shared/local-client.js";
import { FiledPacketEvidenceTable } from "./FiledPacketEvidenceTable.js";
import { packetFromConfirmedDraft } from "./second-opinion-amend-bridge.js";

export const FILED_PDF_CONSENT_HEADER = "x-taxharness-ai-consent";
export const FILED_PDF_CONSENT_VALUE = "openrouter-zdr-filed-return";

const errors: Record<string, string> = {
  missing_openrouter_api_key: "Set OPENROUTER_API_KEY for the local server, restart it, and try again.",
  too_many_pages: "This PDF has more than 120 pages. Remove pages that are not the filed return and try again.",
  payload_too_large: `This PDF is over ${Math.round(INGEST_MAX_FILE_BYTES / (1024 * 1024))} MB. Remove attachments that are not the filed return and try again.`,
  encrypted_pdf: "Remove the PDF password, then try again.",
  unreadable_pdf: "This PDF could not be opened. Try another copy of the filed return.",
  privacy_consent_required: "Confirm that this PDF may be sent to OpenRouter before extracting.",
};

const LOCAL_MCP_PROMPT = [
  "Use the local TaxHarness MCP server to read my filed tax return PDF on this computer.",
  'Call taxharness_ingest_files with the absolute PDF path and pdfPages {"mode":"triage"}, then read only the pages it classifies',
  "as Form 1040, schedules, Form 8949, Form 1116, Form 8582, Form 8801 or state returns.",
  "Transcribe printed amounts only. Never compute, total or infer a blank line as zero.",
  "For each line return form, line, amountCents and evidence {page, printedLabel, legibility}. Leave out names and taxpayer IDs.",
  "Then call taxharness_second_opinion with that packet and my workspace.",
].join(" ");

export function FiledPdfExtraction({
  pdf,
  onConfirmed,
  onConfirmedDraft,
}: {
  pdf: Uint8Array;
  onConfirmed?: (packet: FiledPacket) => void;
  onConfirmedDraft?: (draft: FiledPacketDraft) => void;
}) {
  const [consent, setConsent] = useState(false);
  const [draft, setDraft] = useState<FiledPacketDraft | null>(null);
  const [status, setStatus] = useState("");
  const guard = useRequestGuard();

  async function extract() {
    if (!consent) return;
    const { gen, signal } = guard.start();
    setDraft(null);
    setStatus("Sending the PDF to OpenRouter for two independent reads…");
    try {
      const response = await apiFetch("/api/filed-packet/extract", {
        method: "POST",
        headers: { "Content-Type": "application/pdf", [FILED_PDF_CONSENT_HEADER]: FILED_PDF_CONSENT_VALUE },
        body: new Blob([new Uint8Array(pdf)], { type: "application/pdf" }),
        signal,
      });
      if (!guard.isCurrent(gen)) return;
      if (!response.ok) {
        const { code, message } = await readErrorDetail(response);
        setStatus((code && errors[code]) ?? message ?? "The local server could not extract this PDF. Try again.");
        return;
      }
      const body: unknown = await response.json();
      const parsed = FiledPacketDraftSchema.safeParse(typeof body === "object" && body !== null && "draft" in body ? body.draft : null);
      if (!guard.isCurrent(gen)) return;
      if (!parsed.success) {
        setStatus("The extraction response was not usable. Nothing was compared.");
        return;
      }
      setDraft(parsed.data);
      setStatus(`Extracted ${parsed.data.lines.length} lines. Review and confirm them before comparing.`);
    } catch (error) {
      if (guard.isCurrent(gen) && !(error instanceof DOMException && error.name === "AbortError"))
        setStatus("Could not reach the local server. Try again.");
    } finally {
      guard.finish(gen);
    }
  }

  return (
    <section className="filed-pdf-extraction" data-testid="filed-pdf-extraction" aria-label="Extract a printed filed return">
      <p>
        This filed return is printed or flattened. You can have your own OpenRouter key read it with two independent models on
        zero-data-retention providers. The PDF, including names and taxpayer IDs on it, is sent to OpenRouter only after you agree.
      </p>
      <label className="filed-evidence-confirm">
        <input
          type="checkbox"
          checked={consent}
          data-testid="filed-pdf-consent"
          onChange={(event) => {
            guard.cancel();
            setConsent(event.currentTarget.checked);
          }}
        />
        <span>Send this PDF to OpenRouter with my OPENROUTER_API_KEY (zero data retention only).</span>
      </label>
      <div className="cross-check-actions">
        <button type="button" className="btn btn-sm btn-secondary" disabled={!consent} onClick={() => void extract()}>
          Extract with my OpenRouter key
        </button>
        <button
          type="button"
          className="btn btn-sm btn-ghost"
          onClick={() => {
            void navigator.clipboard?.writeText(LOCAL_MCP_PROMPT);
            setStatus("Copied a prompt for your local MCP agent. Nothing was sent.");
          }}
        >
          Copy prompt for a local MCP agent
        </button>
      </div>
      {status && <p role="status">{status}</p>}
      {draft && (
        <FiledPacketEvidenceTable
          draft={draft}
          onChange={(next) => {
            setDraft(next);
            const packet = next.confirmed ? packetFromConfirmedDraft(next) : null;
            if (packet) onConfirmed?.(packet);
            if (next.confirmed && next.taxYear !== undefined) onConfirmedDraft?.(next);
          }}
        />
      )}
    </section>
  );
}
