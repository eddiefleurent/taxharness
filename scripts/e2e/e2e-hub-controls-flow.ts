import { assertAxeWcag21Aa } from "./e2e-axe.js";
import type { BrowserSession } from "./e2e-browser.js";
import { jsStringLiteral, requireIncludes } from "./e2e-browser.js";

const HUB = '[data-testid="hub-drawer"]';
export const HUB_HOUSEHOLD = "E2E hub household";

function hubText(session: BrowserSession): string {
  return session.eval(`document.querySelector(${jsStringLiteral(HUB)})?.textContent ?? ""`);
}

function waitHubText(session: BrowserSession, needle: string): void {
  session.waitFn(`(document.querySelector(${jsStringLiteral(HUB)})?.textContent ?? "").includes(${jsStringLiteral(needle)})`);
}

function rowSelector(session: BrowserSession, title: string): string {
  const testId = session.eval(
    `[...document.querySelectorAll(${jsStringLiteral(`${HUB} .hub-return`)})].find((li) => li.querySelector(".hub-return-title span")?.textContent?.trim() === ${jsStringLiteral(title)})?.getAttribute("data-testid") ?? ""`,
  );
  if (!testId) throw new Error(`FAIL: the Returns Hub does not list ${title}`);
  return `[data-testid=${JSON.stringify(testId)}]`;
}

function focusButtonInRow(session: BrowserSession, row: string, label: string): void {
  const focused = session.eval(
    `(() => { const button = [...document.querySelectorAll(${jsStringLiteral(`${row} button`)})].find((b) => b.textContent?.trim() === ${jsStringLiteral(label)}); if (!button) return "missing"; button.scrollIntoView({ block: "center" }); button.focus(); return "focused"; })()`,
  );
  if (focused !== "focused") throw new Error(`FAIL: no ${label} button in ${row}`);
}

function pressInRow(session: BrowserSession, row: string, label: string): void {
  focusButtonInRow(session, row, label);
  session.run(["press", "Enter"]);
}

function waitFocus(session: BrowserSession, label: string, failure: string): void {
  try {
    session.waitFn(`document.activeElement?.textContent?.trim() === ${jsStringLiteral(label)}`);
  } catch {
    throw new Error(`FAIL: ${failure}`);
  }
}

function renameHousehold(session: BrowserSession): string {
  const renamed = `${HUB_HOUSEHOLD} (renamed)`;
  session.clickButton(`Rename household ${HUB_HOUSEHOLD}`);
  session.fill(`${HUB} .hub-household .hub-rename input`, renamed);
  session.clickButton("Save household name");
  waitHubText(session, `Renamed the household to ${renamed}.`);
  return renamed;
}

function fileAndAmend(session: BrowserSession, reopen: () => void): void {
  const parent = rowSelector(session, "2025 · Wages 2025");
  session.select(`${parent} .hub-status select`, "filed");
  waitHubText(session, "Updated Wages 2025.");
  requireIncludes(
    session.eval(`document.querySelector(${jsStringLiteral(`${parent} .hub-return-title`)})?.textContent ?? ""`),
    "filed",
    "filed status badge",
  );
  session.clickButton("Create amendment");
  session.waitFn(`!document.querySelector(${jsStringLiteral(HUB)})`);
  reopen();
  waitHubText(session, "Save changes to Wages 2025 (amended)");
  requireIncludes(rowSelector(session, "2025 · Wages 2025 (amended)"), "hub-return-", "amended return row");
}

function deleteArchivedChild(session: BrowserSession): void {
  session.click(`${HUB} .hub-archived-toggle input`);
  const child = rowSelector(session, "2026 · 2026");
  pressInRow(session, child, "Archive");
  waitHubText(session, "Archived 2026.");
  if (session.eval(`document.querySelector(${jsStringLiteral(child)})?.textContent?.includes("archived") ? "yes" : "no"`) !== "yes") {
    throw new Error("FAIL: the archived 2026 return is not shown as archived");
  }
  pressInRow(session, child, "Delete");
  waitFocus(session, "Delete permanently", "the delete confirmation did not take keyboard focus");
  assertAxeWcag21Aa(session, [HUB], "Returns Hub delete confirmation");
  session.run(["press", "Tab"]);
  waitFocus(session, "Keep it", "Tab did not move from Delete permanently to Keep it");
  session.run(["press", "Enter"]);
  waitFocus(session, "Delete", "Keep it did not return focus to the Delete button");
  session.run(["press", "Enter"]);
  waitFocus(session, "Delete permanently", "the second delete confirmation did not take focus");
  session.run(["press", "Enter"]);
  waitHubText(session, "Deleted 2026.");
  session.waitFn(`document.activeElement?.matches(".hub-archived-toggle input") === true`);
  if (hubText(session).includes("2026 · 2026")) throw new Error("FAIL: the deleted 2026 return is still listed");
}

function compareWithParent(session: BrowserSession): void {
  const child = rowSelector(session, "2026 · 2026");
  pressInRow(session, child, "Compare");
  session.waitFn(`!!document.querySelector('[data-testid="hub-diff"] tbody tr')`);
  waitFocus(session, "Compare 2026 · 2026", "the comparison heading did not take keyboard focus");
  const panel = session.eval(`document.querySelector('[data-testid="hub-diff"]')?.textContent ?? ""`);
  requireIncludes(panel, "Before: 2025 · Wages 2025. After: 2026 · 2026.", "comparison caption");
  const wages = session.eval(
    `[...document.querySelectorAll('[data-testid="hub-diff"] tbody tr')].find((tr) => tr.querySelector("th")?.textContent === "Wages")?.textContent ?? ""`,
  );
  if (wages !== "Wages$82,500.00$0.00-$82,500.00") throw new Error(`FAIL: the Wages comparison row reads ${JSON.stringify(wages)}`);
  assertAxeWcag21Aa(session, [HUB], "Returns Hub comparison");
  session.clickButton("Close comparison");
  session.waitFn(`document.activeElement?.matches(${jsStringLiteral(`${child} [data-hub-compare]`)}) === true`);
}

export function runHubControlsFlow(session: BrowserSession, reopen: () => void): void {
  compareWithParent(session);
  const household = renameHousehold(session);
  fileAndAmend(session, reopen);
  deleteArchivedChild(session);
  requireIncludes(hubText(session), household, "renamed household heading");
  console.log(
    "    Compared 2026 with 2025 line by line, renamed the household, filed and amended the 2025 return, and deleted the archived 2026 return after confirming.",
  );
}

export function hubCleanupScript(): string {
  return `window.__taxharnessHubCleanup = undefined; (async () => {
    for (let pass = 0; pass < 4; pass++) {
      const listing = await (await fetch("/api/hub/workspaces?archived=1")).json();
      const entries = (listing.households ?? []).filter((h) => h.label.startsWith(${jsStringLiteral(HUB_HOUSEHOLD)})).flatMap((h) => h.returns);
      if (entries.length === 0) return;
      for (const entry of entries) {
        await fetch("/api/hub/workspaces/" + encodeURIComponent(entry.workspaceId) + "?revision=" + entry.revision, { method: "DELETE", headers: { "x-taxharness-request": "1" } });
      }
    }
  })().then(() => { window.__taxharnessHubCleanup = "done"; }, () => { window.__taxharnessHubCleanup = "failed"; }); "started"`;
}
