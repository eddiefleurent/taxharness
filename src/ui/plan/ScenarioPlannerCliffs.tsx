import type { ScenarioCliffEvaluation, ScenarioCliffId } from "../../tax/scenario-plan.js";
import { Badge, Button } from "../components/primitives.js";
import { formatCents } from "../shared/format-cents.js";

interface ScenarioPlannerCliffsProps {
  cliffs: readonly ScenarioCliffEvaluation[];
  includeAllCliffs: boolean;
  onToggleIncludeAll: (next: boolean) => void;
  activeScenarioLabel?: string | undefined;
}

type CliffGroupId = "ordinary" | "ltcg" | "niit" | "irmaa" | "salt" | "ctc" | "qbi" | "other";

interface CliffGroupMeta {
  id: CliffGroupId;
  title: string;
}

const CLIFF_GROUPS: readonly CliffGroupMeta[] = [
  { id: "ordinary", title: "Ordinary brackets" },
  { id: "ltcg", title: "LTCG brackets" },
  { id: "niit", title: "NIIT 3.8% surtax" },
  { id: "irmaa", title: "Medicare IRMAA" },
  { id: "salt", title: "SALT phaseout" },
  { id: "ctc", title: "Child Tax Credit" },
  { id: "qbi", title: "Section 199A QBI" },
  { id: "other", title: "Credits, OBBB & AMT" },
];

function cliffGroupIdFor(id: ScenarioCliffId): CliffGroupId {
  if (id.startsWith("ordinary_")) return "ordinary";
  if (id.startsWith("ltcg_")) return "ltcg";
  if (id === "niit_threshold") return "niit";
  if (id.startsWith("irmaa_")) return "irmaa";
  if (id === "salt_phaseout") return "salt";
  if (id === "ctc_phaseout") return "ctc";
  if (id === "qbi_threshold") return "qbi";
  return "other";
}

function progressPercent(cliff: ScenarioCliffEvaluation): number {
  if (cliff.thresholdCents <= 0) return cliff.active ? 100 : 0;
  const raw = Math.round((cliff.currentMetricCents / cliff.thresholdCents) * 100);
  return Math.max(0, Math.min(100, raw));
}

function cliffTone(cliff: ScenarioCliffEvaluation, pct: number): "triggered" | "resolved" | "active" | "near" | "safe" {
  if (cliff.triggeredByScenario) return "triggered";
  if (cliff.resolvedByScenario) return "resolved";
  if (cliff.active) return "active";
  if (pct >= 85) return "near";
  return "safe";
}

function cliffBadge(cliff: ScenarioCliffEvaluation): { label: string; tone: "danger" | "success" | "warning" | "accent" } {
  if (cliff.triggeredByScenario) return { label: "Triggered", tone: "danger" };
  if (cliff.resolvedByScenario) return { label: "Resolved", tone: "success" };
  if (cliff.active) return { label: "Active", tone: "warning" };
  return { label: "Headroom", tone: "accent" };
}

function headroomSummary(cliff: ScenarioCliffEvaluation): string {
  if (cliff.active) {
    return `${formatCents(Math.abs(cliff.distanceCents))} above threshold`;
  }
  if (cliff.additionalIncomeToTriggerCents !== null) {
    const probeText = `${formatCents(cliff.additionalIncomeToTriggerCents)} headroom`;
    if (cliff.additionalIncomeToTriggerCents !== cliff.distanceCents) {
      return `${probeText} (${formatCents(cliff.distanceCents)} below threshold)`;
    }
    return probeText;
  }
  return `${formatCents(cliff.distanceCents)} below threshold`;
}

export function ScenarioPlannerCliffs({ cliffs, includeAllCliffs, onToggleIncludeAll, activeScenarioLabel }: ScenarioPlannerCliffsProps) {
  const grouped = new Map<CliffGroupId, ScenarioCliffEvaluation[]>();
  for (const cliff of cliffs) {
    const groupId = cliffGroupIdFor(cliff.id);
    const list = grouped.get(groupId);
    if (list) list.push(cliff);
    else grouped.set(groupId, [cliff]);
  }
  const activeGroups = CLIFF_GROUPS.filter((group) => (grouped.get(group.id)?.length ?? 0) > 0);

  return (
    <section className="card planner-cliffs" data-testid="scenario-cliffs-section" aria-label="Tax-cliff headroom">
      <div className="planner-section-head">
        <div>
          <h2>Tax-Cliff Headroom</h2>
          <p className="planner-subtitle">
            {activeScenarioLabel
              ? `Showing thresholds and headroom for: ${activeScenarioLabel}`
              : "Showing thresholds and headroom for your current base return"}
          </p>
        </div>
        <Button
          size="sm"
          variant={includeAllCliffs ? "primary" : "outline"}
          aria-pressed={includeAllCliffs}
          data-testid="toggle-all-cliffs"
          onClick={() => onToggleIncludeAll(!includeAllCliffs)}
        >
          {includeAllCliffs ? "Showing all cliffs" : "Show all cliffs"}
        </Button>
      </div>

      {activeGroups.length === 0 ? (
        <p className="planner-empty">No tax-cliff thresholds apply to this return.</p>
      ) : (
        <div className="planner-cliff-groups">
          {activeGroups.map((group) => {
            const rows = grouped.get(group.id) ?? [];
            return (
              <div key={group.id} className="planner-cliff-group" data-testid={`cliff-group-${group.id}`}>
                <h3 className="planner-cliff-group-title">{group.title}</h3>
                <ul className="planner-cliff-list">
                  {rows.map((cliff) => {
                    const pct = progressPercent(cliff);
                    const tone = cliffTone(cliff, pct);
                    const badge = cliffBadge(cliff);
                    const maxValue = Math.max(1, cliff.thresholdCents);
                    const nowValue = Math.max(0, Math.min(maxValue, cliff.currentMetricCents));
                    return (
                      <li key={cliff.id} className={`planner-cliff-row is-${tone}`} data-testid="cliff-row" data-cliff-id={cliff.id}>
                        <div className="planner-cliff-head">
                          <span className="planner-cliff-label">{cliff.label}</span>
                          <Badge tone={badge.tone}>{badge.label}</Badge>
                        </div>
                        <div
                          className="planner-cliff-track"
                          role="progressbar"
                          aria-label={cliff.label}
                          aria-valuemin={0}
                          aria-valuemax={maxValue}
                          aria-valuenow={nowValue}
                        >
                          <div className={`planner-cliff-fill is-${tone}`} style={{ width: `${pct}%` }} />
                        </div>
                        <div className="planner-cliff-meta">
                          <span className="planner-mono">
                            {formatCents(cliff.currentMetricCents)} / {formatCents(cliff.thresholdCents)}
                          </span>
                          <span className="planner-mono planner-cliff-headroom" data-testid={`cliff-headroom-${cliff.id}`}>
                            {headroomSummary(cliff)}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
