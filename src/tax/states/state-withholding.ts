import { hasLotStateWithholding, lotFormName } from "../core/capital-lot-withholding.js";
import { miscOwner } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { FilingStateCode } from "./types.js";

type StateWithholdingFormKind = "w2" | "1099r" | "1099nec" | "1099misc" | "1099int" | "1099div" | "1099g" | "1099k" | "w2g" | "1099b";

interface StateWithholdingEntry {
  kind: StateWithholdingFormKind;
  index: number;
  additionalIndex?: number;
  state: string;
  owner: "primary" | "spouse";
  withheldCents: number;
  factKey: string;
  label: string;
  source: string;
  summary: string;
}

interface StateWithholdingDescriptor {
  kind: StateWithholdingFormKind;
  index: number;
  state?: string;
  owner: "primary" | "spouse";
  withheldCents: number;
  additionalStates?: readonly { state: string; withheldCents: number }[];
  keyPrefix: string;
  label: string;
  sourceBase: string;
  summary: string;
}

function isJointSpouse(input: TaxReturnInput): boolean {
  return input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
}

const normalizeOwner = (owner?: string): "primary" | "spouse" => (owner === "spouse" ? "spouse" : "primary");

export function enumerateStateWithholding(input: TaxReturnInput, code: string, owner?: "primary" | "spouse"): StateWithholdingEntry[] {
  const target = code.trim().toUpperCase();
  const jointReturn = isJointSpouse(input);
  const descriptors: StateWithholdingDescriptor[] = [
    ...input.w2s.map((w, index) => ({
      kind: "w2" as const,
      index,
      state: w.state,
      owner: w.owner,
      withheldCents: w.box17StateWithheldCents,
      additionalStates: w.additionalStates,
      keyPrefix: "w2",
      label: `W-2 #${index + 1}`,
      sourceBase: `input.w2s[${index}]`,
      summary: "box 17 state income tax withheld",
    })),
    ...input.form1099Rs.map((f, index) => ({
      kind: "1099r" as const,
      index,
      state: f.state,
      owner: f.owner ?? "primary",
      withheldCents: f.stateWithheldCents ?? 0,
      additionalStates: f.additionalStates,
      keyPrefix: "r",
      label: `1099-R #${index + 1}`,
      sourceBase: `input.form1099Rs[${index}]`,
      summary: "state tax withheld",
    })),
    ...input.form1099Necs.map((f, index) => ({
      kind: "1099nec" as const,
      index,
      state: f.state,
      owner: f.owner,
      withheldCents: f.stateWithheldCents ?? 0,
      additionalStates: f.additionalStates,
      keyPrefix: "nec",
      label: `1099-NEC #${index + 1}`,
      sourceBase: `input.form1099Necs[${index}]`,
      summary: "state tax withheld",
    })),
    ...input.form1099Miscs.map((f, index) => ({
      kind: "1099misc" as const,
      index,
      state: f.state,
      owner: miscOwner(f, input),
      withheldCents: f.stateWithheldCents ?? 0,
      additionalStates: f.additionalStates,
      keyPrefix: "misc",
      label: `1099-MISC #${index + 1}`,
      sourceBase: `input.form1099Miscs[${index}]`,
      summary: "state tax withheld",
    })),
    ...input.form1099Ints.map((f, index) => ({
      kind: "1099int" as const,
      index,
      state: f.state,
      owner: normalizeOwner(f.owner),
      withheldCents: f.box17StateWithholdingCents ?? 0,
      additionalStates: f.additionalStates,
      keyPrefix: "int",
      label: `1099-INT #${index + 1}`,
      sourceBase: `input.form1099Ints[${index}]`,
      summary: "box 17 state income tax withheld",
    })),
    ...input.form1099Divs.map((f, index) => ({
      kind: "1099div" as const,
      index,
      state: f.state,
      owner: normalizeOwner(f.owner),
      withheldCents: f.box16StateWithholdingCents ?? 0,
      additionalStates: f.additionalStates,
      keyPrefix: "div",
      label: `1099-DIV #${index + 1}`,
      sourceBase: `input.form1099Divs[${index}]`,
      summary: "box 16 state income tax withheld",
    })),
    ...input.form1099Gs.map((f, index) => ({
      kind: "1099g" as const,
      index,
      state: f.state,
      owner: f.owner,
      withheldCents: f.box11StateWithholdingCents,
      additionalStates: f.additionalStates,
      keyPrefix: "g",
      label: `1099-G #${index + 1}`,
      sourceBase: `input.form1099Gs[${index}]`,
      summary: "box 11 state income tax withheld",
    })),
    ...input.form1099Ks.map((f, index) => ({
      kind: "1099k" as const,
      index,
      state: f.state,
      owner: f.owner,
      withheldCents: f.box8StateWithholdingCents,
      additionalStates: f.additionalStates,
      keyPrefix: "k",
      label: `1099-K #${index + 1}`,
      sourceBase: `input.form1099Ks[${index}]`,
      summary: "box 8 state income tax withheld",
    })),
    ...input.formW2Gs.map((f, index) => ({
      kind: "w2g" as const,
      index,
      state: f.state,
      owner: f.owner,
      withheldCents: f.box15StateWithholdingCents,
      additionalStates: f.additionalStates,
      keyPrefix: "w2g",
      label: `W-2G #${index + 1}`,
      sourceBase: `input.formW2Gs[${index}]`,
      summary: "box 15 state income tax withheld",
    })),
    ...input.capitalLots.flatMap((lot, index) =>
      hasLotStateWithholding(lot)
        ? [
            {
              kind: "1099b" as const,
              index,
              state: lot.state,
              owner: normalizeOwner(lot.owner),
              withheldCents: lot.box16StateWithholdingCents ?? 0,
              additionalStates: lot.additionalStates,
              keyPrefix: "lot",
              label: `${lotFormName(lot)} lot #${index + 1}`,
              sourceBase: `input.capitalLots[${index}]`,
              summary: "box 16 state tax withheld",
            },
          ]
        : [],
    ),
  ];

  const entries: StateWithholdingEntry[] = [];
  for (const d of descriptors) {
    if (!jointReturn && d.owner === "spouse") continue;
    if (owner !== undefined && d.owner !== owner) continue;
    if ((d.state ?? "").trim().toUpperCase() === target) {
      entries.push({
        kind: d.kind,
        index: d.index,
        state: target,
        owner: d.owner,
        withheldCents: d.withheldCents,
        factKey: `${d.keyPrefix}.${d.index + 1}`,
        label: d.label,
        source: d.sourceBase,
        summary: d.summary,
      });
    }
    for (const [additionalIndex, extra] of (d.additionalStates ?? []).entries()) {
      if (extra.state.trim().toUpperCase() !== target) continue;
      entries.push({
        kind: d.kind,
        index: d.index,
        additionalIndex,
        state: target,
        owner: d.owner,
        withheldCents: extra.withheldCents,
        factKey: `${d.keyPrefix}.${d.index + 1}.add.${additionalIndex + 1}`,
        label: `${d.label} (${target})`,
        source: `${d.sourceBase}.additionalStates[${additionalIndex}]`,
        summary: `${d.summary} (additional state row)`,
      });
    }
  }
  return entries;
}

export function w2StateAmounts(input: TaxReturnInput, code: FilingStateCode, owner?: "primary" | "spouse"): number[] {
  return enumerateStateWithholding(input, code, owner)
    .filter((entry) => entry.kind === "w2")
    .map((entry) => entry.withheldCents);
}

export function w2LocalWithholdingForState(input: TaxReturnInput, code: FilingStateCode, { line }: LineMath): number {
  return line(
    sumSafeCents(
      input.w2s
        .filter((w2) => isJointSpouse(input) || w2.owner !== "spouse")
        .flatMap((w2) =>
          w2.localWithholdingRows?.length
            ? w2.localWithholdingRows.filter((row) => row.state.trim().toUpperCase() === code).map((row) => row.withheldCents)
            : w2.state.trim().toUpperCase() === code
              ? [w2.box19LocalWithheldCents ?? 0]
              : [],
        ),
    ),
  );
}

export function form1099StateWithholdingCents(input: TaxReturnInput, code: FilingStateCode, owner?: "primary" | "spouse"): number {
  return sumSafeCents(
    enumerateStateWithholding(input, code, owner)
      .filter((entry) => entry.kind !== "w2")
      .map((entry) => entry.withheldCents),
  );
}
