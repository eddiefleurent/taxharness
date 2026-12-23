import type { Window } from "happy-dom";
import { act, createElement } from "react";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { InfoReturnSlipsEditor } from "../../src/ui/review/InfoReturnSlipsEditor.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";
import { click, type DomSession, has, mountDom, must, q, setValue } from "../helpers/ui-workspace-ux-e2e-helpers.js";

const W2 = {
  id: "w1",
  owner: "primary",
  employer: "Synthetic Employer",
  box1WagesCents: 150_000_00,
  box2FedWithheldCents: 5_000_00,
  box5MedicareWagesCents: 150_000_00,
} as const;

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [W2],
};

const WITH_TIPS: TaxReturnInputDraft = { ...BASE, w2s: [{ ...W2, box7SocialSecurityTipsCents: 4_321_00 }] };

const UNDERPAID: TaxReturnInputDraft = {
  ...BASE,
  form2210: {
    priorYearTaxCents: 20_000_00,
    priorYearAgiCents: 120_000_00,
    penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" },
  },
};

const byId = (id: string) => `[data-testid="${id}"]`;
const mark = (line: string) => `input[aria-label="Mark ${line} as entered"]`;
const MEDICARE = mark("W-2 #1 (primary) Box 5 Medicare wages");
const TIPS = mark("W-2 #1 (primary) Box 7 Social security tips");
const ESTIMATED = mark("Form 1040 line 26 Estimated tax payments");

async function openFilingTab(input: TaxReturnInputDraft, existing?: Window): Promise<DomSession> {
  return mountDom(createElement(TransferSheetTable, { input, result: calculateReturn(input) }), existing);
}

async function openRunner(input: TaxReturnInputDraft, provider: string, existing?: Window): Promise<DomSession> {
  const dom = await openFilingTab(input, existing);
  await click(q(dom, byId("sheet-view-runner")));
  await click(q(dom, byId(`runner-provider-${provider}`)));
  return dom;
}

async function leave(dom: DomSession): Promise<Window> {
  await act(async () => dom.root.render(null));
  return dom.win;
}

describe("filing runner after the return changes", () => {
  it("says when an entered line has left the return, until the user has corrected the provider", async () => {
    const first = await openRunner(WITH_TIPS, "freetaxusa");
    await click(q(first, MEDICARE));
    await click(q(first, TIPS));
    expect(has(first, byId("runner-removed"))).toBe(false);
    const win = await leave(first);

    const corrected = await openFilingTab(BASE, win);
    expect(has(corrected, TIPS)).toBe(false);
    expect(q(corrected, byId("runner-removed")).textContent).toBe(
      "1 line you entered was removed or replaced in this checklist. Correct FreeTaxUSA to match.",
    );
    await click(q(corrected, byId("runner-removed-done")));
    expect(has(corrected, byId("runner-removed"))).toBe(false);
    expect(q<HTMLInputElement>(corrected, MEDICARE).checked).toBe(true);
    await leave(corrected);

    const restored = await openFilingTab(WITH_TIPS, win);
    expect(q<HTMLInputElement>(restored, TIPS).checked).toBe(false);
    expect(q<HTMLInputElement>(restored, MEDICARE).checked).toBe(true);
  });

  it("asks for nothing when the line that left was entered as $0.00", async () => {
    const business = { id: "b1", owner: "primary", grossReceiptsCents: 0 } as const;
    const first = await openRunner({ ...BASE, scheduleCBusinesses: [business] }, "freetaxusa");
    await click(q(first, mark("Schedule C business #1 (primary) Gross receipts")));
    const win = await leave(first);
    const corrected = await openFilingTab(BASE, win);
    expect(q(corrected, byId("filing-runner")).textContent).toContain("FreeTaxUSA");
    expect(has(corrected, byId("runner-removed"))).toBe(false);
  });

  it("keeps an entered line visible when it drops to zero while zero lines are hidden", async () => {
    const first = await openRunner({ ...BASE, fedEstimatedPaymentsCents: 500_00 }, "ffff");
    await click(q(first, ESTIMATED));
    const win = await leave(first);

    const corrected = await openFilingTab(BASE, win);
    await click(q(corrected, byId("hide-zero-lines")));
    expect(q(corrected, byId("runner-changed")).textContent).toBe("1 changed since you entered it");
    expect(q(corrected, ESTIMATED).closest("tr")?.textContent).toContain("$0.00");
    await click(q(corrected, ESTIMATED));
    expect(has(corrected, ESTIMATED)).toBe(false);
    expect(has(corrected, byId("runner-changed"))).toBe(false);
  });
});

describe("wizard view checkoffs", () => {
  it("stay on their line when a new slip box is listed above it", async () => {
    const checkedLines: string[] = [];
    const show = (input: TaxReturnInputDraft) =>
      createElement(TransferSheetTable, {
        input,
        result: calculateReturn(input),
        checkedLines: [...checkedLines],
        onToggleCheckedLine: (key: string) => checkedLines.push(key),
      });
    const first = await mountDom(show(BASE));
    await click(q(first, byId("sheet-view-wizard")));
    await click(q(first, MEDICARE));
    expect(checkedLines).toHaveLength(1);
    const withBox3: TaxReturnInputDraft = { ...BASE, w2s: [{ ...W2, box3SsWagesCents: 150_000_00 }] };
    const second = await mountDom(show(withBox3), await leave(first));
    await click(q(second, byId("sheet-view-wizard")));
    expect(has(second, mark("W-2 #1 (primary) Box 3 Social security wages"))).toBe(true);
    expect(q<HTMLInputElement>(second, MEDICARE).checked).toBe(true);
  });

  it("tracks two boxes with the same label separately", async () => {
    const input: TaxReturnInputDraft = {
      ...BASE,
      w2s: [
        {
          ...W2,
          box14Items: [
            { code: "UNIFORM", amountCents: 10_00 },
            { code: "PARKING", amountCents: 20_00 },
          ],
        },
      ],
    };
    const dom = await openFilingTab(input);
    await click(q(dom, byId("sheet-view-wizard")));
    const boxes = () => [...dom.container.querySelectorAll<HTMLInputElement>(mark("W-2 #1 (primary) Box 14 Other"))];
    expect(boxes()).toHaveLength(2);
    await click(must(boxes()[1], "second Box 14 row"));
    expect(boxes().map((box) => box.checked)).toEqual([false, true]);
  });
});

describe("amount owed with an estimated tax penalty", () => {
  const TAX_LESS_WITHHOLDING = 25_067 - 5_000;
  const PENALTY = 698;

  it("compares the provider's Form 1040 line 37 total, penalty included", async () => {
    const dom = await openFilingTab(UNDERPAID);
    const direction = q<HTMLSelectElement>(dom, byId("external-direction-federal:balance"));
    await act(async () => {
      direction.value = "owed";
      direction.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const result = () => q(dom, byId("external-row-federal:balance")).lastElementChild?.textContent;
    await setValue(q(dom, byId("external-input-federal:balance")), String(TAX_LESS_WITHHOLDING + PENALTY));
    expect(result()).toBe("Match");
    await setValue(q(dom, byId("external-input-federal:balance")), String(TAX_LESS_WITHHOLDING));
    expect(result()).toBe("Differs");
  });

  it("shows the same amount owed in the slip editor", async () => {
    const dom = await mountDom(
      createElement(InfoReturnSlipsEditor, { input: UNDERPAID, result: calculateReturn(UNDERPAID), onChange: () => undefined }),
    );
    const tile = q(dom, byId("slips-impact-refund"));
    expect(tile.textContent).toContain("Amount you owe");
    expect(tile.dataset.cents).toBe(String((TAX_LESS_WITHHOLDING + PENALTY) * 100));
  });
});
