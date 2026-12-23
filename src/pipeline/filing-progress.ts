import { z } from "zod";
import { type StateCode, type TaxReturnInputDraft, US_STATE_CODES } from "../tax/core/schemas.js";

export const filingStages = ["unknown", "pending", "rejected", "accepted"] as const;
const JurisdictionSchema = z.enum(["federal", ...US_STATE_CODES]);
export const ProgressSchema = z.partialRecord(JurisdictionSchema, z.enum(filingStages));
export type FilingJurisdiction = z.infer<typeof JurisdictionSchema>;
export type FilingProgress = z.infer<typeof ProgressSchema>;
export type Stage = (typeof filingStages)[number];
export type FilingRevisionMap = Partial<Record<FilingJurisdiction, number>>;
type FilingTransitionReason = "stale_revision" | "accepted_regression" | "duplicate_submission";

interface FilingTransitionState {
  progress: FilingProgress;
  revisions?: FilingRevisionMap;
}

interface FilingTransitionRequest {
  jurisdiction: FilingJurisdiction;
  next: Stage;
  revision?: number;
  confirmed?: boolean;
}

type FilingTransitionResult =
  | { ok: true; progress: FilingProgress; revisions: FilingRevisionMap }
  | {
      ok: false;
      reason: FilingTransitionReason;
      progress: FilingProgress;
      revisions: FilingRevisionMap;
      message: string;
      requiresConfirmation: boolean;
      requestedStage?: Stage;
    };

interface FilingJurisdictionStatus {
  jurisdiction: FilingJurisdiction;
  stage: Stage;
  label: string;
  help: string;
}

interface FilingProgressSummary {
  stages: FilingProgress;
  activeJurisdictions: FilingJurisdiction[];
  jurisdictions: FilingJurisdictionStatus[];
  attentionCount: number;
  attentionJurisdictions: FilingJurisdiction[];
}

export const stageText: Record<Stage, { label: string; help: string }> = {
  unknown: { label: "Not recorded", help: "If you may have submitted, check with your provider before trying again." },
  pending: { label: "Submitted · waiting", help: "Check your provider for an acknowledgment. Don’t submit again while waiting." },
  rejected: {
    label: "Rejected",
    help: "Read the rejection notice and correct this return with your provider. Check the resubmission deadline.",
  },
  accepted: { label: "Accepted", help: "Keep your acceptance notice and return copy. Confirm any payment separately." },
};

const STAGE_RANK: Record<Stage, number> = { unknown: 0, pending: 1, rejected: 2, accepted: 3 };

function jurisdictionLabel(jurisdiction: FilingJurisdiction): string {
  return jurisdiction === "federal" ? "Federal" : jurisdiction;
}

function activeFilingJurisdictions(input: Pick<TaxReturnInputDraft, "state" | "partYearStates">): FilingJurisdiction[] {
  const codes: FilingJurisdiction[] = ["federal"];
  const add = (code: StateCode | undefined) => {
    if (code && code !== "none" && !codes.includes(code)) codes.push(code);
  };
  add(input.state);
  for (const entry of input.partYearStates ?? []) add(entry.state);
  return codes;
}

export function summarizeFilingProgress(
  input: Pick<TaxReturnInputDraft, "state" | "partYearStates">,
  progress: FilingProgress = {},
): FilingProgressSummary {
  const activeJurisdictions = activeFilingJurisdictions(input);
  const allCodes: FilingJurisdiction[] = [...activeJurisdictions];
  for (const rawCode of Object.keys(progress)) {
    const parsed = JurisdictionSchema.safeParse(rawCode);
    if (parsed.success && !allCodes.includes(parsed.data)) allCodes.push(parsed.data);
  }
  const jurisdictions: FilingJurisdictionStatus[] = allCodes.map((jurisdiction) => {
    const stage: Stage = progress[jurisdiction] ?? "unknown";
    return { jurisdiction, stage, label: stageText[stage].label, help: stageText[stage].help };
  });
  const attentionJurisdictions = jurisdictions
    .filter((entry) => entry.stage === "pending" || entry.stage === "rejected")
    .map((entry) => entry.jurisdiction);
  return {
    stages: { ...progress },
    activeJurisdictions,
    jurisdictions,
    attentionCount: attentionJurisdictions.length,
    attentionJurisdictions,
  };
}

export function transitionFilingStage(state: FilingTransitionState, request: FilingTransitionRequest): FilingTransitionResult {
  const revisions = state.revisions ?? {};
  const current: Stage = state.progress[request.jurisdiction] ?? "unknown";
  const currentRevision = revisions[request.jurisdiction] ?? 0;
  const label = jurisdictionLabel(request.jurisdiction);

  if (request.revision !== undefined && request.revision <= currentRevision) {
    return {
      ok: false,
      reason: "stale_revision",
      progress: state.progress,
      revisions,
      message: `Ignored an older ${label} status update.`,
      requiresConfirmation: false,
    };
  }

  const nextRevision = request.revision !== undefined ? request.revision : currentRevision + 1;

  if (request.next === "pending" && (current === "pending" || current === "accepted") && !request.confirmed) {
    return {
      ok: false,
      reason: "duplicate_submission",
      progress: state.progress,
      revisions,
      message:
        current === "accepted"
          ? `${label} is already marked accepted. Do not submit again — check with your provider first.`
          : `${label} is already marked submitted and waiting. Do not submit again while waiting.`,
      requiresConfirmation: current === "accepted",
      requestedStage: request.next,
    };
  }

  if (current === "accepted" && request.next !== "accepted" && !request.confirmed) {
    return {
      ok: false,
      reason: "accepted_regression",
      progress: state.progress,
      revisions,
      message: `${label} is already marked accepted. Confirm only if you recorded the wrong status.`,
      requiresConfirmation: true,
      requestedStage: request.next,
    };
  }

  if (current === request.next) {
    return { ok: true, progress: state.progress, revisions };
  }

  const isResubmissionAfterRejection = current === "rejected" && request.next === "pending";
  if (!request.confirmed && !isResubmissionAfterRejection && STAGE_RANK[request.next] < STAGE_RANK[current]) {
    return {
      ok: false,
      reason: "accepted_regression",
      progress: state.progress,
      revisions,
      message: `${label} cannot move backward to ${stageText[request.next].label.toLowerCase()} without confirmation.`,
      requiresConfirmation: true,
      requestedStage: request.next,
    };
  }

  return {
    ok: true,
    progress: { ...state.progress, [request.jurisdiction]: request.next },
    revisions: { ...revisions, [request.jurisdiction]: nextRevision },
  };
}
