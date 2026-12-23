import type { Window } from "happy-dom";
import { createElement, useState } from "react";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { EFileGuide } from "../../src/ui/review/EFileGuide.js";
import { InfoReturnSlipsEditor } from "../../src/ui/review/InfoReturnSlipsEditor.js";
import { fieldAnchorId } from "../../src/ui/shared/review-anchor-registry.js";
import { mountDom, must, settleUntil, setValue } from "../helpers/ui-workspace-ux-e2e-helpers.js";

const OPTIONS = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" } as const;

const SEED: TaxReturnInputDraft = {
  ...OPTIONS,
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
  form1099Ints: [
    { id: "i1", payer: "Synthetic Bank", box1InterestCents: 1_000_00, box4FedWithheldCents: 12_00, state: "PA" },
    { id: "i2", payer: "Second Bank", box1InterestCents: 5_00, box2EarlyWithdrawalPenaltyCents: 1_23 },
  ],
  form1099Divs: [
    {
      id: "d1",
      payer: "Synthetic Fund",
      box1aOrdinaryDividendsCents: 2_000_00,
      box1bQualifiedDividendsCents: 1_500_00,
      box2aCapitalGainDistCents: 900_00,
      section199aDividendsCents: 40_00,
      additionalStates: [{ state: "NJ", withheldCents: 3_00 }],
    },
  ],
};

const BOXES = [
  { list: "form1099Ints", field: "box2EarlyWithdrawalPenaltyCents", typed: "45.67", cents: 45_67 },
  { list: "form1099Divs", field: "box2bUnrecap1250GainCents", typed: "120.05", cents: 120_05 },
  { list: "form1099Divs", field: "box2dCollectiblesGainCents", typed: "80.10", cents: 80_10 },
  { list: "form1099Divs", field: "box3NondividendDistributionsCents", typed: "1,310.99", cents: 1_310_99 },
] as const;

async function openEditor(initial: TaxReturnInputDraft, existing?: Window) {
  let current = initial;
  function Host() {
    const [input, setInput] = useState(initial);
    return createElement(InfoReturnSlipsEditor, {
      input,
      onChange: (next: TaxReturnInputDraft) => {
        current = next;
        setInput(next);
      },
    });
  }
  const dom = await mountDom(createElement(Host), existing);
  const box = (list: "form1099Ints" | "form1099Divs", field: string) =>
    must(dom.container.querySelector<HTMLInputElement>(`[id="${fieldAnchorId(list, 0, field)}"]`), `${list} ${field}`);
  return { dom, box, latest: () => current };
}

function firstSlipWith(input: TaxReturnInputDraft, list: "form1099Ints" | "form1099Divs", patch: Record<string, number>) {
  const [first, ...rest] = input[list] ?? [];
  return { ...input, [list]: [{ ...first, ...patch }, ...rest] };
}

describe("slip editor box round trip", () => {
  it.each(BOXES)("edits, reloads and clears $list $field without touching any other field", async ({ list, field, typed, cents }) => {
    const first = await openEditor(SEED);
    expect(first.box(list, field).value).toBe("");
    await setValue(first.box(list, field), typed);
    const edited = firstSlipWith(SEED, list, { [field]: cents });
    await settleUntil(() => first.latest() !== SEED);
    expect(first.latest()).toEqual(edited);

    const storage = first.dom.win.localStorage;
    saveDraft({ taxInput: first.latest(), options: OPTIONS, confirmations: {}, importWarnings: [] }, storage);
    const reloaded = must(loadDraft(storage, null)?.taxInput, "reloaded draft");
    const second = await openEditor(reloaded, first.dom.win);
    expect(Number(second.box(list, field).value.replaceAll(",", ""))).toBe(cents / 100);

    await setValue(second.box(list, field), "");
    await settleUntil(() => second.latest() !== reloaded);
    expect(second.latest()).toEqual(SEED);
    expect(second.latest()[list]?.[0]).not.toHaveProperty(field);
  });

  it("says box 3 is not in the calculation, and entering it moves no federal amount", async () => {
    const { dom, box } = await openEditor(SEED);
    const label = must(dom.container.querySelector(`label[for="${box("form1099Divs", "box3NondividendDistributionsCents").id}"]`), "label");
    expect(label.textContent).toContain("not in the calculation yet");
    const withBox3 = calculateReturn(firstSlipWith(SEED, "form1099Divs", { box3NondividendDistributionsCents: 5_000_00 }));
    expect(withBox3.federal).toEqual(calculateReturn(SEED).federal);
  });

  it("names the added boxes in the provider steps", async () => {
    const dom = await mountDom(createElement(EFileGuide, { input: SEED, result: calculateReturn(SEED) }));
    const text = dom.container.textContent ?? "";
    expect(text).toContain("1099-INT Box 1, 2, 3, and 8");
    expect(text).toContain("1099-DIV Box 1a, 1b, 2a, 2b, 2d, 3, and 7");
    expect(text).toContain("leave out 1099-DIV Box 3");
  });
});
