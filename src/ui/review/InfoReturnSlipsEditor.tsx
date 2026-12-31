import { useState } from "react";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { form1040NetBalanceCents } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { Button } from "../components/primitives.js";
import { fieldAnchorId, recordAnchorId } from "../shared/review-anchor-registry.js";
import { announceRows, EditorSection, type ImpactRow, ImpactTiles, keyedRows, ResultLine } from "./EditorKit.js";
import { isJoint, removeAt, replaceAt } from "./editor-patch.js";
import { MoneyInput, StateCodeInput, TextInput } from "./ReviewInputs.js";
import { CheckboxField, SelectField } from "./ReviewSelect.js";
import {
  DIV_SLIPS,
  E_SLIPS,
  G_SLIPS,
  INT_SLIPS,
  K_SLIPS,
  SA_SLIPS,
  type SlipConfig,
  type SlipOwner,
  SSA_SLIPS,
  W2G_SLIPS,
} from "./slip-configs.js";

interface EditorProps {
  input: TaxReturnInputDraft;
  result?: TaxCalculationResult | null | undefined;
  onChange: (next: TaxReturnInputDraft) => void;
}

function ownerOptions(joint: boolean): readonly { value: SlipOwner; label: string }[] {
  const people: { value: SlipOwner; label: string }[] = [
    { value: "primary", label: "Me" },
    { value: "spouse", label: "My spouse" },
  ];
  return joint ? [...people, { value: "joint", label: "Both of us" }] : people;
}

function ownerValue(value: string): SlipOwner {
  return value === "spouse" || value === "joint" ? value : "primary";
}

function SlipCard<T, F extends string>({
  config,
  input,
  onChange,
  item,
  index,
}: EditorProps & { config: SlipConfig<T, F>; item: T; index: number }) {
  const items = config.items(input);
  const label = `${config.noun} ${index + 1}${config.payerOf?.(item) ? `: ${config.payerOf(item)}` : ""}`;
  const update = (next: T) => onChange(config.write(input, replaceAt(items, index, next)));
  const values = config.moneyOf(item);
  const owner = config.ownerOf(item);
  const showOwner = isJoint(input) || owner === "spouse";
  return (
    <li id={recordAnchorId(config.group, index)} className="editor-card" tabIndex={-1} data-testid={`slip-${config.group}-${index}`}>
      <fieldset>
        <legend>{label}</legend>
        <div className="editor-grid">
          {config.payerLabel && config.setPayer && (
            <TextInput
              id={fieldAnchorId(config.group, index, "payer")}
              label={config.payerLabel}
              optional={config.payerLabel.endsWith("(optional)")}
              value={config.payerOf?.(item)}
              onChange={(text) => config.setPayer && update(config.setPayer(item, text))}
            />
          )}
          {showOwner && (
            <SelectField
              id={fieldAnchorId(config.group, index, "owner")}
              testId={`slip-${config.group}-${index}-owner`}
              label="Whose slip"
              value={owner ?? "primary"}
              options={ownerOptions(isJoint(input) && config.jointOwner)}
              onChange={(value) => update(config.setOwner(item, ownerValue(value)))}
            />
          )}
          {config.money.map(([field, fieldLabel]) => {
            const required = config.required.includes(field);
            return (
              <MoneyInput
                key={field}
                id={fieldAnchorId(config.group, index, field)}
                label={fieldLabel}
                optional={!required}
                signed={config.signed?.includes(field)}
                value={values[field]}
                onChange={(cents) => update(config.setMoney(item, field, cents ?? (required ? 0 : undefined)))}
              />
            );
          })}
          {config.stateCode && (
            <StateCodeInput
              id={fieldAnchorId(config.group, index, "state")}
              label="State (2-letter code)"
              value={config.stateCode.of(item)}
              onChange={(code) => config.stateCode && update(config.stateCode.set(item, code))}
            />
          )}
        </div>
        {config.flagLabel && config.flagOf && (
          <CheckboxField
            id={config.flagField ? fieldAnchorId(config.group, index, config.flagField) : undefined}
            label={config.flagLabel}
            checked={config.flagOf(item)}
            onChange={(on) => config.setFlag && update(config.setFlag(item, on))}
          />
        )}
        <div className="editor-actions">
          <Button
            size="sm"
            variant="ghost"
            data-testid={`slip-${config.group}-${index}-remove`}
            onClick={() => onChange(config.write(input, removeAt(items, index)))}
          >
            Remove {config.noun} {index + 1}
          </Button>
        </div>
      </fieldset>
    </li>
  );
}

function SlipGroup<T, F extends string>({ config, ...props }: EditorProps & { config: SlipConfig<T, F> }) {
  const { input, result, onChange } = props;
  const items = config.items(input);
  const rows = keyedRows(items, config.group, config.idOf);
  const [initiallyOpen] = useState(items.length > 0);
  const outcome = result ? config.outcome(result) : undefined;
  return (
    <EditorSection
      id={`slips-${config.group}`}
      title={`${config.title} · ${items.length}`}
      open={initiallyOpen}
      testId={`slips-${config.group}`}
    >
      <div id={`review-group-${config.group}`} className="editor-stack" tabIndex={-1}>
        {rows.length > 0 && (
          <ol className="editor-cards">
            {rows.map(({ item, index, key }) => (
              <SlipCard key={key} {...props} config={config} item={item} index={index} />
            ))}
          </ol>
        )}
        <div className="editor-actions">
          <Button
            size="sm"
            variant="outline"
            data-testid={`slip-${config.group}-add`}
            onClick={() => onChange(config.write(input, [...items, config.create(items.length)]))}
          >
            Add {config.noun}
          </Button>
        </div>
        {outcome && <ResultLine label={outcome.label} cents={outcome.cents} testId={`slip-${config.group}-result`} />}
      </div>
    </EditorSection>
  );
}

function slipImpact(result: TaxCalculationResult | null | undefined): ImpactRow[] | null {
  if (!result) return null;
  const federal = result.federal;
  const balanceCents = form1040NetBalanceCents(federal);
  return [
    { key: "total-income", label: "Total income", cents: federal.totalIncomeCents },
    { key: "agi", label: "Adjusted gross income", cents: federal.agiCents },
    { key: "withheld", label: "Federal tax withheld", cents: federal.totalWithheldCents },
    { key: "refund", label: balanceCents < 0 ? "Amount you owe" : "Refund", cents: Math.abs(balanceCents) },
  ];
}

export function InfoReturnSlipsEditor(props: EditorProps) {
  const impact = slipImpact(props.result);
  return (
    <section
      id="review-section-info-returns"
      className="editor-panel"
      tabIndex={-1}
      aria-labelledby="slips-editor-title"
      data-testid="slips-editor"
    >
      <h3 id="slips-editor-title">Interest, dividends and other slips</h3>
      {impact && <ImpactTiles rows={impact} testId="slips-impact" announce={announceRows(impact)} />}
      <SlipGroup config={INT_SLIPS} {...props} />
      <SlipGroup config={DIV_SLIPS} {...props} />
      <SlipGroup config={G_SLIPS} {...props} />
      <SlipGroup config={K_SLIPS} {...props} />
      <SlipGroup config={SA_SLIPS} {...props} />
      <SlipGroup config={E_SLIPS} {...props} />
      <SlipGroup config={SSA_SLIPS} {...props} />
      <SlipGroup config={W2G_SLIPS} {...props} />
    </section>
  );
}
