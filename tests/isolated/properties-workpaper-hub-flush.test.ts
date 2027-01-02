import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { readHubReturnInput } from "../../src/workspace/hub.js";
import { actUntil } from "../helpers/act-settle.js";
import { byTestId, createHubWorkbench, HUB_RETURN, press, pressButton, typeWages, waitFor } from "../helpers/hub-workbench-harness.js";

afterEach(() => {
  vi.restoreAllMocks();
});

function storedWages(root: string, id: string): number | undefined {
  const read = readHubReturnInput(root, id);
  if (!read.ok) throw new Error(read.error);
  const { w2s } = read.value.input;
  return Array.isArray(w2s) ? w2s[0]?.box1WagesCents : undefined;
}

describe("workpaper ZIP export flushes pending Hub edits and guards sync status", () => {
  it("flushes a debounced edit within the 600ms autosave window to disk and includes it in the exported ZIP", async () => {
    const editedCases = [
      { dollarsText: "72500", cents: 72_500_00 },
      { dollarsText: "84250", cents: 84_250_00 },
    ];
    for (const { dollarsText, cents } of editedCases) {
      const hub = createHubWorkbench();
      const id = hub.create("Workpaper Flush");
      const downloads: Blob[] = [];
      await hub.mount();
      vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
        if (blob && "arrayBuffer" in blob) downloads.push(blob);
        return "blob:workpaper-test";
      });
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
      vi.spyOn(hub.win.HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

      await hub.open(id);
      await waitFor(() => byTestId("hub-sync-status")?.dataset.status === "saved");
      expect(storedWages(hub.root, id)).toBe(60_000_00);

      await typeWages(dollarsText);
      expect(storedWages(hub.root, id)).toBe(60_000_00);

      await pressButton("1. Documents");
      expect(storedWages(hub.root, id)).toBe(60_000_00);
      await press(() => byTestId("workpaper-open"));
      const fullRadio = await actUntil(
        () =>
          [...document.querySelectorAll("label")].find((label) => label.textContent?.startsWith("Full"))?.querySelector("input") ?? null,
      );
      await act(async () => fullRadio.click());
      await press(() => byTestId("workpaper-export"));

      const blob = await actUntil(() => downloads.at(-1) ?? null, 5000);
      expect(storedWages(hub.root, id)).toBe(cents);

      const patchIndex = hub.requests.lastIndexOf(`PATCH /api/hub/workspaces/${id}`);
      const workpaperIndex = hub.requests.lastIndexOf(`POST /api/hub/workspaces/${id}/workpaper`);
      expect(patchIndex).toBeGreaterThanOrEqual(0);
      expect(workpaperIndex).toBeGreaterThan(patchIndex);

      const zip = readCanonicalZip(new Uint8Array(await blob.arrayBuffer()));
      if (!zip.ok) throw new Error(zip.error);
      const snapshotEntry = zip.entries.find((entry) => entry.path === "return-snapshot.taxharness.json");
      const resultEntry = zip.entries.find((entry) => entry.path === "calculation-result.json");
      if (!snapshotEntry || !resultEntry) throw new Error("missing expected workpaper entries");

      const snapshot = JSON.parse(new TextDecoder().decode(snapshotEntry.bytes)) as { taxInput: TaxReturnInputDraft };
      const exportedResult = JSON.parse(new TextDecoder().decode(resultEntry.bytes)) as { federal: { totalTaxCents: number } };
      expect(snapshot.taxInput.w2s?.[0]?.box1WagesCents).toBe(cents);

      const oracle = calculateReturn({ ...HUB_RETURN, w2s: (HUB_RETURN.w2s ?? []).map((w2) => ({ ...w2, box1WagesCents: cents })) });
      expect(exportedResult.federal.totalTaxCents).toBe(oracle.federal.totalTaxCents);

      await hub.leavePage();
    }
  }, 30_000);

  it("refuses to export a stale workpaper ZIP when the Hub server is offline and sync is retrying", async () => {
    const hub = createHubWorkbench();
    const id = hub.create("Offline Guard");
    const downloads: Blob[] = [];
    await hub.mount();
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      if (blob instanceof Blob) downloads.push(blob);
      return "blob:workpaper-test";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(hub.win.HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    await hub.open(id);
    await waitFor(() => byTestId("hub-sync-status")?.dataset.status === "saved");

    hub.server.offline = true;
    await typeWages("91000");
    await waitFor(() => byTestId("hub-sync-status")?.dataset.status === "retrying");

    await pressButton("1. Documents");
    await pressButton("Audit workpapers");
    await press(() => byTestId("workpaper-export"));

    const statusText = document.querySelector('[data-testid="workpaper-modal"] [role="status"]')?.textContent?.trim() ?? "";
    expect(statusText).toContain("before exporting workpapers");
    expect(downloads).toHaveLength(0);
    expect(hub.requests.some((req) => req.endsWith("/workpaper"))).toBe(false);
    expect(storedWages(hub.root, id)).toBe(60_000_00);

    await hub.leavePage();
  }, 20_000);
});
