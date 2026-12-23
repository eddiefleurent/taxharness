import type { Window } from "happy-dom";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";
import { all, buttonByText, click, type DomSession, has, mountDom, q, setValue } from "../helpers/ui-workspace-ux-e2e-helpers.js";

const FEDERAL_ONLY: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
};

const WITH_STATE: TaxReturnInputDraft = {
  ...FEDERAL_ONLY,
  state: "NC",
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Synthetic Employer",
      box1WagesCents: 60_000_00,
      box2FedWithheldCents: 6_000_00,
      state: "NC",
      box16StateWagesCents: 60_000_00,
      box17StateWithheldCents: 2_100_00,
    },
  ],
};

const MANY_SLIPS: TaxReturnInputDraft = {
  ...WITH_STATE,
  form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: 100_00 }],
  form1099Divs: [{ id: "d1", payer: "Synthetic Fund", box1aOrdinaryDividendsCents: 200_00 }],
  form1099Gs: [{ id: "g1", payerName: "Synthetic Agency", box1UnemploymentCents: 300_00 }],
  form1099Rs: [{ id: "r1", payer: "Synthetic IRA", box1GrossDistributionCents: 400_00, box7DistributionCode: "7", iraSepSimple: true }],
  capitalLots: [
    {
      id: "c1",
      description: "SYN",
      dateAcquired: "2024-01-02",
      dateSold: "2025-03-04",
      proceedsCents: 900_00,
      costBasisCents: 500_00,
      term: "long",
      reportedOn1099B: true,
      source: "1099-b",
      broker: "Synthetic Broker",
    },
  ],
};

const FEDERAL_MATCH = { "federal:agi": "60000", "federal:tax": "5,075.00", "federal:payments": "$6000", "federal:balance": "925" };
const STATE_MATCH = { "NC:tax": "2008", "NC:balance": "92.00" };
const WAGES = 'input[aria-label="Mark W-2 #1 (primary) Box 1 Wages as entered"]';

const byId = (id: string) => `[data-testid="${id}"]`;
const progress = (dom: DomSession) => q(dom, byId("runner-progress")).textContent;
const sections = (dom: DomSession) => all(dom, `${byId("runner-table")} .group-row th`).map((el) => el.textContent?.replace(/^\d+\. /, ""));
const checked = (dom: DomSession, selector: string) => q<HTMLInputElement>(dom, selector).checked;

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

async function choose(dom: DomSession, checkpoint: string, direction: "refund" | "owed" | "") {
  const select = q<HTMLSelectElement>(dom, byId(`external-direction-${checkpoint}`));
  await act(async () => {
    select.value = direction;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function typeTotals(dom: DomSession, totals: Record<string, string>) {
  for (const [id, text] of Object.entries(totals)) await setValue(q(dom, byId(`external-input-${id}`)), text);
}

function rowCells(dom: DomSession, checkpoint: string): (string | null)[] {
  return [...q(dom, byId(`external-row-${checkpoint}`)).children].slice(1).map((cell) => cell.textContent);
}

describe("filing runner checklist", () => {
  it("lists screens in each provider's order and keeps state lines out of IRS Fillable Forms", async () => {
    const dom = await openRunner(MANY_SLIPS, "freetaxusa");
    const income = sections(dom).slice(1, 7);
    expect(income).toEqual([
      "Wages (W-2)",
      "Interest (1099-INT)",
      "Dividends (1099-DIV)",
      "Government Payments (1099-G)",
      "Retirement (1099-R / SSA-1099 / Form 8606)",
      "Capital Gains & Losses (1099-B / Form 8949)",
    ]);
    expect(sections(dom).at(-1)).toBe("State Returns");

    await click(q(dom, byId("runner-provider-ffff")));
    expect(sections(dom)[0]).toBe("Wages (W-2)");
    expect(sections(dom).at(-1)).toBe("Form 1040");
    expect(sections(dom)).not.toContain("NC D-400");
    expect(q(dom, byId("runner-ineligible")).textContent).toContain("federal-only");

    await click(q(dom, byId("runner-provider-paper")));
    expect(sections(dom)[0]).toBe("Form 1040");
    expect(sections(dom)).toContain("NC D-400");
    expect(sections(dom).slice(-2)).toEqual(["Attach to your return", "Fill in by hand after printing"]);

    for (const provider of ["cashapp", "olt"]) {
      await click(q(dom, byId(`runner-provider-${provider}`)));
      expect(sections(dom)[0]).toBe("Personal & Filing Status");
      expect(sections(dom).at(-1)).toBe("State Returns");
    }
  });

  it("keeps checkoffs across remounts, separately for each provider and year", async () => {
    const first = await openRunner(FEDERAL_ONLY, "freetaxusa");
    const total = all(first, `${byId("runner-table")} input[type="checkbox"]`).length;
    expect(progress(first)).toBe(`0 / ${total} entered`);
    await click(q(first, WAGES));
    expect(progress(first)).toBe(`1 / ${total} entered`);
    const win = await leave(first);

    const second = await openFilingTab(FEDERAL_ONLY, win);
    expect(q(second, byId("runner-provider-freetaxusa")).getAttribute("aria-pressed")).toBe("true");
    expect(checked(second, WAGES)).toBe(true);
    expect(progress(second)).toBe(`1 / ${total} entered`);
    await click(q(second, byId("runner-provider-olt")));
    expect(checked(second, WAGES)).toBe(false);
    await click(q(second, byId("runner-provider-freetaxusa")));
    expect(checked(second, WAGES)).toBe(true);
    await leave(second);

    const otherYear = await openRunner({ ...FEDERAL_ONLY, taxYear: 2024 }, "freetaxusa", win);
    expect(checked(otherYear, WAGES)).toBe(false);
    await leave(otherYear);

    const third = await openFilingTab(FEDERAL_ONLY, win);
    await click(q(third, WAGES));
    expect(checked(third, WAGES)).toBe(false);
    await leave(third);
    expect(win.localStorage.length).toBe(0);

    const fourth = await openFilingTab(FEDERAL_ONLY, win);
    expect(has(fourth, byId("filing-runner"))).toBe(false);
  });

  it("stores no amounts or labels, and clears one provider at a time", async () => {
    const dom = await openRunner(FEDERAL_ONLY, "cashapp");
    await click(q(dom, WAGES));
    await click(q(dom, byId("runner-provider-paper")));
    await click(q(dom, 'input[aria-label="Mark Social Security Number(s) (SSN / ITIN) as entered"]'));
    const keys = ["taxharness:filing-runner:v1:2025:cashapp", "taxharness:filing-runner:v1:2025:paper"];
    expect(Object.keys(dom.win.localStorage).sort()).toEqual(keys);
    for (const key of keys) expect(dom.win.localStorage.getItem(key)).toMatch(/^\{"[a-z0-9]+":"[a-z0-9]+"\}$/);
    await click(q(dom, byId("runner-clear")));
    expect(Object.keys(dom.win.localStorage)).toEqual(keys.slice(0, 1));
  });

  it("flags a line whose amount changed after it was entered", async () => {
    const first = await openRunner(FEDERAL_ONLY, "freetaxusa");
    await click(q(first, WAGES));
    const win = await leave(first);
    const [w2] = FEDERAL_ONLY.w2s ?? [];
    if (!w2) throw new Error("W-2 missing");
    const corrected = await openFilingTab({ ...FEDERAL_ONLY, w2s: [{ ...w2, box1WagesCents: 60_000_01 }] }, win);
    expect(checked(corrected, WAGES)).toBe(false);
    expect(q(corrected, byId("runner-changed")).textContent).toBe("1 changed since you entered it");
    expect(q(corrected, WAGES).closest("tr")?.textContent).toContain("Changed since you entered it");
    await click(q(corrected, WAGES));
    expect(checked(corrected, WAGES)).toBe(true);
    expect(has(corrected, byId("runner-changed"))).toBe(false);
  });

  it("copies the plain amount for pasting", async () => {
    const dom = await openRunner(FEDERAL_ONLY, "olt");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(dom.win.navigator, "clipboard", { value: { writeText }, configurable: true });
    const copy = q(dom, 'button[aria-label="Copy W-2 #1 (primary) Box 1 Wages $60,000.00"]');
    await click(copy);
    expect(writeText.mock.calls).toEqual([["60000.00"]]);
    expect(copy.classList.contains("is-copied")).toBe(true);
  });

  it("keeps working and says so when the browser blocks storage", async () => {
    const dom = await openRunner(FEDERAL_ONLY, "freetaxusa");
    vi.spyOn(Object.getPrototypeOf(dom.win.localStorage), "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    await click(q(dom, WAGES));
    expect(checked(dom, WAGES)).toBe(true);
    expect(q(dom, byId("filing-runner")).textContent).toContain("did not save your checkmarks");
  });
});

describe("external summary reconciliation", () => {
  it("turns every row green only when all hand-worked totals match to the cent", async () => {
    const dom = await openFilingTab(WITH_STATE);
    expect(has(dom, byId("external-summary-table"))).toBe(false);
    await typeTotals(dom, FEDERAL_MATCH);
    await choose(dom, "federal:balance", "refund");
    expect(q(dom, byId("external-summary-status")).textContent).toBe("4 of 6 matched");
    expect(rowCells(dom, "NC:tax")).toEqual(["$2,008.00", "—", "—", "Not entered"]);
    await typeTotals(dom, STATE_MATCH);
    await choose(dom, "NC:balance", "refund");

    expect(q(dom, byId("external-summary-status")).className).toContain("badge-success");
    expect(q(dom, byId("external-summary-verdict")).textContent).toContain("Every total matches to the cent");
    expect(all(dom, `${byId("external-summary-table")} tr.is-match`)).toHaveLength(6);
    expect(rowCells(dom, "federal:tax")).toEqual(["$5,075.00", "$5,075.00", "$0.00", "Match"]);
    expect(rowCells(dom, "NC:balance")).toEqual(["$92.00 refund", "$92.00 refund", "$0.00", "Match"]);
  });

  it("shows signed cent-level differences in red", async () => {
    const dom = await openFilingTab(WITH_STATE);
    await typeTotals(dom, { ...FEDERAL_MATCH, "federal:tax": "5075.01", "federal:payments": "5999.99", ...STATE_MATCH, "NC:tax": "2010" });
    await choose(dom, "federal:balance", "refund");
    await choose(dom, "NC:balance", "refund");
    expect(rowCells(dom, "federal:tax")).toEqual(["$5,075.00", "$5,075.01", "+$0.01", "Differs"]);
    expect(rowCells(dom, "federal:payments")).toEqual(["$6,000.00", "$5,999.99", "-$0.01", "Differs"]);
    expect(rowCells(dom, "NC:tax")).toEqual(["$2,008.00", "$2,010.00", "+$2.00", "Differs"]);
    expect(all(dom, `${byId("external-summary-table")} tr.is-differs`)).toHaveLength(3);
    expect(q(dom, byId("external-summary-status")).textContent).toBe("3 of 6 differ");
    expect(q(dom, byId("external-summary-status")).className).toContain("badge-danger");
    expect(q(dom, byId("external-summary-verdict")).textContent).toBe("Do not submit yet. Check Federal total tax first.");
  });

  it("never calls the right amount in the wrong direction a match", async () => {
    const dom = await openFilingTab(FEDERAL_ONLY);
    await typeTotals(dom, FEDERAL_MATCH);
    expect(rowCells(dom, "federal:balance").at(-1)).toBe("Incomplete");
    expect(q(dom, byId("external-summary")).textContent).toContain("Choose refund or amount owed.");
    await choose(dom, "federal:balance", "owed");
    expect(rowCells(dom, "federal:balance")).toEqual(["$925.00 refund", "$925.00 owed", "-$1,850.00", "Differs"]);
  });

  it("keeps one accessible name for the $1 option and still rejects a small refund entered as owed", async () => {
    const dom = await openFilingTab({
      ...FEDERAL_ONLY,
      roundingMode: "cents",
      w2s: (FEDERAL_ONLY.w2s ?? []).map((w2) => ({ ...w2, box2FedWithheldCents: 507_190 })),
    });
    const toggle = q<HTMLInputElement>(dom, byId("external-summary-tolerance-toggle"));
    const name = toggle.closest("label")?.textContent;
    expect(toggle.checked).toBe(false);
    await typeTotals(dom, { "federal:tax": "5072.40", "federal:balance": "0.40" });
    await choose(dom, "federal:balance", "owed");
    expect(rowCells(dom, "federal:tax").at(-1)).toBe("Differs");
    await click(toggle);
    expect(toggle.checked).toBe(true);
    expect(toggle.closest("label")?.textContent).toBe(name);
    expect(rowCells(dom, "federal:tax")).toEqual(["$5,071.50", "$5,072.40", "+$0.90", "Within $1"]);
    expect(rowCells(dom, "federal:balance")).toEqual(["$0.40 refund", "$0.40 owed", "-$0.80", "Differs"]);
    expect(q(dom, byId("external-summary-verdict")).textContent).toBe("Do not submit yet. Check Federal refund or amount owed first.");
  });

  it("asks only for federal totals without a state return and rejects unreadable amounts", async () => {
    const dom = await openFilingTab(FEDERAL_ONLY);
    expect(all(dom, `${byId("external-summary")} input[type="text"]`)).toHaveLength(4);
    await typeTotals(dom, { "federal:agi": "60000" });
    expect(rowCells(dom, "federal:agi").at(-1)).toBe("Match");
    await typeTotals(dom, { "federal:agi": "60000.001" });
    expect(has(dom, byId("external-summary-table"))).toBe(false);
    expect(q(dom, byId("external-input-federal:agi")).getAttribute("aria-invalid")).toBe("true");
  });

  it("keeps typed totals per provider when the tab is left to fix the return", async () => {
    const first = await openRunner(FEDERAL_ONLY, "freetaxusa");
    await typeTotals(first, { "federal:agi": "60000" });
    const win = await leave(first);
    const second = await openRunner(FEDERAL_ONLY, "freetaxusa", win);
    expect(rowCells(second, "federal:agi").at(-1)).toBe("Match");
    await click(q(second, byId("runner-provider-olt")));
    expect(q<HTMLInputElement>(second, byId("external-input-federal:agi")).value).toBe("");
    await click(q(second, byId("runner-provider-freetaxusa")));
    await click(buttonByText(second, "Clear totals"));
    expect(win.sessionStorage.length).toBe(0);
  });

  it("explains rounding when the return is calculated in cents", async () => {
    const whole = await openFilingTab(FEDERAL_ONLY);
    expect(has(whole, byId("external-summary-cents-note"))).toBe(false);
    const cents = await openFilingTab({ ...FEDERAL_ONLY, roundingMode: "cents" });
    expect(q(cents, byId("external-summary-cents-note")).textContent).toContain("whole dollars");
  });
});
