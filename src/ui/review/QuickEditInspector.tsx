import { z } from "zod";
import { parseReturnJson as decodeReturnJson } from "../../security/json-guard.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Button, Card } from "../components/primitives.js";
import { type JsonDraftController, useJsonDraft } from "../draft/use-json-draft.js";
import {
  COMBAT_PAY_ANCHOR,
  fieldAnchorId,
  JSON_BACKED_REVIEW_ANCHORS,
  MEDICAID_WAIVER_ANCHOR,
  recordAnchorId,
} from "../shared/review-anchor-registry.js";
import { UNREAD_PAGES_ANCHOR } from "../shared/review-targets.js";
import { AdvancedFormsEditor } from "./AdvancedFormsEditor.js";
import { BusinessRentalsEditor } from "./BusinessRentalsEditor.js";
import { DeductionsEditor } from "./DeductionsEditor.js";
import { setReturnField } from "./editor-patch.js";
import { InfoReturnSlipsEditor } from "./InfoReturnSlipsEditor.js";
import { MultiStateEditor } from "./MultiStateEditor.js";
import { MoneyInput, StateCodeInput, TextInput } from "./ReviewInputs.js";
import { ChoiceGroup, SelectField } from "./ReviewSelect.js";
import { resolveUnreadPage } from "./review-edits.js";
import { TaxBreaksEditor } from "./TaxBreaksEditor.js";
import { TechInvestorEditor } from "./TechInvestorEditor.js";

const DraftJsonSchema = z.custom<TaxReturnInputDraft>((value) => TaxReturnInputSchema.safeParse(value).success);

type W2Draft = NonNullable<TaxReturnInputDraft["w2s"]>[number];

type JsonApplyResult = { ok: true; input: TaxReturnInputDraft } | { ok: false; errors: readonly string[] };

export function parseReturnJson(text: string): JsonApplyResult {
  let raw: unknown;
  try {
    raw = decodeReturnJson(text);
  } catch (error) {
    return { ok: false, errors: [`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const checked = TaxReturnInputSchema.safeParse(raw);
  if (!checked.success) {
    return { ok: false, errors: checked.error.issues.slice(0, 8).map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`) };
  }
  return { ok: true, input: DraftJsonSchema.parse(raw) };
}

export function formatReturnJson(input: TaxReturnInputDraft): string {
  return JSON.stringify(input, null, 2);
}

function replaceW2(input: TaxReturnInputDraft, index: number, change: Partial<W2Draft>): TaxReturnInputDraft {
  const w2s = (input.w2s ?? []).map((w2, position) => (position === index ? { ...w2, ...change } : w2));
  return { ...input, w2s };
}

function newW2(count: number): W2Draft {
  return {
    id: `w2-quick-${count + 1}-${Date.now().toString(36)}`,
    owner: "primary",
    employer: "Employer",
    box1WagesCents: 0,
    box2FedWithheldCents: 0,
  };
}

function QuickW2Editor({ input, onChange }: { input: TaxReturnInputDraft; onChange: (next: TaxReturnInputDraft) => void }) {
  const w2s = input.w2s ?? [];
  return (
    <fieldset id="review-group-w2s" className="quick-edit-w2s" tabIndex={-1} data-testid="quick-edit-w2s">
      <legend>W-2 wages and withholding</legend>
      {w2s.length === 0 && <p className="field-hint">No W-2 records yet.</p>}
      {w2s.map((w2, index) => (
        <div key={w2.id} id={recordAnchorId("w2s", index)} className="quick-edit-row" tabIndex={-1} data-testid={`quick-edit-w2-${index}`}>
          <TextInput
            label={`W-2 ${index + 1} employer`}
            value={w2.employer}
            onChange={(employer) => onChange(replaceW2(input, index, { employer }))}
          />
          {w2.owner === "spouse" && (
            <SelectField
              id={fieldAnchorId("w2s", index, "owner")}
              testId={`quick-edit-w2-${index}-owner`}
              label="Whose W-2"
              value={w2.owner}
              options={[
                { value: "primary", label: "Me" },
                { value: "spouse", label: "My spouse" },
              ]}
              onChange={(value) =>
                onChange(replaceW2(input, index, { owner: value === "spouse" ? "spouse" : "primary", ownerUncertain: false }))
              }
            />
          )}
          <MoneyInput
            label="Box 1 wages"
            value={w2.box1WagesCents}
            onChange={(cents) => onChange(replaceW2(input, index, { box1WagesCents: cents ?? 0 }))}
          />
          <MoneyInput
            id={fieldAnchorId("w2s", index, "box2FedWithheldCents")}
            label="Box 2 federal income tax withheld"
            value={w2.box2FedWithheldCents}
            onChange={(cents) => onChange(replaceW2(input, index, { box2FedWithheldCents: cents ?? 0 }))}
          />
          <MoneyInput
            id={fieldAnchorId("w2s", index, "box3SsWagesCents")}
            optional
            label="Box 3 Social Security wages"
            value={w2.box3SsWagesCents}
            onChange={(cents) => onChange(replaceW2(input, index, { box3SsWagesCents: cents }))}
          />
          <StateCodeInput label="Box 15 state" value={w2.state} onChange={(state) => onChange(replaceW2(input, index, { state }))} />
          <MoneyInput
            id={fieldAnchorId("w2s", index, "box17StateWithheldCents")}
            label="Box 17 state tax withheld"
            value={w2.box17StateWithheldCents}
            onChange={(cents) => onChange(replaceW2(input, index, { box17StateWithheldCents: cents ?? 0 }))}
          />
          <Button size="sm" variant="ghost" onClick={() => onChange({ ...input, w2s: w2s.filter((_, position) => position !== index) })}>
            Remove W-2 {index + 1}
          </Button>
        </div>
      ))}
      <Button
        size="sm"
        variant="outline"
        data-testid="quick-edit-add-w2"
        onClick={() => onChange({ ...input, w2s: [...w2s, newW2(w2s.length)] })}
      >
        Add W-2
      </Button>
    </fieldset>
  );
}

function DependentsQuickAction({ input, onChange }: { input: TaxReturnInputDraft; onChange: (next: TaxReturnInputDraft) => void }) {
  const dependents = input.federalDependentCredits?.dependents;
  const medicaidValue =
    input.includeMedicaidWaiverInEarnedIncome === undefined ? undefined : input.includeMedicaidWaiverInEarnedIncome ? "yes" : "no";
  const combatPayValue =
    input.includeCombatPayInEarnedIncome === undefined ? undefined : input.includeCombatPayInEarnedIncome ? "yes" : "no";
  return (
    <section id="review-section-dependents" className="quick-edit-dependents" tabIndex={-1} data-testid="review-section-dependents">
      <h3>Federal dependents</h3>
      {dependents === undefined ? (
        <>
          <p className="field-hint">Dependent status is unconfirmed. Confirm there are none, or add dependents in the JSON below.</p>
          <Button
            size="sm"
            variant="outline"
            onClick={() => onChange({ ...input, federalDependentCredits: { ...input.federalDependentCredits, dependents: [] } })}
          >
            Confirm no federal dependents
          </Button>
        </>
      ) : (
        <p className="field-hint">
          {dependents.length === 0 ? "No federal dependents confirmed." : `${dependents.length} federal dependent(s) on this return.`}
        </p>
      )}
      <ChoiceGroup
        id={MEDICAID_WAIVER_ANCHOR}
        legend="Include nontaxable Medicaid waiver payments in earned income?"
        value={medicaidValue}
        testId="federal-election-medicaid-waiver"
        options={[
          { value: "yes", label: "Yes, include" },
          { value: "no", label: "No, exclude" },
        ]}
        onChange={(choice) => onChange(setReturnField(input, "includeMedicaidWaiverInEarnedIncome", choice === "yes"))}
      />
      <ChoiceGroup
        id={COMBAT_PAY_ANCHOR}
        legend="Include nontaxable combat pay (W-2 Box 12 Code Q) in earned income?"
        value={combatPayValue}
        testId="federal-election-combat-pay"
        options={[
          { value: "yes", label: "Yes, include" },
          { value: "no", label: "No, exclude" },
        ]}
        onChange={(choice) => onChange(setReturnField(input, "includeCombatPayInEarnedIncome", choice === "yes"))}
      />
    </section>
  );
}

function UnreadPagesSection({ input, onChange }: { input: TaxReturnInputDraft; onChange: (next: TaxReturnInputDraft) => void }) {
  const unreadPages = input.unreadPages ?? [];
  return (
    <section id={UNREAD_PAGES_ANCHOR} className="quick-edit-unread-pages" tabIndex={-1} data-testid="review-unread-pages">
      <h3>Unread or unverified document pages</h3>
      {unreadPages.length === 0 ? (
        <p className="field-hint">No unread pages remain on this return.</p>
      ) : (
        <ul>
          {unreadPages.map((page, index) => (
            <li key={`${page.document}-${page.page}-${page.reason}`}>
              <span>
                Document {page.document}, page {page.page} ({page.reason})
              </span>
              <Button
                size="sm"
                variant="outline"
                data-testid={`resolve-unread-page-${index}`}
                onClick={() => onChange(resolveUnreadPage(input, index))}
              >
                Mark page reviewed
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const JSON_BACKED_RECORD_COLLECTIONS = ["form1099Rs", "form1099Necs", "form1099Miscs", "capitalLots"] as const;

function jsonBackedRecordAnchors(input: TaxReturnInputDraft): string[] {
  const out: string[] = [];
  for (const key of JSON_BACKED_RECORD_COLLECTIONS) {
    const items = input[key];
    if (!Array.isArray(items)) continue;
    for (let i = 0; i < items.length; i += 1) {
      out.push(`review-record-${key}-${i}`);
      if (key === "capitalLots") out.push(fieldAnchorId(key, i, "owner"));
    }
  }
  return out;
}

function JsonInspector({
  input,
  onChange,
  jsonDraft,
}: {
  input: TaxReturnInputDraft;
  onChange: (next: TaxReturnInputDraft) => void;
  jsonDraft?: JsonDraftController | undefined;
}) {
  const localDraft = useJsonDraft(jsonDraft ? null : input, 0, onChange);
  const draft = jsonDraft ?? localDraft;
  const recordAnchors = jsonBackedRecordAnchors(input);

  function apply() {
    const parsed = parseReturnJson(draft.text);
    if (!parsed.ok) {
      draft.setErrors(parsed.errors);
      return;
    }
    draft.commit(parsed.input);
  }

  const describedBy = [draft.hasConflict ? "json-inspector-conflict" : "", draft.errors.length > 0 ? "json-inspector-errors" : ""]
    .filter(Boolean)
    .join(" ");

  return (
    <section
      id="json-inspector"
      className="json-inspector"
      aria-labelledby="json-inspector-title"
      tabIndex={-1}
      data-testid="json-inspector"
    >
      <div className="visually-hidden" aria-hidden="true">
        {JSON_BACKED_REVIEW_ANCHORS.map((anchor) => (
          <span key={anchor} id={anchor} data-focus-target="json-inspector-text" />
        ))}
        {recordAnchors.map((anchor) => (
          <span key={anchor} id={anchor} data-focus-target="json-inspector-text" />
        ))}
      </div>
      <div className="json-inspector-header">
        <h3 id="json-inspector-title">Raw TaxReturnInput JSON</h3>
        {draft.dirty && (
          <span
            className={draft.hasConflict ? "json-inspector-status json-inspector-status-conflict" : "json-inspector-status"}
            data-testid="json-inspector-status"
          >
            {draft.hasConflict ? "Unapplied draft · Out of sync" : "Unapplied draft"}
          </span>
        )}
      </div>
      <p className="field-hint">Every amount is integer cents. Applying validates the full return schema before recalculating.</p>
      {draft.hasConflict && (
        <div
          id="json-inspector-conflict"
          className="alert alert-warning json-inspector-conflict"
          role="alert"
          data-testid="json-inspector-conflict"
        >
          <div className="alert-body">
            <p className="alert-title">Return changed while you were editing JSON</p>
            <p className="json-inspector-conflict-detail">
              {draft.changedFields.length > 0
                ? `Updated outside this editor: ${draft.changedFields.join(", ")}. Reload latest JSON to keep external updates, or overwrite with your draft.`
                : "The return was updated outside this editor. Reload latest JSON to keep external updates, or overwrite with your draft."}
            </p>
          </div>
        </div>
      )}
      <label className="visually-hidden" htmlFor="json-inspector-text">
        TaxReturnInput JSON
      </label>
      <textarea
        id="json-inspector-text"
        className={draft.hasConflict ? "json-inspector-text json-inspector-text-conflict" : "json-inspector-text"}
        data-testid="json-inspector-text"
        spellCheck={false}
        rows={18}
        value={draft.text}
        aria-invalid={draft.errors.length > 0}
        aria-describedby={describedBy || undefined}
        onChange={(event) => draft.updateText(event.target.value)}
      />
      {draft.errors.length > 0 && (
        <ul id="json-inspector-errors" className="field-error" role="alert" data-testid="json-inspector-errors">
          {draft.errors.map((error) => (
            <li key={error}>{error}</li>
          ))}
        </ul>
      )}
      <div className="json-inspector-actions">
        {draft.hasConflict ? (
          <>
            <Button variant="primary" size="sm" data-testid="json-inspector-reload" onClick={draft.reloadLatest}>
              Reload latest JSON
            </Button>
            <Button variant="outline" size="sm" className="json-inspector-overwrite" data-testid="json-inspector-overwrite" onClick={apply}>
              Overwrite with my JSON
            </Button>
            <Button variant="ghost" size="sm" data-testid="json-inspector-discard" onClick={draft.discard}>
              Discard changes
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" size="sm" disabled={!draft.dirty} data-testid="json-inspector-apply" onClick={apply}>
              Apply JSON
            </Button>
            <Button variant="outline" size="sm" disabled={!draft.dirty} data-testid="json-inspector-discard" onClick={draft.discard}>
              Discard changes
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

export interface QuickEditInspectorProps {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null | undefined;
  onChange: (next: TaxReturnInputDraft) => void;
  jsonDraft?: JsonDraftController | undefined;
}

export function QuickEditInspector({ input, result, onChange, jsonDraft }: QuickEditInspectorProps) {
  return (
    <Card className="quick-edit-inspector" data-testid="quick-edit-inspector">
      <div className="review-intro">
        <h2>Quick edit &amp; JSON inspector</h2>
        <p>
          Fix a typo in W-2 figures, edit interest, dividend and other slips, confirm dependents, set up multi-state residency, enter
          deductions, businesses and rentals, tax breaks and credits, or view and edit the full return as JSON. Use the local MCP tools for
          larger changes.
        </p>
      </div>
      <QuickW2Editor input={input} onChange={onChange} />
      <UnreadPagesSection input={input} onChange={onChange} />
      <DependentsQuickAction input={input} onChange={onChange} />
      <InfoReturnSlipsEditor input={input} result={result} onChange={onChange} />
      <MultiStateEditor input={input} result={result} onChange={onChange} />
      <DeductionsEditor input={input} result={result} onChange={onChange} />
      <BusinessRentalsEditor input={input} result={result} onChange={onChange} />
      <TaxBreaksEditor input={input} result={result} onChange={onChange} />
      <AdvancedFormsEditor input={input} result={result} onChange={onChange} />
      <TechInvestorEditor input={input} result={result} onChange={onChange} />
      <JsonInspector input={input} onChange={onChange} jsonDraft={jsonDraft} />
    </Card>
  );
}
