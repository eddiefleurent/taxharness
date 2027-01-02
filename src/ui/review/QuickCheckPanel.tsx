import { useEffect, useMemo, useRef, useState } from "react";
import { FILING_STATUS_LABELS } from "../../tax/core/filing-status-labels.js";
import { formatUsd } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { analyzeReturnGaps, type PriorYearReturnSummary } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import { Badge, Button, Card } from "../components/primitives.js";
import { priorSummaryToDiffContext } from "../upload/prior-return-ui.js";
import {
  deduplicateOpportunities,
  discoverDraftTaxBreaks,
  groupEligibleTaxBreaks,
  taxBreakReviewAnchor,
} from "./quick-check-tax-breaks.js";

export interface QuickCheckPanelProps {
  input: TaxReturnInputDraft;
  result: TaxCalculationResult | null;
  priorSummary?: PriorYearReturnSummary | null;
  onChange: (next: TaxReturnInputDraft) => void;
  onOptionsChange: (change: Partial<ReturnOptions>) => void;
  onJumpToReview: (sectionId: string) => void;
  onContinueToSheet: () => void;
  onAddMissingFiles: (files: File[]) => void;
  deferredCategories?: readonly string[];
  expectedIncomeTypes?: readonly string[];
  onToggleDeferredCategory?: (categoryId: string) => void;
  queuedFileCount?: number;
  canProcessNow?: boolean;
  onProcessNow?: () => void;
}

export function QuickCheckPanel({
  input,
  result,
  priorSummary,
  onChange: _onChange,
  onOptionsChange,
  onJumpToReview,
  onContinueToSheet,
  onAddMissingFiles,
  deferredCategories: controlledDeferred,
  expectedIncomeTypes,
  onToggleDeferredCategory,
  queuedFileCount,
  canProcessNow,
  onProcessNow,
}: QuickCheckPanelProps) {
  const [localDeferred, setLocalDeferred] = useState<Set<string>>(() => new Set());
  const deferredControlled = controlledDeferred !== undefined && onToggleDeferredCategory !== undefined;
  const deferredCategories = new Set<string>(deferredControlled ? controlledDeferred : localDeferred);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [queuedNotice, setQueuedNotice] = useState<string | null>(null);

  const analysis = useMemo(() => analyzeReturnGaps(input, result, priorSummaryToDiffContext(priorSummary)), [input, result, priorSummary]);
  const taxBreakDiscovery = useMemo(() => discoverDraftTaxBreaks(input, result), [input, result]);
  const visibleOpportunities = useMemo(
    () => deduplicateOpportunities(analysis.opportunities, taxBreakDiscovery, input, result),
    [analysis.opportunities, taxBreakDiscovery, input, result],
  );
  const taxBreakGroups = useMemo(() => groupEligibleTaxBreaks(taxBreakDiscovery.breaks), [taxBreakDiscovery.breaks]);

  const filingStatus = input.filingStatus ?? "mfj";
  const currentState = input.state ?? "none";
  const dependentCount = input.federalDependentCredits?.dependents?.length ?? 0;
  const inferredState = analysis.inferred.inferredState;
  const showStateSwitch = inferredState !== null && inferredState !== currentState;
  const { itemizedGap } = analysis;
  const itemizedRatioPct =
    itemizedGap.standardDeductionCents > 0
      ? Math.min(100, Math.round((itemizedGap.currentItemizedCents / itemizedGap.standardDeductionCents) * 100))
      : 0;

  function toggleRemind(categoryId: string) {
    if (deferredControlled) {
      onToggleDeferredCategory(categoryId);
      return;
    }
    setLocalDeferred((prev) => {
      const next = new Set(prev);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return next;
    });
  }

  useEffect(() => {
    if (queuedFileCount === 0) setQueuedNotice(null);
  }, [queuedFileCount]);

  const expectedSet = new Set<string>(expectedIncomeTypes ?? []);
  const w2Count = input.w2s?.length ?? 0;
  const ssaCount = input.ssa1099s?.length ?? 0;
  const w2Status: "present" | "missing" = w2Count > 0 ? "present" : "missing";
  const ssaStatus: "present" | "missing" = ssaCount > 0 ? "present" : "missing";
  const radarItems: Array<{
    id: string;
    label: string;
    examples: string;
    status: "present" | "missing";
    matchedCount: number;
    priorYearHad?: boolean;
  }> = [
    ...(expectedSet.has("w2")
      ? [{ id: "w2", label: "W-2 Wages", examples: "Form W-2 from each employer", status: w2Status, matchedCount: w2Count }]
      : []),
    ...(expectedSet.has("social_security")
      ? [{ id: "social_security", label: "Social Security", examples: "Form SSA-1099", status: ssaStatus, matchedCount: ssaCount }]
      : []),
    ...analysis.missingDocRadar,
  ];
  const waitingCount = radarItems.filter((cat) => cat.status === "missing" && deferredCategories.has(cat.id)).length;
  const hasActiveQueue = queuedFileCount !== undefined ? queuedFileCount > 0 : queuedNotice !== null;
  const showProcessNow = hasActiveQueue && canProcessNow && onProcessNow !== undefined;

  return (
    <section className="quick-check" aria-label="Quick Check">
      <Card className="quick-check-card" data-testid="quick-check-basics">
        <div className="quick-check-head">
          <div>
            <h2>Confirm Basics &amp; Household</h2>
            <p className="quick-check-sub">Verify your return settings and household details before finalizing.</p>
          </div>
          <div className="quick-check-actions">
            {showStateSwitch && (
              <Button size="sm" variant="primary" onClick={() => onOptionsChange({ state: inferredState })}>
                Use detected state ({inferredState})
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => onJumpToReview("review-section-dependents")}>
              Manage dependents
            </Button>
          </div>
        </div>
        <div className="quick-check-basics-grid">
          <div className="quick-check-stat">
            <span>Year</span>
            <strong>{input.taxYear}</strong>
          </div>
          <div className="quick-check-stat">
            <span>Filing Status</span>
            <strong>{FILING_STATUS_LABELS[filingStatus]}</strong>
          </div>
          <div className="quick-check-stat">
            <span>State</span>
            <strong>{currentState === "none" ? "Federal only" : currentState}</strong>
          </div>
          <div className="quick-check-stat">
            <span>Dependents</span>
            <strong>{dependentCount}</strong>
          </div>
        </div>
        {analysis.inferred.multiStateDetected && (
          <div className="quick-check-multistate">
            <Badge tone="accent">Detected states: {analysis.inferred.detectedStates.join(", ")}</Badge>
            <Button size="sm" variant="outline" onClick={() => onJumpToReview("review-section-multistate")}>
              Configure multi-state
            </Button>
          </div>
        )}
      </Card>

      <Card className="quick-check-card" data-testid="quick-check-radar">
        <div className="quick-check-head">
          <div>
            <h2>Clues &amp; Missing-Docs Radar</h2>
            <p className="quick-check-sub">Potential gaps detected from your documents and common tax categories.</p>
          </div>
          {waitingCount > 0 && (
            <span data-testid="radar-waiting-badge">
              <Badge tone="neutral">
                Waiting on {waitingCount} doc {waitingCount === 1 ? "category" : "categories"}
              </Badge>
            </span>
          )}
        </div>

        {analysis.clues.length > 0 && (
          <ul className="quick-check-clues">
            {analysis.clues.map((clue) => {
              const targetAnchor = clue.targetAnchor;
              return (
                <li key={clue.id} className="quick-check-clue">
                  <div className="quick-check-clue-body">
                    <div className="quick-check-clue-title">
                      <Badge tone={clue.severity === "high" ? "warning" : "accent"}>{clue.severity === "high" ? "High" : "Info"}</Badge>
                      <strong>{clue.title}</strong>
                      {clue.estimatedImpactCents !== undefined && clue.estimatedImpactCents > 0 && (
                        <Badge tone="neutral">Est. impact {formatUsd(clue.estimatedImpactCents)}</Badge>
                      )}
                    </div>
                    <p>{clue.detail}</p>
                  </div>
                  {targetAnchor?.startsWith("#review-") && (
                    <Button size="sm" variant="outline" onClick={() => onJumpToReview(targetAnchor.replace(/^#/, ""))}>
                      Review
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          aria-label="Add missing documents"
          onChange={(event) => {
            const picked = event.currentTarget.files ? Array.from(event.currentTarget.files) : [];
            event.currentTarget.value = "";
            if (picked.length > 0) {
              onAddMissingFiles(picked);
              setQueuedNotice(
                `Queued ${picked.length} file(s) to append — click Process in the upload bar above to add them to your return.`,
              );
            }
          }}
        />
        {(queuedNotice || (queuedFileCount ?? 0) > 0 || showProcessNow) && (
          <div className="quick-check-queued" role="status">
            {(queuedNotice || (queuedFileCount ?? 0) > 0) && (
              <p className="quick-check-sub" data-testid="radar-queued-notice">
                {queuedNotice ?? `Queued ${queuedFileCount} file(s) to append. Open 1. Documents or click Process below.`}
              </p>
            )}
            {showProcessNow && (
              <Button size="sm" variant="primary" data-testid="radar-process-now" onClick={onProcessNow}>
                Process queued files now
              </Button>
            )}
          </div>
        )}

        <div className="radar-grid">
          {radarItems.map((cat) => {
            const isDeferred = deferredCategories.has(cat.id);
            const isExpected = expectedSet.has(cat.id);
            return (
              <div
                key={cat.id}
                className={`radar-tile${cat.status === "present" ? " radar-tile-present" : isExpected ? " radar-tile-expected" : ""}`}
                data-testid={`radar-tile-${cat.id}`}
              >
                <div className="radar-tile-head">
                  <strong>{cat.label}</strong>
                  {cat.status === "present" ? (
                    <Badge tone="success">Imported ({cat.matchedCount})</Badge>
                  ) : (
                    <div className="radar-tile-badges">
                      {isExpected && <Badge tone="accent">Expected</Badge>}
                      {cat.priorYearHad && <Badge tone="warning">Had last year</Badge>}
                      {isDeferred && <Badge tone="neutral">Deferred</Badge>}
                    </div>
                  )}
                </div>
                {cat.status === "missing" && (
                  <>
                    <p className="radar-tile-examples">{cat.examples}</p>
                    <div className="radar-tile-actions">
                      <Button size="sm" variant="outline" onClick={() => fileInputRef.current?.click()}>
                        Drop file
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Remind me about ${cat.label}`}
                        aria-pressed={isDeferred}
                        onClick={() => toggleRemind(cat.id)}
                      >
                        Remind me
                      </Button>
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      <Card className="quick-check-card" data-testid="quick-check-opportunities">
        <div className="quick-check-head">
          <div>
            <h2>Worth Checking for Your Income</h2>
            <p className="quick-check-sub">Deduction and credit checks tailored to your AGI and tax year.</p>
          </div>
        </div>

        <div className="itemized-gap-bar" data-testid="quick-check-itemized-gap">
          <div className="itemized-gap-figures">
            <span>
              Standard deduction: <strong>{formatUsd(itemizedGap.standardDeductionCents)}</strong>
            </span>
            <span>
              Current itemized: <strong>{formatUsd(itemizedGap.currentItemizedCents)}</strong>
            </span>
          </div>
          <div className="itemized-gap-track" aria-hidden="true">
            <div className="itemized-gap-fill" style={{ width: `${itemizedRatioPct}%` }} />
          </div>
          <p className="itemized-gap-note">
            {itemizedGap.likelyItemizing
              ? "Your itemized deductions exceed the standard deduction"
              : (itemizedGap.note ??
                `You're ${formatUsd(itemizedGap.remainingToBeatStandardCents)} below the standard deduction — skip itemized unless mortgage, property/state taxes, and charity beat ${formatUsd(itemizedGap.standardDeductionCents)}`)}
          </p>
        </div>

        {visibleOpportunities.length > 0 && (
          <ul className="opportunity-list">
            {visibleOpportunities.map((opp) => (
              <li key={opp.id} className="opportunity-item" data-testid={`opportunity-item-${opp.id}`}>
                <div className="opportunity-body">
                  <div className="opportunity-title">
                    <strong>{opp.title}</strong>
                    <Badge tone={opp.status === "entered" ? "success" : "neutral"}>
                      {opp.status === "entered" ? "Entered" : "Available"}
                    </Badge>
                  </div>
                  <p>{opp.reason}</p>
                </div>
                <Button size="sm" variant="outline" onClick={() => onJumpToReview(opp.targetAnchor.replace(/^#/, ""))}>
                  Open
                </Button>
              </li>
            ))}
          </ul>
        )}

        {taxBreakGroups.length > 0 && (
          <div className="tax-breaks-section" data-testid="quick-check-tax-breaks">
            {taxBreakGroups.map((group) => (
              <div key={group.id} className="tax-breaks-group" data-testid={`quick-check-breaks-${group.id}`}>
                <p className="tax-breaks-group-label">{group.label}</p>
                <ul className="opportunity-list tax-break-list">
                  {group.breaks.map((brk) => {
                    const anchor = taxBreakReviewAnchor(brk, input.taxYear);
                    const scopeLabel = group.id === "obbb" ? "OBBB" : brk.scope === "federal" ? "Federal" : brk.scope;
                    return (
                      <li
                        key={brk.id}
                        className="opportunity-item tax-break-item"
                        data-testid={`tax-break-item-${brk.id}`}
                        data-break-id={brk.id}
                        data-break-scope={brk.scope}
                        data-benefit-cents={brk.maxPotentialBenefitCents ?? ""}
                      >
                        <div className="opportunity-body">
                          <div className="opportunity-title">
                            <strong>{brk.title}</strong>
                            <Badge tone="accent">{scopeLabel}</Badge>
                            <Badge tone={brk.maxPotentialBenefitCents !== null ? "success" : "neutral"}>
                              {brk.maxPotentialBenefitCents !== null
                                ? `Up to ${formatUsd(brk.maxPotentialBenefitCents)}`
                                : "Verify eligibility"}
                            </Badge>
                          </div>
                          <p>{brk.question}</p>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => onJumpToReview(anchor)}>
                          Open
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="quick-check-footer">
        <Button variant="primary" data-testid="quick-check-continue" onClick={onContinueToSheet}>
          Looks complete → 4. File
        </Button>
      </div>
    </section>
  );
}
