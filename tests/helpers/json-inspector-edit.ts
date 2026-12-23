import { act } from "react";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { formatReturnJson, parseReturnJson } from "../../src/ui/review/QuickEditInspector.js";
import { actUntil } from "./act-settle.js";

function valueSetter(element: object): ((value: string) => void) | undefined {
  for (let proto: object | null = Object.getPrototypeOf(element); proto !== null; proto = Object.getPrototypeOf(proto)) {
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) return setter;
  }
  return undefined;
}

export async function editReturnViaJsonInspector(
  container: Element,
  edit: (input: TaxReturnInputDraft) => TaxReturnInputDraft,
): Promise<void> {
  const textarea = await actUntil(() => container.querySelector<HTMLTextAreaElement>('[data-testid="json-inspector-text"]'), 10_000);
  const current = parseReturnJson(textarea.value);
  if (!current.ok) throw new Error(`JSON inspector shows an invalid return: ${current.errors.join("; ")}`);
  await act(async () => {
    valueSetter(textarea)?.call(textarea, formatReturnJson(edit(current.input)));
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const apply = container.querySelector<HTMLButtonElement>('[data-testid="json-inspector-apply"]');
  if (!apply || apply.disabled) throw new Error("JSON inspector apply button is unavailable");
  await act(async () => apply.click());
  const errors = container.querySelector('[data-testid="json-inspector-errors"]');
  if (errors) throw new Error(`JSON inspector rejected the edit: ${errors.textContent ?? ""}`);
}

export function confirmNoFederalDependents(input: TaxReturnInputDraft): TaxReturnInputDraft {
  return { ...input, federalDependentCredits: { ...input.federalDependentCredits, dependents: [] } };
}
