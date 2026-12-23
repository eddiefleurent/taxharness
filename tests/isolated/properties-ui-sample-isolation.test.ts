import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { isPristineSample } from "../../src/ui/draft/return-state.js";
import { sampleFor } from "../../src/ui/draft/sample-return.js";
import { flushPendingCommits } from "../../src/ui/draft/use-debounced-commit.js";
import * as pdfLayout from "../../src/ui/upload/pdf-layout.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { runProperty } from "../helpers/property-harness.js";

const DRAFT_SAVE_DELAY_MS = 10;
const EDITED_WAGES_TEXT = "1234.56";
const EDITED_WAGES_CENTS = "123456";

const INGEST_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  roundingMode: "cents",
  state: "NC",
  w2s: [{ id: "w2-acme", owner: "primary", employer: "Acme Corp", box1WagesCents: 230_000_00, box2FedWithheldCents: 60_000_00 }],
};

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const sessions: DomSession[] = [];

async function mountWorkspace(el: ReactElement): Promise<DomSession> {
  const win = new Window({ url: "http://localhost:5173/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "sessionStorage",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLDetailsElement",
    "Element",
    "Node",
    "Text",
    "Event",
    "KeyboardEvent",
    "CustomEvent",
    "File",
    "FormData",
    "URL",
    "Blob",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container as never);
  const session: DomSession = { win, container: container as unknown as HTMLElement, root };
  sessions.push(session);
  await act(async () => root.render(el));
  return session;
}

async function takeDown(session: DomSession): Promise<void> {
  sessions.splice(sessions.indexOf(session), 1);
  await act(async () => session.root.unmount());
  await session.win.happyDOM.close();
}

function stubNetwork(succeeds: boolean): string[] {
  const calls: string[] = [];
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url === "/api/ingest") {
      if (!succeeds) return reply({ error: "ingest_unavailable" }, 500);
      return reply({
        taxInput: INGEST_INPUT,
        result: calculateReturn(INGEST_INPUT),
        recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
        importWarnings: [],
        totalCostUsd: 0,
        audit: [],
      });
    }
    return reply({ error: "unexpected_route" }, 404);
  });
  return calls;
}

async function settle(ms = 10): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function settleUntil(done: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (done()) return;
    await settle(20);
  }
  throw new Error("Timed out waiting for condition");
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button "${text}"`);
  return found as unknown as HTMLButtonElement;
}

function tabButton(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>(".tabs button")].find((button) => button.textContent?.includes(label));
  if (!found) throw new Error(`Missing tab "${label}"`);
  return found;
}

function field(container: HTMLElement, label: string): HTMLInputElement {
  const found = [...container.querySelectorAll(".review-field")].find(
    (entry) => entry.querySelector(".review-label")?.textContent === label,
  );
  if (!found) throw new Error(`Missing field "${label}"`);
  const input = found.querySelector("input");
  if (!input) throw new Error(`Missing input for "${label}"`);
  return input;
}

async function click(_container: HTMLElement, element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
  });
  await settle();
}

async function setValue(element: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

async function drop(container: HTMLElement, files: File[]): Promise<void> {
  if (!container.querySelector(".dropzone")) {
    const docsTab = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "1. Documents");
    if (docsTab) await click(container, docsTab);
  }
  const dropzone = container.querySelector(".dropzone");
  if (!dropzone) throw new Error("Missing dropzone");
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { files } });
  await act(async () => {
    dropzone.dispatchEvent(event);
  });
  await settle();
}

const draftStored = (session: DomSession) => session.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER));

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  for (const session of sessions.splice(0)) {
    await act(async () => session.root.unmount());
    await session.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const workspaceEl = (startWithSample: boolean) =>
  createElement(Workspace, { startWithSample, focusUpload: false, onHome: () => undefined, draftSaveDelayMs: DRAFT_SAVE_DELAY_MS });

interface Trial {
  isSample: boolean;
  dirty: boolean;
  uploadSucceeds: boolean;
  mode: "append" | "fresh";
}

const TRIALS: readonly Trial[] = [true, false].flatMap((isSample) =>
  [true, false].flatMap((dirty) =>
    [true, false].flatMap((uploadSucceeds) =>
      (isSample ? (["append"] as const) : (["append", "fresh"] as const)).map((mode) => ({ isSample, dirty, uploadSucceeds, mode })),
    ),
  ),
);

describe("Property UI-12: sample isolation across upload outcomes", () => {
  it("a sample is never persisted or mixed into a real return, and real in-progress edits survive every upload outcome", async () => {
    for (const trial of TRIALS) {
      try {
        await sampleIsolationTrial(trial);
      } catch (error) {
        throw new Error(`sample isolation trial ${JSON.stringify(trial)} failed: ${String(error)}`, { cause: error });
      }
    }
  }, 60_000);
});

async function sampleIsolationTrial({ isSample, dirty, uploadSucceeds, mode }: Trial): Promise<void> {
  const calls = stubNetwork(uploadSucceeds);
  const session = await mountWorkspace(workspaceEl(false));
  try {
    if (isSample) {
      await click(session.container, buttonByText(session.container, "Load Sample Return"));
    } else {
      await click(session.container, buttonByText(session.container, "Start blank return"));
      await click(session.container, buttonByText(session.container, "Keep this return on this device"));
    }

    if (dirty) {
      if (isSample) await click(session.container, tabButton(session.container, "2. Review"));
      await settleUntil(() => session.container.querySelector('[data-testid="quick-edit-add-w2"]') !== null);
      if (!isSample) await click(session.container, buttonByText(session.container, "Add W-2"));
      await setValue(field(session.container, "Box 1 wages"), EDITED_WAGES_TEXT);
      await act(async () => {
        flushPendingCommits();
      });
      await settle(DRAFT_SAVE_DELAY_MS + 60);
      if (!isSample) {
        await settleUntil(() => draftStored(session)?.includes(EDITED_WAGES_CENTS) ?? false);
        expect(field(session.container, "Box 1 wages").value).toMatch(/^1,?234\.56$/);
        expect(draftStored(session)).toContain(EDITED_WAGES_CENTS);
      }
    }

    if (isSample) {
      expect(session.container.querySelector('[data-testid="sample-return-badge"]')?.textContent).toBe("Sample return");
      expect(draftStored(session)).toBeNull();
    } else {
      await settleUntil(() => draftStored(session) !== null);
    }

    if (isSample && dirty) {
      await click(session.container, buttonByText(session.container, "Load Sample Return"));
      expect(session.container.querySelector('[data-testid="sample-replace-confirm"]')).not.toBeNull();
      await click(session.container, buttonByText(session.container, "Keep my draft"));
      expect(session.container.querySelector('[data-testid="sample-replace-confirm"]')).toBeNull();
      expect(session.container.querySelector('[data-testid="sample-return-badge"]')?.textContent).toBe("Sample return");
    }

    if (!isSample && mode === "fresh") {
      await click(session.container, tabButton(session.container, "1. Documents"));
      await click(session.container, session.container.querySelector("#ingest-mode-fresh") as HTMLElement);
    }
    vi.spyOn(pdfLayout, "extractBrowserPdfLayoutPages").mockResolvedValue(["Form W-2 2025"]);
    await drop(session.container, [new File(["%PDF-1.4"], "w2.pdf", { type: "application/pdf" })]);
    await click(session.container, session.container.querySelector('[data-testid="upload-privacy-consent"]') as HTMLElement);
    await click(session.container, buttonByText(session.container, "Process 1 file"));

    if (uploadSucceeds) {
      await settleUntil(() => calls.includes("/api/ingest"));
      await settleUntil(() => session.container.querySelector('[data-testid="sample-return-badge"]') === null);
      if (isSample) {
        await click(session.container, buttonByText(session.container, "Keep this return on this device"));
      }
      await settleUntil(() => draftStored(session)?.includes("Acme Corp") ?? false);
      expect(session.container.querySelector('[data-testid="sample-return-badge"]')).toBeNull();
      expect(session.container.querySelector('[data-testid="sample-return-banner"]')).toBeNull();
      expect(session.container.textContent).not.toContain("Primary Employer");
      expect(draftStored(session)).not.toContain("Primary Employer");
      expect(JSON.parse(draftStored(session) ?? "{}").isSample).toBe(false);
      const keepsEdit = dirty && !isSample && mode === "append";
      expect(draftStored(session)?.includes(EDITED_WAGES_CENTS) ?? false).toBe(keepsEdit);
    } else {
      await settleUntil(() => session.container.querySelector('[role="alert"]') !== null);
      expect(session.container.textContent).not.toContain("ingest_unavailable");
      expect(session.container.querySelectorAll(".file-chip-name")).toHaveLength(1);
      if (isSample) {
        expect(session.container.querySelector('[data-testid="sample-return-badge"]')?.textContent).toBe("Sample return");
        expect(draftStored(session)).toBeNull();
      } else {
        await settleUntil(() => draftStored(session) !== null);
        expect(draftStored(session)).not.toContain("Acme Corp");
        expect(draftStored(session)?.includes(EDITED_WAGES_CENTS) ?? false).toBe(dirty);
      }
    }
  } finally {
    await takeDown(session);
  }
}

describe("Property UI-13: pristine sample detection", () => {
  it("untouched samples are pristine across years and options, and any field mutation breaks pristineness", () => {
    runProperty({
      name: "pristine sample",
      runs: 40,
      baseSeed: 0x5a_13_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        state: rng.pick(["NC", "VA", "CA", "none"] as const),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        mutation: rng.pick(["none", "wages", "employer", "drop-w2", "estimated", "lot"] as const),
      }),
      check: ({ taxYear, filingStatus, state, roundingMode, mutation }) => {
        const pristine = sampleFor({ taxYear, filingStatus, state, roundingMode });
        expect(isPristineSample(pristine)).toBe(true);
        expect(isPristineSample(JSON.parse(JSON.stringify(pristine)) as TaxReturnInputDraft)).toBe(true);
        const mutated: TaxReturnInputDraft =
          mutation === "wages"
            ? { ...pristine, w2s: pristine.w2s?.map((w2, i) => (i === 0 ? { ...w2, box1WagesCents: (w2.box1WagesCents ?? 0) + 1 } : w2)) }
            : mutation === "employer"
              ? { ...pristine, w2s: pristine.w2s?.map((w2, i) => (i === 0 ? { ...w2, employer: "Edited Employer" } : w2)) }
              : mutation === "drop-w2"
                ? { ...pristine, w2s: pristine.w2s?.slice(1) }
                : mutation === "estimated"
                  ? { ...pristine, fedEstimatedPaymentsCents: 1 }
                  : mutation === "lot"
                    ? {
                        ...pristine,
                        capitalLots: pristine.capitalLots?.map((lot, i) =>
                          i === 0 ? { ...lot, proceedsCents: lot.proceedsCents + 1 } : lot,
                        ),
                      }
                    : pristine;
        expect(isPristineSample(mutated)).toBe(mutation === "none");
        expect(isPristineSample({ ...pristine, w2s: [] })).toBe(false);
      },
    });
  });
});
