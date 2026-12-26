import { useState } from "react";
import { parseReturnJson } from "../../security/json-guard.js";
import { type FiledPacket, type FiledPacketDraft, FiledPacketDraftSchema } from "../../tax/index.js";
import { FiledPacketEvidenceTable } from "./FiledPacketEvidenceTable.js";
import { packetFromConfirmedDraft } from "./second-opinion-amend-bridge.js";

const LOCAL_MCP_PROMPT = [
  "Use the local TaxHarness MCP server to read my filed tax return PDF on this computer.",
  'Call taxharness_ingest_files with the absolute PDF path and pdfPages {"mode":"triage"}, then read only the pages it classifies',
  "as Form 1040, schedules, Form 8949, Form 1116, Form 8582, Form 8801 or state returns.",
  "Transcribe printed amounts only. Never compute, total or infer a blank line as zero.",
  "For each line return form, line, amountCents and evidence {page, printedLabel, legibility}. Leave out names and taxpayer IDs.",
  "Return a JSON draft with taxYear, confirmed set to false, lines and warnings for local review.",
].join(" ");
export function FiledPacketInput({
  onConfirmed,
  onConfirmedDraft,
}: {
  onConfirmed?: (packet: FiledPacket) => void;
  onConfirmedDraft?: (draft: FiledPacketDraft) => void;
}) {
  const [draft, setDraft] = useState<FiledPacketDraft | null>(null);
  const [status, setStatus] = useState("");

  return (
    <section data-testid="filed-pdf-extraction" aria-label="Review filed return">
      <p>Ask an MCP agent to transcribe the PDF, then paste its JSON draft here. TaxHarness does not send your PDF to a model.</p>
      <label>
        Filed return draft JSON
        <textarea
          maxLength={2_000_000}
          data-testid="filed-draft-input"
          onChange={(event) => {
            setDraft(null);
            try {
              const parsed = FiledPacketDraftSchema.parse(parseReturnJson(event.currentTarget.value, 2_000_000));
              setDraft({ ...parsed, confirmed: false });
              setStatus("");
            } catch {
              setStatus("Paste a valid filed return draft including its tax year and lines.");
            }
          }}
        />
      </label>
      <div>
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
