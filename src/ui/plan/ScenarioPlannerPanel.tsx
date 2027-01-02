import { useEffect, useId, useMemo, useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { planTaxScenarios, type ScenarioPlanResult } from "../../tax/scenario-plan.js";
import { loadStateModule } from "../../tax/states/client.js";
import { Alert, Button } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";
import { AmountControl, formatBps, ScenarioCard, SelectControl } from "./ScenarioPlannerCards.js";
import { ScenarioPlannerCliffs } from "./ScenarioPlannerCliffs.js";
import {
  ACCOUNT_OPTIONS,
  buildPlannerScenarios,
  COVERAGE_OPTIONS,
  defaultPlannerDraft,
  LOT_OWNER_OPTIONS,
  missingStateModules,
  OWNER_OPTIONS,
  type PlannerDraftState,
  TERM_OPTIONS,
} from "./scenario-planner-model.js";
import "./scenario-planner.css";

export { buildPlannerScenarios, defaultPlannerDraft, type PlannerDraftState };

export interface ScenarioPlannerPanelProps {
  input: TaxReturnInputDraft;
  initialScenarios?: Partial<PlannerDraftState> | undefined;
  defaultIncludeAllCliffs?: boolean | undefined;
}

function incrementTick(tick: number): number {
  return tick + 1;
}

export function ScenarioPlannerPanel({ input, initialScenarios, defaultIncludeAllCliffs = false }: ScenarioPlannerPanelProps) {
  const idBase = useId();
  const [draft, setDraft] = useState<PlannerDraftState>(() => defaultPlannerDraft(input, initialScenarios));
  const [includeAllCliffs, setIncludeAllCliffs] = useState(defaultIncludeAllCliffs);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null);
  const [stateLoadTick, setStateLoadTick] = useState(0);
  const [stateLoadError, setStateLoadError] = useState<string | null>(null);

  const missingStates = useMemo(() => {
    void stateLoadTick;
    return missingStateModules(input);
  }, [input, stateLoadTick]);

  useEffect(() => {
    if (missingStates.length === 0) return;
    let cancelled = false;
    setStateLoadError(null);
    void Promise.all(missingStates.map((code) => loadStateModule(code)))
      .then(() => {
        if (!cancelled) setStateLoadTick(incrementTick);
      })
      .catch((err: unknown) => {
        if (!cancelled) setStateLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [missingStates]);

  const specs = useMemo(() => buildPlannerScenarios(input, draft), [input, draft]);
  const evaluation = useMemo<{ ok: true; plan: ScenarioPlanResult } | { ok: false; error: string } | null>(() => {
    if (missingStates.length > 0) return null;
    try {
      return { ok: true, plan: planTaxScenarios(input, specs, { includeAllCliffs }) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }, [input, specs, includeAllCliffs, missingStates]);

  if (stateLoadError) {
    return (
      <Alert tone="danger" title="Could not load state tax module">
        <p>{stateLoadError}</p>
      </Alert>
    );
  }
  if (!evaluation) {
    return (
      <div className="card" role="status" aria-live="polite" data-testid="scenario-planner-loading">
        <p>Loading {missingStates.join(", ")} tax rules for scenario planning…</p>
      </div>
    );
  }
  if (!evaluation.ok) {
    return (
      <Alert tone="warning" title="Fix return inputs before running scenarios">
        <p>{evaluation.error}</p>
      </Alert>
    );
  }

  const { plan } = evaluation;
  const byId = new Map(plan.scenarios.map((s) => [s.id, s]));
  const isJoint = input.filingStatus === "mfj";
  const showStates = plan.base.states.length > 0 || plan.scenarios.some((s) => s.stateTaxCents !== 0 || s.stateTaxDeltaCents !== 0);
  const selectedOutcome = selectedScenarioId ? byId.get(selectedScenarioId) : undefined;
  const activeCliffs = selectedOutcome ? selectedOutcome.cliffs : plan.base.cliffs;
  const toggleSelect = (id: string) => setSelectedScenarioId((prev) => (prev === id ? null : id));

  return (
    <div className="planner-root" data-testid="scenario-planner-panel">
      <section className="card planner-baseline" data-testid="scenario-baseline-summary">
        <div className="planner-section-head">
          <div>
            <h2>Scenario Planner · {plan.taxYear}</h2>
            <p className="planner-subtitle">
              Deterministic what-if comparisons computed locally by the TaxHarness engine ({plan.filingStatus.toUpperCase()},{" "}
              {plan.base.deductionUsed} deduction).
            </p>
          </div>
          <Button size="sm" variant={selectedScenarioId === null ? "primary" : "outline"} onClick={() => setSelectedScenarioId(null)}>
            Base return cliffs
          </Button>
        </div>
        <dl className="planner-baseline-grid">
          <div>
            <dt>Base AGI</dt>
            <dd className="planner-mono" data-testid="base-agi">
              {formatCents(plan.base.agiCents)}
            </dd>
          </div>
          <div>
            <dt>Taxable income</dt>
            <dd className="planner-mono" data-testid="base-taxable-income">
              {formatCents(plan.base.taxableIncomeCents)}
            </dd>
          </div>
          <div>
            <dt>Federal tax</dt>
            <dd className="planner-mono" data-testid="base-federal-tax">
              {formatCents(plan.base.federalTaxCents)}
            </dd>
          </div>
          {showStates && (
            <div>
              <dt>State tax</dt>
              <dd className="planner-mono" data-testid="base-state-tax">
                {formatCents(plan.base.stateTaxCents)}
              </dd>
            </div>
          )}
          <div>
            <dt>Net tax</dt>
            <dd className="planner-mono" data-testid="base-net-tax">
              {formatCents(plan.base.netTaxCents)}
            </dd>
          </div>
          <div>
            <dt>Effective rate</dt>
            <dd className="planner-mono" data-testid="base-effective-rate">
              {formatBps(plan.base.effectiveRateBps)}
            </dd>
          </div>
        </dl>
      </section>

      <div className="planner-grid">
        <ScenarioCard
          testId="scenario-card-roth"
          title="Roth conversion"
          description="Convert traditional IRA funds to Roth and check marginal bracket, NIIT, and IRMAA impact."
          outcome={byId.get("roth")}
          showStates={showStates}
          selected={selectedScenarioId === "roth"}
          onInspectCliffs={() => toggleSelect("roth")}
          controls={
            <>
              <AmountControl
                id={`${idBase}-roth-amount`}
                label="Conversion amount"
                valueCents={draft.rothAmountCents}
                presets={[0, 500_000, 1_000_000, 2_500_000, 5_000_000]}
                onChange={(rothAmountCents) => setDraft((prev) => ({ ...prev, rothAmountCents }))}
              />
              {isJoint && (
                <SelectControl
                  id={`${idBase}-roth-owner`}
                  label="Owner"
                  value={draft.rothOwner}
                  options={OWNER_OPTIONS}
                  onChange={(rothOwner) => setDraft((prev) => ({ ...prev, rothOwner }))}
                />
              )}
            </>
          }
        />

        <ScenarioCard
          testId="scenario-card-retirement"
          title="401(k) / Traditional IRA"
          description="Model pre-tax retirement deferrals or deductible traditional IRA contributions."
          outcome={byId.get("retirement")}
          showStates={showStates}
          selected={selectedScenarioId === "retirement"}
          onInspectCliffs={() => toggleSelect("retirement")}
          controls={
            <>
              <AmountControl
                id={`${idBase}-retirement-amount`}
                label="Contribution amount"
                valueCents={draft.retirementAmountCents}
                presets={[0, 300_000, 700_000, 1_000_000, 2_350_000]}
                onChange={(retirementAmountCents) => setDraft((prev) => ({ ...prev, retirementAmountCents }))}
              />
              <div className="planner-select-row">
                <SelectControl
                  id={`${idBase}-retirement-type`}
                  label="Account"
                  value={draft.retirementAccountType}
                  options={ACCOUNT_OPTIONS}
                  onChange={(retirementAccountType) => setDraft((prev) => ({ ...prev, retirementAccountType }))}
                />
                {isJoint && (
                  <SelectControl
                    id={`${idBase}-retirement-owner`}
                    label="Owner"
                    value={draft.retirementOwner}
                    options={OWNER_OPTIONS}
                    onChange={(retirementOwner) => setDraft((prev) => ({ ...prev, retirementOwner }))}
                  />
                )}
              </div>
            </>
          }
        />

        <ScenarioCard
          testId="scenario-card-hsa"
          title="HSA contribution"
          description="Estimate above-the-line tax savings from direct Health Savings Account contributions."
          outcome={byId.get("hsa")}
          showStates={showStates}
          selected={selectedScenarioId === "hsa"}
          onInspectCliffs={() => toggleSelect("hsa")}
          controls={
            <>
              <AmountControl
                id={`${idBase}-hsa-amount`}
                label="HSA contribution"
                valueCents={draft.hsaAmountCents}
                presets={[0, 100_000, 430_000, 855_000]}
                onChange={(hsaAmountCents) => setDraft((prev) => ({ ...prev, hsaAmountCents }))}
              />
              <div className="planner-select-row">
                <SelectControl
                  id={`${idBase}-hsa-coverage`}
                  label="HDHP coverage"
                  value={draft.hsaCoverage}
                  options={COVERAGE_OPTIONS}
                  onChange={(hsaCoverage) => setDraft((prev) => ({ ...prev, hsaCoverage }))}
                />
                {isJoint && (
                  <SelectControl
                    id={`${idBase}-hsa-owner`}
                    label="Owner"
                    value={draft.hsaOwner}
                    options={OWNER_OPTIONS}
                    onChange={(hsaOwner) => setDraft((prev) => ({ ...prev, hsaOwner }))}
                  />
                )}
              </div>
            </>
          }
        />

        <ScenarioCard
          testId="scenario-card-capgain"
          title="Capital-gain harvesting"
          description="Harvest long-term or short-term gains (positive) or realize capital losses (negative)."
          outcome={byId.get("capgain")}
          showStates={showStates}
          selected={selectedScenarioId === "capgain"}
          onInspectCliffs={() => toggleSelect("capgain")}
          controls={
            <>
              <AmountControl
                id={`${idBase}-capgain-amount`}
                label="Gain / loss amount"
                valueCents={draft.capGainAmountCents}
                presets={[-300_000, 0, 500_000, 1_000_000, 2_500_000]}
                allowNegative
                onChange={(capGainAmountCents) => setDraft((prev) => ({ ...prev, capGainAmountCents }))}
              />
              <div className="planner-select-row">
                <SelectControl
                  id={`${idBase}-capgain-term`}
                  label="Holding period"
                  value={draft.capGainTerm}
                  options={TERM_OPTIONS}
                  onChange={(capGainTerm) => setDraft((prev) => ({ ...prev, capGainTerm }))}
                />
                {isJoint && (
                  <SelectControl
                    id={`${idBase}-capgain-owner`}
                    label="Lot owner"
                    value={draft.capGainOwner}
                    options={LOT_OWNER_OPTIONS}
                    onChange={(capGainOwner) => setDraft((prev) => ({ ...prev, capGainOwner }))}
                  />
                )}
              </div>
            </>
          }
        />

        <ScenarioCard
          testId="scenario-card-charity"
          title="Charitable gift"
          description="Model additional cash charitable contributions across itemized and non-itemizer deductions."
          outcome={byId.get("charity")}
          showStates={showStates}
          selected={selectedScenarioId === "charity"}
          onInspectCliffs={() => toggleSelect("charity")}
          controls={
            <AmountControl
              id={`${idBase}-charity-amount`}
              label="Cash gift amount"
              valueCents={draft.charityAmountCents}
              presets={[0, 100_000, 500_000, 1_000_000, 2_500_000]}
              onChange={(charityAmountCents) => setDraft((prev) => ({ ...prev, charityAmountCents }))}
            />
          }
        />

        <ScenarioCard
          testId="scenario-card-filing-status"
          title="MFJ vs. MFS comparison"
          description="Compare Married Filing Jointly against coordinated Married Filing Separately household totals."
          outcome={byId.get("filing_status")}
          showStates={showStates}
          selected={selectedScenarioId === "filing_status"}
          onInspectCliffs={() => toggleSelect("filing_status")}
        />
      </div>

      <ScenarioPlannerCliffs
        cliffs={activeCliffs}
        includeAllCliffs={includeAllCliffs}
        onToggleIncludeAll={setIncludeAllCliffs}
        activeScenarioLabel={selectedOutcome?.label}
      />
    </div>
  );
}
