import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCanonicalZip, writeCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { createApp } from "../../src/server/app.js";
import type { HubSyncStatus } from "../../src/ui/hub/hub-sync.js";
import { WorkpaperModal } from "../../src/ui/hub/WorkpaperModal.js";
import { createHousehold, createHubReturn } from "../../src/workspace/hub.js";
import { actUntil } from "../helpers/act-settle.js";

const GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Event",
  "KeyboardEvent",
] as const;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const NOW = "2026-06-01T00:00:00.000Z";
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function mount(options: { withReturn: boolean; url?: string; syncStatus?: HubSyncStatus; onFlush?: () => Promise<boolean> }) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-ui-workpaper-")));
  const root = join(base, "ws");
  let activeReturn: { workspaceId: string; label: string; taxYear: number } | null = null;
  if (options.withReturn) {
    const entry = createHubReturn(root, {
      householdId: createHousehold(root, "Home", NOW).id,
      taxYear: 2025,
      label: "Joint 2025",
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        w2s: [{ id: "w1", owner: "primary", employer: "Jordan Example", box1WagesCents: 5_500_000, box2FedWithheldCents: 400_000 }],
      },
      now: NOW,
    });
    activeReturn = { workspaceId: entry.workspaceId, label: entry.label, taxYear: 2025 };
  }
  const app = createApp();
  const win = new Window({ url: options.url ?? "http://127.0.0.1:8787/" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of GLOBALS) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  const requests: string[] = [];
  const downloads: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    if (blob instanceof Blob) downloads.push(blob);
    return "blob:test";
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  vi.spyOn(win.HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    requests.push(`${init.method ?? "GET"} ${path}`);
    const headers = new Headers(init.headers);
    headers.set("host", "127.0.0.1:8787");
    return app.fetch(new Request(`http://127.0.0.1:8787${path}`, { ...init, headers }), { TAXHARNESS_HUB_ROOT: root });
  });
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const reactRoot: Root = createRoot(container);
  await act(async () =>
    reactRoot.render(
      createElement(WorkpaperModal, {
        activeReturn,
        ...(options.syncStatus !== undefined && { syncStatus: options.syncStatus }),
        ...(options.onFlush !== undefined && { onFlush: options.onFlush }),
      }),
    ),
  );
  cleanups.push(async () => {
    await act(async () => reactRoot.unmount());
    await win.happyDOM.close();
    rmSync(base, { recursive: true, force: true });
  });
  const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label)) ?? null;
  const click = async (label: string) => {
    const target = await actUntil(() => button(label));
    await act(async () => target.click());
  };
  const choose = async (bytes: Uint8Array) => {
    const input = await actUntil(() => document.querySelector<HTMLInputElement>('[data-testid="workpaper-file"]'));
    const file = new win.File([bytes], "bundle.zip", { type: "application/zip" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event));
  };
  const verify = async (bytes: Uint8Array) => {
    await choose(bytes);
    return actUntil(() => document.querySelector('[data-testid="workpaper-report"]'));
  };
  return { container, requests, downloads, button, click, choose, verify };
}

async function download(view: Awaited<ReturnType<typeof mount>>, mode: "Redacted" | "Full") {
  const radio = [...document.querySelectorAll("label")].find((label) => label.textContent?.startsWith(mode))?.querySelector("input");
  await act(async () => radio?.click());
  await view.click("Download workpaper ZIP");
  const blob = await actUntil(() => view.downloads.at(-1) ?? null);
  return new Uint8Array(await blob.arrayBuffer());
}

describe("Audit workpaper modal", () => {
  it("stays off non-loopback pages and sends nothing until opened", async () => {
    const page = await mount({ withReturn: true, url: "https://taxharness.example/" });
    expect(page.container.innerHTML).toBe("");
    expect(page.requests).toEqual([]);
  });

  it("asks for a saved Hub return before export but still verifies dropped bundles", async () => {
    const view = await mount({ withReturn: false });
    await view.click("Audit workpapers");
    expect(document.body.textContent).toContain("Save this return to the Returns Hub first");
    expect(view.button("Download workpaper ZIP")).toBeNull();
    const report = await view.verify(new Uint8Array([80, 75, 1, 2]));
    expect(report.textContent).toContain("Failed");
    expect(report.textContent).toContain("not a TaxHarness workpaper ZIP");
  });

  it("verifies any bundle the server accepts and explains the limit for a larger one without sending it", async () => {
    const mib = 1024 * 1024;
    const view = await mount({ withReturn: false });
    await view.click("Audit workpapers");
    const report = await view.verify(new Uint8Array(32 * mib));
    expect(report.textContent).toContain("not a TaxHarness workpaper ZIP");
    const sent = view.requests.length;
    await view.choose(new Uint8Array(32 * mib + 1));
    expect(document.querySelector('[role="status"]')?.textContent).toContain("larger than the 32 MB");
    expect(document.querySelector('[data-testid="workpaper-report"]')).toBeNull();
    expect(view.requests.length).toBe(sent);
  }, 30_000);

  it("exports a redacted bundle and shows every artifact's SHA-256 as verified with zero-cent recomputation", async () => {
    const view = await mount({ withReturn: true });
    await view.click("Audit workpapers");
    const zip = await download(view, "Redacted");
    expect(new TextDecoder("latin1").decode(zip)).not.toContain("Jordan Example");
    const report = await view.verify(zip);
    expect(report.textContent).toContain("Verified");
    expect(report.textContent).toContain("$0.00 drift on every line");
    const read = readCanonicalZip(zip);
    if (!read.ok) throw new Error(read.error);
    for (const entry of read.entries.filter((e) => e.path !== "manifest.json")) {
      const row = [...report.querySelectorAll("tbody tr")].find((tr) => tr.querySelector("th")?.textContent === entry.path);
      expect(row?.textContent).toContain("Verified");
      expect(row?.querySelector("code")?.textContent).toBe(sha(entry.bytes));
    }
  });

  it("flags the exact tampered artifact, and reports cent drift for a resealed result", async () => {
    const view = await mount({ withReturn: true });
    await view.click("Audit workpapers");
    const zip = await download(view, "Full");
    const read = readCanonicalZip(zip);
    if (!read.ok) throw new Error(read.error);
    const receipts = read.entries.find((e) => e.path === "receipts.json")!;
    const original = receipts.bytes;
    receipts.bytes = new TextEncoder().encode(`${new TextDecoder().decode(original)} `);
    const tampered = await view.verify(writeCanonicalZip(read.entries));
    expect(tampered.textContent).toContain("do not match their SHA-256");
    const row = [...tampered.querySelectorAll("tbody tr")].find((tr) => tr.querySelector("th")?.textContent === "receipts.json");
    expect(row?.textContent).toContain("Hash mismatch");
    expect(tampered.textContent).toContain("Recalculation was skipped");
    receipts.bytes = original;
    const result = read.entries.find((e) => e.path === "calculation-result.json")!;
    const parsed = JSON.parse(new TextDecoder().decode(result.bytes));
    parsed.federal.totalTaxCents += 1234;
    result.bytes = new TextEncoder().encode(JSON.stringify(parsed));
    const manifest = read.entries.find((e) => e.path === "manifest.json")!;
    const body = JSON.parse(new TextDecoder().decode(manifest.bytes));
    body.entries = read.entries
      .filter((e) => e.path !== "manifest.json")
      .map((e) => ({ path: e.path, sha256: sha(e.bytes), bytes: e.bytes.length }));
    manifest.bytes = new TextEncoder().encode(JSON.stringify(body));
    const drift = await view.verify(writeCanonicalZip(read.entries));
    expect(drift.textContent).toContain("different amounts");
    expect(drift.querySelector('[data-testid="workpaper-recompute"]')?.textContent).toContain("$12.34 of drift across 1 line");
  });

  it("awaits onFlush before posting to /workpaper", async () => {
    let resolveFlush: ((ok: boolean) => void) | null = null;
    const events: string[] = [];
    const onFlush = vi.fn(() => {
      events.push("flush:start");
      return new Promise<boolean>((resolve) => {
        resolveFlush = (ok) => {
          events.push("flush:end");
          resolve(ok);
        };
      });
    });
    const view = await mount({ withReturn: true, syncStatus: "saving", onFlush });
    await view.click("Audit workpapers");
    await view.click("Download workpaper ZIP");
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(view.requests).toEqual([]);
    expect(view.downloads).toHaveLength(0);
    await act(async () => resolveFlush?.(true));
    await actUntil(() => view.downloads.at(-1) ?? null);
    expect(events).toEqual(["flush:start", "flush:end"]);
    expect(view.requests.some((req) => req.startsWith("POST /api/hub/workspaces/") && req.endsWith("/workpaper"))).toBe(true);
  });

  it("aborts export with an inline notice without calling /workpaper when onFlush returns false or throws", async () => {
    const outcomes: (() => Promise<boolean>)[] = [
      async () => false,
      async () => {
        throw new Error("flush failed");
      },
    ];
    for (const onFlush of outcomes) {
      const view = await mount({ withReturn: true, syncStatus: "saved", onFlush });
      await view.click("Audit workpapers");
      await view.click("Download workpaper ZIP");
      const notice = await actUntil(() => {
        const text = document.querySelector('[role="status"]')?.textContent?.trim() ?? "";
        return text.length > 0 ? text : null;
      });
      expect(notice).toContain("not saved to the Returns Hub");
      expect(view.requests).toEqual([]);
      expect(view.downloads).toHaveLength(0);
      for (const cleanup of cleanups.splice(0)) await cleanup();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("blocks export with an inline notice without calling /workpaper for unhealthy syncStatus values", async () => {
    const blockedStatuses: HubSyncStatus[] = ["blocked", "conflict", "filed", "missing", "retrying"];
    for (const syncStatus of blockedStatuses) {
      const onFlush = vi.fn(async () => true);
      const view = await mount({ withReturn: true, syncStatus, onFlush });
      await view.click("Audit workpapers");
      await view.click("Download workpaper ZIP");
      const notice = document.querySelector('[role="status"]')?.textContent?.trim() ?? "";
      expect(notice).toContain("before exporting workpapers");
      expect(onFlush).not.toHaveBeenCalled();
      expect(view.requests).toEqual([]);
      expect(view.downloads).toHaveLength(0);
      for (const cleanup of cleanups.splice(0)) await cleanup();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});
