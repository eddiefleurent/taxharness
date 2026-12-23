import { Window } from "happy-dom";
import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { planInterview } from "../../src/tax/interview/plan.js";
import { LiveAnnouncerProvider } from "../../src/ui/components/LiveAnnouncer.js";
import { DEVICE_OWNER } from "../../src/ui/draft/draft-keys.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import * as photo from "../../src/ui/upload/photo-page.js";
import {
  buttonByText,
  click,
  type DomSession,
  draftStored,
  has,
  mountDom,
  mountWorkspace,
  pressEscape,
  q,
  settleUntil,
  stubNetwork,
  tabButton,
  workspaceEl,
} from "../helpers/ui-workspace-ux-e2e-helpers.js";

const phone = { width: 390, height: 844 };
const primary = {
  id: "primary",
  owner: "primary",
  employer: "Synthetic Hospital",
  box1WagesCents: 8200000,
  box2FedWithheldCents: 950000,
  state: "NC",
  box16StateWagesCents: 8200000,
  box17StateWithheldCents: 310000,
} as const;
const original = { id: "old", payer: "Synthetic Savings", box1InterestCents: 120000 };
const correction = { ...original, id: "new", box1InterestCents: 145000 };
const closed = { id: "final", payer: "Closed Bank", box1InterestCents: 35000 };
async function resume(win: Window) {
  const dom = await mountDom(createElement(LiveAnnouncerProvider, null, workspaceEl({ resumeRequested: true })), win, phone);
  await settleUntil(() => has(dom, ".tabs"));
  await click(tabButton(dom, "Review"));
  await settleUntil(() => has(dom, '[data-testid="json-inspector-text"]'));
  return dom;
}
async function start(joint = false, banks = false) {
  stubNetwork();
  const win = new Window({ ...phone, url: "http://localhost:5173/" });
  const options = {
    taxYear: 2025,
    filingStatus: joint ? ("mfj" as const) : ("single" as const),
    state: "NC",
    roundingMode: "cents",
  } as const;
  saveDraft(
    {
      options,
      taxInput: { ...options, w2s: [primary], form1099Ints: banks ? [original, correction, closed] : [] },
      confirmations: {},
      importWarnings: [],
      expectedIncomeTypes: [],
      answers: {
        states: "no",
        household: "no",
        jobs: "1",
        ...(joint ? { spouseJobs: "1" as const } : {}),
        banks: banks ? "2" : "0",
        closed: banks ? "yes" : "no",
        other: "no",
      },
      inventory: joint
        ? [
            { form: "primaryW2", issuer: primary.employer, status: "expected" },
            { form: "spouseW2", issuer: primary.employer, status: "expected" },
          ]
        : banks
          ? [
              { form: "interest", issuer: original.payer, status: "corrected" },
              { form: "interest", issuer: closed.payer, status: "expected" },
            ]
          : [],
    },
    win.localStorage,
    { ownerId: DEVICE_OWNER, isSample: false },
  );
  return resume(win);
}
function interview(dom: DomSession) {
  const draft = loadDraft(dom.win.localStorage);
  if (!draft?.taxInput) throw new Error("No saved return");
  return planInterview(draft.taxInput, draft.answers, null, [], draft.inventory);
}
function labels(scope: HTMLElement) {
  const controls = [...scope.querySelectorAll("button,input,select,textarea,a[href]")];
  expect(controls.length).toBeGreaterThan(0);
  expect(
    controls
      .filter((control) => !control.matches('[aria-hidden="true"][tabindex="-1"]'))
      .filter(
        (c) =>
          !(
            c.getAttribute("aria-label")?.trim() ||
            c.closest("label")?.textContent?.trim() ||
            (c.id && document.querySelector(`label[for="${c.id}"]`)?.textContent?.trim()) ||
            c
              .getAttribute("aria-labelledby")
              ?.split(" ")
              .some((id) => document.getElementById(id)?.textContent?.trim()) ||
            (c.matches("button,a") && c.textContent?.trim())
          ),
      )
      .map((c) => c.outerHTML.slice(0, 140)),
  ).toEqual([]);
}
const id = (name: string) => `[data-testid="${name}"]`;
it("keeps the same-employer spouse outstanding across a phone reload until the second wage slip is entered", async () => {
  const first = await start(true);
  const missing = "Spouse W-2s · 0 of 1 entered";
  expect(interview(first).missing).toContain(missing);
  await act(async () => first.root.render(null));
  const dom = await resume(first.win);
  expect(interview(dom).missing).toContain(missing);
  expect(dom.container.textContent).toContain(missing);
  expect(dom.container.textContent).toContain("Filing PDF blocked");
  expect(q(dom, '[aria-label="Return summary"]').textContent).toContain("$82,000.00");
  const editor = q<HTMLTextAreaElement>(dom, id("json-inspector-text"));
  const spouse = { ...primary, owner: "spouse", id: "second", box1WagesCents: 4100000, box16StateWagesCents: 4100000 };
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.win.HTMLTextAreaElement.prototype, "value")?.set?.call(
      editor,
      JSON.stringify({ ...JSON.parse(editor.value), w2s: [primary, spouse] }),
    );
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(q(dom, id("json-inspector-apply")));
  await settleUntil(() => Boolean(draftStored(dom)?.includes("second")));
  expect(interview(dom).missing).not.toContain(missing);
  expect(dom.container.textContent).not.toContain(missing);
  expect(interview(dom).documents.map((d) => d.result)).toEqual(["matched", "matched"]);
  expect(q(dom, '[aria-label="Return summary"]').textContent).toContain("$123,000.00");
}, 20000);
it("retains final closed-account interest and counts the correction only once after removal and reload", async () => {
  const dom = await start(false, true);
  expect(interview(dom).review).toContain("Check final interest from closed accounts.");
  expect(interview(dom).documents[0]?.result).toBe("review");
  expect(dom.container.textContent).toContain("$85,000.00");
  await click(buttonByText(dom, "Remove 1099-INT 1"));
  await settleUntil(() => dom.container.textContent?.includes("$83,800.00") === true);
  expect(dom.container.textContent).toContain("$83,800.00");
  await settleUntil(() => loadDraft(dom.win.localStorage)?.taxInput?.form1099Ints?.length === 2);
  await act(async () => dom.root.render(null));
  const restored = await resume(dom.win);
  expect(loadDraft(dom.win.localStorage)?.taxInput?.form1099Ints?.map((i) => i.id)).toEqual(["new", "final"]);
  expect(restored.container.textContent).toContain("$83,800.00");
}, 20000);
it("keeps self-reported statuses separate through provider switches and announces checklist changes", async () => {
  const dom = await start();
  const clear = buttonByText(dom, "Clear return");
  clear.focus();
  await click(clear);
  const dialog = q(dom, '[role="alertdialog"]');
  expect(dialog.contains(document.activeElement)).toBe(true);
  labels(dialog);
  await pressEscape(dom);
  expect(document.activeElement === clear).toBe(true);
  await click(tabButton(dom, "File"));
  await settleUntil(() => has(dom, id("sheet-view-runner")));
  expect(dom.container.textContent).toContain("Check IRS Free File");
  expect(dom.container.textContent).toMatch(/FreeTaxUSA \(\$0 federal \/ \$[\d.]+ per state/);
  expect(dom.container.textContent).toContain("Cash App Taxes ($0 federal / $0 state)");
  await click(q(dom, id("sheet-view-runner")));
  await click(q(dom, `${id("filing-tracker")} summary`));
  const status = (name: string) => q<HTMLSelectElement>(dom, `select[aria-label="${name} filing status"]`);
  const choose = async (name: string, value: string) =>
    act(async () => {
      const el = status(name);
      el.value = value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  const help = () => status("NC").closest("label")?.nextElementSibling?.textContent;
  expect(help()).toContain("check with your provider");
  expect(help()).not.toMatch(/\bfiled\b/i);
  await choose("Federal", "accepted");
  await choose("NC", "pending");
  expect(help()).toContain("Don’t submit again");
  for (const provider of ["cashapp", "ffff", "paper", "freetaxusa"]) {
    const button = q(dom, id(`runner-provider-${provider}`));
    await click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(status("Federal").value).toBe("accepted");
    expect(status("NC").value).toBe("pending");
    labels(q(dom, id("filing-runner")));
    labels(q(dom, id("filing-tracker")));
  }
  const box = q(dom, '[data-testid="runner-table"] input[type=checkbox]');
  box.focus();
  await click(box);
  expect(q(dom, `${id("live-announcer")}[aria-live="polite"]`).textContent).toMatch(/1 of \d+ lines entered/);
  await click(q(dom, id("resubmit-NC")));
  expect(q(dom, id("filing-warning-NC")).textContent).toMatch(/already|duplicate|pending|waiting/i);
  expect(status("Federal").value).toBe("accepted");
}, 20000);
it("restores focus after discard, queues only the confirmed retake and offers manual recovery", async () => {
  stubNetwork();
  const dom = await mountWorkspace(undefined, phone);
  expect(window.innerWidth).toBe(390);
  const prepare = vi
    .spyOn(photo, "preparePhoto")
    .mockImplementation(async (file) => new File(["synthetic"], `${file.name}.pdf`, { type: "application/pdf" }));
  const pick = async (name: string) => {
    const input = q(dom, 'input[aria-label="Tax document photo"]');
    await act(async () => {
      Object.defineProperty(input, "files", { configurable: true, value: [new File(["photo"], name, { type: "image/png" })] });
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settleUntil(() => has(dom, ".photo-picker canvas:not([hidden]),.photo-picker [role=alert]"));
  };
  await pick("glare");
  labels(q(dom, ".dropzone"));
  const discard = buttonByText(dom, "Discard photo");
  discard.focus();
  await click(discard);
  expect(document.activeElement === buttonByText(dom, "Add a photo")).toBe(true);
  expect(has(dom, ".file-list")).toBe(false);
  await pick("glare");
  await click(buttonByText(dom, "Retake photo"));
  await pick("clear");
  expect(has(dom, ".file-list")).toBe(false);
  await click(buttonByText(dom, "Add page to queue"));
  expect(q(dom, ".file-list").textContent).toContain("clear.pdf");
  expect(q(dom, ".file-list").textContent).not.toContain("glare");
  prepare.mockRejectedValueOnce(new Error("unreadable"));
  await pick("bad");
  expect(q(dom, ".photo-picker [role=alert]").textContent).toContain("manually");
  await click(buttonByText(dom, "Enter amounts manually"));
  await settleUntil(() => has(dom, ".tabs"));
  expect(tabButton(dom, "Review").getAttribute("aria-selected")).toBe("true");
}, 20000);
