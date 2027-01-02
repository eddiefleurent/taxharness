import { type DragEvent, useState } from "react";
import type { AcroFormPacketError } from "../../export/acroform-to-filed-packet.js";
import type { FilingLine } from "../../export/transfer-sheet.js";
import { parseReturnJson } from "../../security/json-guard.js";
import { formatUsd as formatCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import {
  type FiledPacket,
  FiledPacketSchema,
  type SecondOpinionReport,
  type SecondOpinionRow,
  type SecondOpinionStatus,
  secondOpinion,
} from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { useRequestGuard } from "../shared/async-guard.js";
import { calculateReturnAsync } from "../shared/cold-load.js";
import { FiledPacketInput } from "./FiledPacketInput.js";
import { amendmentDraftFromSecondOpinion, publishAmendmentDraft } from "./second-opinion-amend-bridge.js";

const labels: Record<SecondOpinionStatus, string> = {
  match: "Matches workspace",
  input_mismatch: "Input or document mismatch",
  computation_disagreement: "Calculation differs on replay",
  unresolved: "Needs review",
  not_compared: "Not compared",
};

export type PacketReview = { result: TaxCalculationResult; report: SecondOpinionReport };

export function filedOverlay(line: FilingLine, report: SecondOpinionReport | undefined, result: TaxCalculationResult) {
  const state = (result.stateReturns?.length ? result.stateReturns : [result.state]).find((item) => item.formName === line.form);
  const id =
    line.line ||
    (line.form === "Schedule C"
      ? "31"
      : line.form === "Schedule E"
        ? "41"
        : line.form === "Schedule SE"
          ? line.label.startsWith("Deductible")
            ? "13"
            : "12"
          : "");
  return report?.rows.find(
    (row) =>
      row.workspaceCents === line.amountCents &&
      row.line === id &&
      (state ? row.form === "State" && row.state === state.code : row.form === line.form),
  );
}

export function FiledDifference({ row }: { row: SecondOpinionRow | undefined }) {
  if (!row) return null;
  return (
    <small className="opinion-overlay" data-testid="filed-overlay">
      Filed {formatCents(row.filedCents)} · {labels[row.status]}
    </small>
  );
}

function PacketResults({ report }: { report: SecondOpinionReport }) {
  return (
    <section className="opinion-results" aria-label="Filed packet comparison" data-testid="opinion-results">
      <p role="status">
        {report.compared} of {report.supplied} supplied lines compared · {report.differences} differences · {report.unresolved} need review.
        Only supplied lines were checked.
      </p>
      {report.warnings.map((w) => (
        <p key={w}>{w}</p>
      ))}
      <ol>
        {report.rows.map((row) => (
          <li key={row.index}>
            <strong>
              {row.state ?? row.form} · {row.line ?? "unmapped line"}: {labels[row.status]}
            </strong>
            <div>
              Filed {formatCents(row.filedCents)}
              {row.workspaceCents !== null && <> · Workspace {formatCents(row.workspaceCents)}</>}
              {row.deltaCents !== null && (
                <>
                  {" "}
                  · Workspace minus filed {row.deltaCents > 0 ? "+" : ""}
                  {formatCents(row.deltaCents)}
                </>
              )}
              {row.replayCents !== null && <> · Filed-input replay {formatCents(row.replayCents)}</>}
            </div>
            {row.worksheet && <small>Worksheet check supports replay: {row.worksheet}</small>}
          </li>
        ))}
      </ol>
    </section>
  );
}

const example = '{"taxYear":2025,"lines":[{"form":"Schedule B","line":"4","amountCents":12500}]}';
const MAX_PDF_BYTES = 25_000_000;
const JSON_FALLBACK =
  "Paste typed packet JSON below instead, or have your local agent extract lines into a typed packet for taxharness_second_opinion (packetPdfPath reads supported TaxHarness AcroForm PDFs only).";
const pdfNotices: Record<AcroFormPacketError | "read_failed", string> = {
  flat_or_non_acroform: `This PDF has no filled form fields, so it looks flattened, printed or scanned. Nothing left your browser. ${JSON_FALLBACK}`,
  no_recognized_fields: `No supported fields from a TaxHarness AcroForm filing packet were found in this PDF. Nothing left your browser. ${JSON_FALLBACK}`,
  invalid_or_encrypted_pdf:
    "This file couldn’t be opened as an unlocked PDF. Nothing left your browser. Remove any password, or choose another file.",
  too_large: "This PDF is over 25 MB or expands beyond safe browser limits. Choose the filed return PDF itself, without extra attachments.",
  too_complex: `This PDF has an unsupported or overly complex structure to read safely in your browser. Nothing left your browser. ${JSON_FALLBACK}`,
  read_failed: `This PDF couldn’t be read in your browser. Nothing left your browser. Try again. ${JSON_FALLBACK}`,
};

export function SecondOpinionPanel({
  input,
  result,
  report,
  onReport,
}: {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  report: SecondOpinionReport | undefined;
  onReport: (review: PacketReview | null) => void;
}) {
  const [raw, setRaw] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [legacySchedule2, setLegacySchedule2] = useState(false);
  const [flatPdf, setFlatPdf] = useState(false);
  const [compared, setCompared] = useState<FiledPacket | null>(null);
  const guard = useRequestGuard();
  function replace(text: string) {
    guard.cancel();
    setRaw(text);
    setConfirmed(false);
    setLegacySchedule2(false);
    setNotice("");
    setCompared(null);
    onReport(null);
  }
  const handoff = report && compared ? amendmentDraftFromSecondOpinion(report, compared) : null;

  async function evaluate(text: string, isConfirmed: boolean, isLegacySchedule2: boolean, gen: number): Promise<boolean> {
    if (text.length > 2_000_000) throw new Error();
    const decoded: unknown = parseReturnJson(text, 2_000_000);
    const packet = FiledPacketSchema.parse(decoded);
    packet.inputsConfirmed = isConfirmed;
    if (isLegacySchedule2 && packet.taxYear !== undefined && packet.taxYear >= 2026 && packet.schedule2Layout === undefined) {
      packet.schedule2Layout = "legacy";
    }
    const replay =
      packet.input && isConfirmed && packet.input.taxYear === result.federal.taxYear && packet.taxYear === result.federal.taxYear
        ? await calculateReturnAsync(packet.input)
        : null;
    if (!guard.isCurrent(gen)) return false;
    const comparison = secondOpinion(input, result, packet, () => {
      if (!replay) throw new Error();
      return replay;
    });
    setCompared(packet);
    onReport({ result, report: comparison });
    return true;
  }

  async function compare() {
    const { gen } = guard.start();
    setCompared(null);
    onReport(null);
    setNotice("Checking packet…");
    try {
      if (await evaluate(raw, confirmed, legacySchedule2, gen)) setNotice("");
    } catch {
      if (guard.isCurrent(gen))
        setNotice(
          "Could not compare. Check the packet JSON, supported year, line identifiers and whole-cent amounts. No prior lines were retained.",
        );
    } finally {
      guard.finish(gen);
    }
  }

  async function readPdf(file: File | undefined) {
    if (!file) return;
    const { gen, signal } = guard.start();
    onReport(null);
    setRaw("");
    setConfirmed(false);
    setLegacySchedule2(false);
    setFlatPdf(false);
    setCompared(null);
    if (file.size > MAX_PDF_BYTES) {
      setNotice(pdfNotices.too_large);
      guard.finish(gen);
      return;
    }
    setNotice("Reading the PDF in your browser…");
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const [{ acroformToFiledPacket }, { browserPdfRuntime }] = await Promise.all([
        import("../../export/acroform-to-filed-packet.js"),
        import("../upload/pdf-layout.js"),
      ]);
      if (!guard.isCurrent(gen)) return;
      const extracted = await acroformToFiledPacket(bytes, { loadPdfJs: browserPdfRuntime.loadPdfJs, signal });
      if (!guard.isCurrent(gen)) return;
      if (!extracted.ok) {
        setNotice(pdfNotices[extracted.error]);
        if (extracted.error === "flat_or_non_acroform") setFlatPdf(true);
        return;
      }
      const text = JSON.stringify(extracted.packet);
      setRaw(text);
      if (await evaluate(text, false, false, gen))
        setNotice(
          `Read ${extracted.packet.lines.length} lines from ${extracted.extractedFormCount} forms in this PDF. ${extracted.skippedFieldCount} other filled fields were not used.`,
        );
    } catch {
      if (guard.isCurrent(gen)) setNotice(pdfNotices.read_failed);
    } finally {
      guard.finish(gen);
    }
  }

  function dropPdf(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    void readPdf(event.dataTransfer.files[0]);
  }

  return (
    <details className="opinion-panel" data-testid="opinion-panel">
      <summary>Second Opinion · compare a filed packet</summary>
      <p>
        Compare selected lines from Form 1040, schedules 1–3, A–E and SE, Form 8949, and state returns. This stays in your browser. No
        upload or automatic amendment.
      </p>
      <label className="opinion-pdf-drop" data-testid="opinion-pdf-drop" onDragOver={(event) => event.preventDefault()} onDrop={dropPdf}>
        Filed return PDF from a supported TaxHarness AcroForm filing packet (drop it here or choose it, read only in this browser)
        <input
          type="file"
          accept="application/pdf,.pdf"
          data-testid="opinion-pdf-input"
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            void readPdf(file);
          }}
        />
      </label>
      <label>
        Filed packet JSON
        <textarea
          data-testid="opinion-input"
          rows={5}
          spellCheck={false}
          placeholder={example}
          value={raw}
          onChange={(event) => replace(event.currentTarget.value)}
        />
      </label>
      <details>
        <summary>How to prepare a packet</summary>
        <p>
          Use a typed extraction from your local agent, or enter the observed amounts in cents. Skip unreadable values. Paste a complete
          replacement each time; don’t combine returns.
        </p>
        <code>{example}</code>
        <p>
          For State lines add a state code. Combine C line 31 and SE lines 12/13 across filers before entry. For 8949 use box totals like
          A.d, A.e, A.g and A.h. Include Form 1040 line 38 when you verify the penalty, including an explicit zero for no penalty. Mark
          unsupported forms as Other.
        </p>
        <p>
          For a replay, include a separate “input” object with the filed return’s own TaxReturnInput and explicit taxYear, state,
          filingStatus and roundingMode. Use anonymous labels only.
        </p>
      </details>
      <label>
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(event) => {
            guard.cancel();
            setConfirmed(event.currentTarget.checked);
            onReport(null);
            setNotice("");
          }}
        />{" "}
        I verified the included filed inputs are complete for this packet.
      </label>
      <label>
        <input
          type="checkbox"
          data-testid="opinion-legacy-schedule2"
          checked={legacySchedule2}
          onChange={(event) => {
            guard.cancel();
            setLegacySchedule2(event.currentTarget.checked);
            onReport(null);
            setNotice("");
          }}
        />{" "}
        Use legacy 2026 Schedule 2 layout (older extracted JSON with combined line 11, NIIT on 12, uncollected FICA on 13).
      </label>
      <div className="cross-check-actions">
        <button type="button" className="btn btn-sm btn-secondary" disabled={!raw.trim()} onClick={() => void compare()}>
          Compare packet
        </button>
        <button type="button" className="btn btn-sm btn-ghost" disabled={!raw} onClick={() => replace("")}>
          Clear packet
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
      {flatPdf && (
        <FiledPacketInput
          onConfirmed={(packet) => {
            const text = JSON.stringify(packet);
            setRaw(text);
            setConfirmed(false);
            setLegacySchedule2(false);
            const { gen } = guard.start();
            void evaluate(text, false, false, gen)
              .catch(() => guard.isCurrent(gen) && setNotice("Could not compare the confirmed lines."))
              .finally(() => guard.finish(gen));
          }}
        />
      )}
      {report && <PacketResults report={report} />}
      {handoff && (
        <button
          type="button"
          className="btn btn-sm btn-secondary"
          data-testid="opinion-prepare-1040x"
          onClick={() => {
            publishAmendmentDraft(handoff);
            document.querySelector('[data-testid="amend-panel"]')?.scrollIntoView({ block: "start" });
            setNotice("The Form 1040-X section is filled in from this comparison. Review every amount and confirm it there.");
          }}
        >
          Prepare Form 1040-X
        </button>
      )}
    </details>
  );
}
