import { type Dispatch, type SetStateAction, useState } from "react";
import {
  type FilingJurisdiction,
  type FilingProgress,
  type FilingRevisionMap,
  filingStages,
  type Stage,
  stageText,
  transitionFilingStage,
} from "../../pipeline/filing-progress.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { FiledConfirmation } from "../amend/FiledPicker.js";
import { Button } from "../components/primitives.js";
import { activeStateCodes } from "../shared/return-guide.js";
import { parseTaxReturnInput } from "../shared/return-parse-cache.js";

interface JurisdictionNotice {
  message: string;
  pendingStage?: Stage;
}

interface TrackerLocalState {
  year: number;
  revisions: FilingRevisionMap;
  notices: Partial<Record<FilingJurisdiction, JurisdictionNotice>>;
}

export function FilingTracker({
  input,
  result,
  progress,
  onChange,
}: {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null;
  progress: FilingProgress;
  onChange: Dispatch<SetStateAction<FilingProgress>>;
}) {
  const [local, setLocal] = useState<TrackerLocalState>(() => ({ year: input.taxYear, revisions: {}, notices: {} }));
  const revisions = local.year === input.taxYear ? local.revisions : {};
  const notices = local.year === input.taxYear ? local.notices : {};

  const parsed = result && (progress.federal === "accepted" || progress.federal === "pending") ? parseTaxReturnInput(input) : null;
  const codes: readonly FilingJurisdiction[] = ["federal", ...activeStateCodes({ ...input, state: input.state ?? "none" })];
  const attention = codes.filter((code) => progress[code] === "rejected" || progress[code] === "pending");

  function applyStage(code: FilingJurisdiction, next: Stage, confirmed = false) {
    const decision = transitionFilingStage({ progress, revisions }, { jurisdiction: code, next, confirmed });
    if (!decision.ok) {
      setLocal({
        year: input.taxYear,
        revisions,
        notices: {
          ...notices,
          [code]: {
            message: decision.message,
            ...(decision.requiresConfirmation && decision.requestedStage ? { pendingStage: decision.requestedStage } : {}),
          },
        },
      });
      return;
    }
    const nextNotices = { ...notices };
    delete nextNotices[code];
    setLocal({ year: input.taxYear, revisions: decision.revisions, notices: nextNotices });
    onChange((current) => {
      const guarded = transitionFilingStage({ progress: current }, { jurisdiction: code, next, confirmed });
      return guarded.ok ? guarded.progress : current;
    });
  }

  function clearNotice(code: FilingJurisdiction) {
    if (!(code in notices)) return;
    const nextNotices = { ...notices };
    delete nextNotices[code];
    setLocal({ year: input.taxYear, revisions, notices: nextNotices });
  }

  return (
    <details className="tax-interview" data-testid="filing-tracker">
      <summary>
        Track filing elsewhere <span>{attention.length > 0 ? `${attention.length} to follow up` : "Self-reported"}</span>
      </summary>
      <div className="interview-body">
        <p>
          Record what your filing service told you for {input.taxYear}. TaxHarness cannot submit or verify these returns. These notes follow
          the device draft and do not certify this version of your numbers.
        </p>
        {codes.map((code) => {
          const name = code === "federal" ? "Federal" : code;
          const stage = progress[code] ?? "unknown";
          const notice = notices[code];
          return (
            <div key={code}>
              <label className="control">
                <span className="control-label">{name} filing status</span>
                <select
                  aria-label={`${name} filing status`}
                  value={stage}
                  onChange={(event) => {
                    const value = filingStages.find((candidate) => candidate === event.target.value);
                    if (value) applyStage(code, value);
                  }}
                >
                  {filingStages.map((value) => (
                    <option key={value} value={value}>
                      {stageText[value].label}
                    </option>
                  ))}
                </select>
              </label>
              <p role="status">{stageText[stage].help}</p>
              {(stage === "pending" || stage === "accepted") && (
                <Button size="sm" variant="ghost" data-testid={`resubmit-${code}`} onClick={() => applyStage(code, "pending")}>
                  Record resubmission
                </Button>
              )}
              {code === "federal" && result && parsed?.success && (
                <FiledConfirmation key={input.taxYear} input={parsed.data} result={result} />
              )}
              {notice && (
                <div role="alert" data-testid={`filing-warning-${code}`}>
                  <p>{notice.message}</p>
                  {notice.pendingStage && (
                    <Button
                      size="sm"
                      variant="secondary"
                      data-testid={`confirm-filing-change-${code}`}
                      onClick={() => applyStage(code, notice.pendingStage ?? stage, true)}
                    >
                      {`Confirm change to ${stageText[notice.pendingStage].label}`}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => clearNotice(code)}>
                    Keep current
                  </Button>
                </div>
              )}
            </div>
          );
        })}
        <p>Check whether you need any other state or local returns. A federal acknowledgment covers only your federal return.</p>
      </div>
    </details>
  );
}
