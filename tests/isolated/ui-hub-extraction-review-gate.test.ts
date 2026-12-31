import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { createApp } from "../../src/server/app.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { createHouseholdWithReturn, readHubReturnInput } from "../../src/workspace/hub.js";
import { actUntil } from "../helpers/act-settle.js";
import { mountStrict } from "../helpers/properties-ui-lifecycle-helpers.js";

const app = createApp();
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
});

function serve(root: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("host", "127.0.0.1:8787");
  return Promise.resolve(app.fetch(new Request(`http://127.0.0.1:8787${path}`, { ...init, headers }), { TAXHARNESS_HUB_ROOT: root }));
}

function eventSourceFor(root: string) {
  return class {
    readyState = 0;
    onmessage: ((event: { data: string }) => void) | null = null;
    private readonly abort = new AbortController();
    constructor(path: string) {
      void this.pump(path);
    }
    private async pump(path: string): Promise<void> {
      const response = await serve(root, path, { signal: this.abort.signal });
      const decoder = new TextDecoder();
      let pending = "";
      for await (const chunk of response.body ?? []) {
        pending += decoder.decode(chunk, { stream: true });
        const frames = pending.split("\n\n");
        pending = frames.pop() ?? "";
        for (const frame of frames) if (frame.startsWith("data: ")) this.onmessage?.({ data: frame.slice(6) });
      }
    }
    close(): void {
      this.readyState = 2;
      this.abort.abort();
    }
  };
}

const byId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
const press = async (find: () => HTMLButtonElement | null | undefined) => {
  const target = await actUntil(() => {
    const found = find();
    return found && !found.disabled ? found : null;
  });
  await act(async () => target.click());
};

describe("open Hub return with unreviewed extraction findings", () => {
  it("blocks when findings arrive on the current revision, then exports right after the user confirms", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-ui-review-gate-")));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const { workspaceId } = createHouseholdWithReturn(root, {
      householdLabel: "Alpha",
      taxYear: 2024,
      label: "Alpha",
      input: {
        taxYear: 2024,
        filingStatus: "single",
        state: "TX",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 1_500_000 }],
      },
      now: "2026-01-01T00:00:00.000Z",
    }).entry;
    const submit = async (documentId: string) => {
      const documents = [{ documentId, pageNumber: 1, legibility: "illegible" }];
      expect((await dispatchLocalSubmitExtraction({ workspace: workspaceId, documents }, { root })).isError).toBeUndefined();
    };
    const head = () => {
      const read = readHubReturnInput(root, workspaceId);
      return read.ok ? read.value.head : null;
    };
    await submit("first");
    const exports: { path: string; status: number }[] = [];
    vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
      const response = await serve(root, path, init);
      if (path.startsWith("/api/export/")) exports.push({ path, status: response.status });
      return response;
    });
    vi.stubGlobal("EventSource", eventSourceFor(root));
    const props = { startWithSample: false, focusUpload: false, onHome: () => undefined };
    const dom = await mountStrict(createElement(Workspace, props), "http://127.0.0.1:8787/");
    cleanups.push(() => dom.cleanup());
    await press(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith("Returns Hub")));
    await press(() =>
      [...document.querySelectorAll<HTMLButtonElement>(`[data-testid="hub-return-${workspaceId}"] button`)].find(
        (b) => b.textContent?.trim() === "Open",
      ),
    );
    const confirm = () => byId("next-action-confirm-EXTRACTION_NEEDS_REVIEW");
    await actUntil(() => confirm());
    expect(byId("export-filing-pdf")?.disabled).toBe(true);
    expect(byId("next-action-details")?.textContent).toContain("1 extraction finding needs");

    const before = head();
    await submit("second");
    expect(head()).toBe(before);
    await actUntil(() => (byId("next-action-details")?.textContent?.includes("2 extraction findings need") ? true : null));

    await press(confirm);
    await press(() => byId("export-filing-pdf"));
    await actUntil(() => (exports.length > 0 ? true : null));
    expect(exports).toEqual([{ path: `/api/export/pdf?workspace=${workspaceId}`, status: 200 }]);

    await submit("third");
    await actUntil(() => confirm());
    expect(byId("export-filing-pdf")?.disabled).toBe(true);
  });
});
