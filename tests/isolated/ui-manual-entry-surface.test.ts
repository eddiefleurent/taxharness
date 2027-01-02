import { act } from "react";
import { describe, expect, it } from "vitest";
import {
  activeTab,
  all,
  buttonByText,
  click,
  type DomSession,
  field,
  has,
  mountWorkspace,
  q,
  settleUntil,
  setValue,
  stubNetwork,
  tabButton,
} from "../helpers/ui-workspace-ux-e2e-helpers.js";

async function selectValue(dom: DomSession, selector: string, value: string) {
  const el = q(dom, selector);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function selectCurrentValue(dom: DomSession, selector: string): string {
  return String(Reflect.get(q(dom, selector), "value"));
}

describe("manual entry surface on the empty workspace", () => {
  it("shows the inline manual entry card next to upload and snapshot controls before any return exists", async () => {
    stubNetwork();
    const dom = await mountWorkspace();

    expect(has(dom, ".tabs")).toBe(false);
    expect(has(dom, ".return-bar")).toBe(true);
    expect(has(dom, '[data-testid="return-file-actions"]')).toBe(true);
    expect(has(dom, '[data-testid="manual-entry-card"]')).toBe(true);
    expect(has(dom, ".dropzone")).toBe(true);
    expect(q(dom, '[data-testid="manual-entry-start-blank"]').textContent?.trim()).toBe("Start blank return");
    expect(q(dom, '[data-testid="topbar-menu"]').textContent).toContain("Start blank return");
  });

  it("starts a blank return in 2. Review with the chosen options and recalculates after a quick W-2 edit", async () => {
    stubNetwork();
    const dom = await mountWorkspace();

    await selectValue(dom, 'select[aria-label="Filing status"]', "single");
    await selectValue(dom, 'select[aria-label="State"]', "CA");
    await click(q(dom, '[data-testid="manual-entry-start-blank"]'));

    expect(has(dom, '[data-testid="manual-entry-card"]')).toBe(false);
    expect(all(dom, ".tabs button")).toHaveLength(5);
    expect(all(dom, ".tabs button").map((el) => el.textContent?.trim())).toContain("5. Plan");
    expect(activeTab(dom)).toContain("2. Review");
    expect(selectCurrentValue(dom, 'select[aria-label="Filing status"]')).toBe("single");
    expect(selectCurrentValue(dom, 'select[aria-label="State"]')).toBe("CA");

    await settleUntil(() => has(dom, '[data-testid="quick-edit-add-w2"]'));
    await click(buttonByText(dom, "Add W-2"));
    await setValue(field(dom, "Box 1 wages"), "85000");
    await setValue(field(dom, "Box 2 federal income tax withheld"), "12000");
    await settleUntil(() =>
      q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value.includes('"box2FedWithheldCents": 1200000'),
    );
    const json = q<HTMLTextAreaElement>(dom, '[data-testid="json-inspector-text"]').value;
    expect(json).toContain('"box1WagesCents": 8500000');
    expect(json).toContain('"box2FedWithheldCents": 1200000');

    await click(tabButton(dom, "3. Results & Checks"));
    const summaryText = q(dom, '[aria-label="Return summary"]').textContent ?? "";
    expect(summaryText).toContain("Federal");
    expect(summaryText).toContain("CA");
  }, 15_000);
});
