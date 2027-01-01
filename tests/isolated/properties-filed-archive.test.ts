import { createHash } from "node:crypto";
import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";
import { AmendPanel } from "../../src/ui/amend/AmendPanel.js";
import { createArchive, deleteArchive, listArchives, loadArchive, readArchive, saveArchive } from "../../src/ui/amend/filed-archive.js";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { FilingTracker } from "../../src/ui/review/FilingTracker.js";
import { recordPacket } from "../../src/ui/shared/packet-digests.js";
import { canonicalJson } from "../../src/workspace/return-snapshot.js";

function single(n: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "NC",
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: n }],
  });
}
it("keeps filed copies independent of draft edits, other owners and years", async () => {
  const win = new Window();
  const store = win.localStorage;
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 5000000 }), async (n) => {
      const input = single(n);
      const result = calculateReturn(input);
      const data = await createArchive(input, result);
      const id = data.body.id;
      saveArchive(store, "a", data);
      saveArchive(store, "a:b", data);
      input.form1099Ints.splice(0);
      store.setItem(draftKeyForOwner("a"), JSON.stringify(input));
      expect(() => saveArchive(store, "a", data)).toThrow();
      expect(listArchives(store, "a", 2025)).toEqual([id]);
      expect(listArchives(store, "a", 2024)).toEqual([]);
      expect((await loadArchive(store, "a", 2025, id)).body.input).toEqual(single(n));
      deleteArchive(store, "a", 2025, id);
      expect(listArchives(store, "a", 2025)).toEqual([]);
      expect(await loadArchive(store, "a:b", 2025, id)).toEqual(data);
      deleteArchive(store, "a:b", 2025, id);
    }),
    { numRuns: 10 },
  );
  await win.happyDOM.close();
});
it("hashes actual packet bytes and rejects changed data and wrong years", async () => {
  const input = single(100000);
  const result = calculateReturn(input);
  recordPacket(result, "packet", new Blob(["abc"]));
  const data = await createArchive(input, result);
  expect(data.body.packetLines).toContainEqual({ form: "Form 1040", line: "11a", amountCents: 100000 });
  expect(data.body.packets.packet).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  await expect(readArchive(JSON.stringify(data), 2024)).rejects.toThrow();
  for (const raw of [
    "{",
    JSON.stringify({ ...data, checksum: "0".repeat(64) }),
    JSON.stringify(data).replace("Bank", "Other"),
    JSON.stringify(data).replace('"1":100000', '"1":200000'),
  ])
    await expect(readArchive(raw, 2025)).rejects.toThrow();
});
it("loads legacy archives whose frozen values omit irc1341CreditCents", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 5000000 }), async (n) => {
      const input = single(n);
      const current = await createArchive(input, calculateReturn(input));
      const { irc1341CreditCents: _added, ...legacyValues } = current.body.values;
      const legacyBody = { ...current.body, values: legacyValues };
      const raw = JSON.stringify({ body: legacyBody, checksum: createHash("sha256").update(canonicalJson(legacyBody)).digest("hex") });
      const loaded = await readArchive(raw, 2025);
      const { irc1341CreditCents, ...rest } = loaded.body.values;
      expect(irc1341CreditCents).toBe(0);
      expect(rest).toEqual(legacyValues);
      expect(loaded.body.id).toBe(current.body.id);
      const reopened = await readArchive(JSON.stringify(loaded), 2025);
      expect(reopened).toEqual(loaded);
      expect(reopened.checksum).toBe(current.checksum);
    }),
    { numRuns: 10 },
  );
});
it("uses frozen values even if today's engine computes a different baseline and honors adjustments", async () => {
  const original = single(90000);
  const data = await createArchive(original, calculateReturn(single(100000)), "older");
  const corrected = single(115000);
  const raw = { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true };
  const report = calculateAmendment(
    corrected,
    raw,
    (i) => {
      expect(i).toBe(corrected);
      return calculateReturn(i);
    },
    data.body.values,
  );
  expect(report.rows[0]).toEqual({ line: "1", originalCents: 100000, changeCents: 15000, correctedCents: 115000 });
  expect(
    calculateAmendment(corrected, { ...raw, previouslyAdjusted: true, adjusted: single(110000) }, calculateReturn, data.body.values).rows[0]
      ?.changeCents,
  ).toBe(5000);
});
it("selects a saved filing and flags its older engine in the amendment panel", async () => {
  const win = new Window();
  vi.stubGlobal("window", win);
  vi.stubGlobal("Event", win.Event);
  vi.stubGlobal("FormData", win.FormData);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const node = document.createElement("div");
  const root = createRoot(node);
  try {
    const input = single(100000);
    const result = calculateReturn(input);
    await act(async () =>
      root.render(createElement(FilingTracker, { input, result, progress: { federal: "accepted" }, onChange: () => undefined })),
    );
    const save = Array.from(node.querySelectorAll("button")).find((button) => button.textContent.includes("Save local archive"));
    if (!save) throw new Error("No archive action for accepted return");
    await act(async () => {
      save.click();
      await vi.waitFor(() => expect(listArchives(win.localStorage, DEVICE_OWNER, 2025)).toHaveLength(1));
    });
    expect(node.textContent).toContain("Download filed archive");
    const data = await createArchive(single(90000), calculateReturn(single(80000)), "earlier-build");
    saveArchive(win.localStorage, DEVICE_OWNER, data);
    await act(async () => root.render(createElement(AmendPanel, { input, result })));
    const select = node.querySelector("select");
    if (!select) throw new Error("Missing archive picker");
    await act(async () => {
      select.value = data.body.id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(node.textContent).toContain("Engine earlier-build");
    expect(node.textContent).toContain("Engine version changed");
    expect(node.querySelector('[name="original"]')).toBeNull();
    const form = node.querySelector("form");
    const checkbox = node.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!form || !checkbox) throw new Error("Missing comparison form");
    for (const [name, value] of Object.entries({
      adjusted: "no",
      paid: "0",
      overpayment: "0",
      reason: "income",
      state_paid_NC: "0",
      state_overpayment_NC: "0",
    })) {
      const field = form.querySelector(`[name="${name}"]`);
      if (!field || !("value" in field)) throw new Error("Missing comparison field");
      field.value = value;
    }
    await act(async () => checkbox.click());
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(Array.from(node.querySelectorAll("tbody tr:first-child td"), (cell) => cell.textContent).slice(0, 3)).toEqual([
      "$800.00",
      "$200.00",
      "$1,000.00",
    ]);
    expect(node.textContent).not.toContain("taxharness_amend_return");
    expect(node.textContent).not.toContain("outputDir");
    expect(node.textContent).toContain("corrected Form 1040, changed schedules in IRS attachment order, and a pre-filing checklist");
    expect(node.textContent).toContain("Download each changed state amendment packet above");

    const downloadBtn = node.querySelector<HTMLButtonElement>('[data-testid="download-1040x-pdf"]');
    if (!downloadBtn) throw new Error("Missing Download Form 1040-X amendment packet button");
    expect(downloadBtn.textContent).toContain("Download Form 1040-X amendment packet");

    const stateBtn = node.querySelector<HTMLButtonElement>('[data-testid="download-state-amendment-nc"]');
    if (!stateBtn) throw new Error("Missing Download NC amendment packet button");
    expect(stateBtn.textContent).toContain("Download NC amendment packet");

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "form_1040x_template_unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "state_amendment_packet_not_found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    await act(async () => {
      downloadBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/export/pdf?form=1040x");
    const alert = node.querySelector('[data-testid="amend-export-error"]');
    expect(alert?.textContent).toContain("Form 1040-X PDF template is unavailable");

    await act(async () => {
      stateBtn.click();
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("/api/export/pdf?form=1040x&state=NC");
    const stateAlert = node.querySelector('[data-testid="amend-export-error"]');
    expect(stateAlert?.textContent).toContain("No changed state amendment packet is available");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    await win.happyDOM.close();
  }
});
