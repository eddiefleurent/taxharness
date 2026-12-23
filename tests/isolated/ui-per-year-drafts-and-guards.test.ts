import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { DRAFT_SCHEMA_VERSION, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { listSavedDraftYears, readDraftEnvelopeState } from "../../src/ui/draft/draft-resume.js";
import { DRAFT_V2_SCHEMA_VERSION, legacyV2DraftKeyForOwner } from "../../src/ui/draft/draft-slot-keys.js";
import { loadDraft, loadDraftResult, saveDraft } from "../../src/ui/draft/draft-store.js";
import { DRAFT_SAVE_DEBOUNCE_MS } from "../../src/ui/draft/use-debounced-draft-save.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import {
  BASE_WORKSPACE_PROPS,
  buttonByText,
  changeSelect,
  cleanupDoms,
  createDom,
  type DomHandle,
  DRAFT_2024,
  DRAFT_2025,
  dispatchBeforeUnload,
  OPTIONS_2024,
  OPTIONS_2025,
  selectByLabel,
  stubApiFetch,
  waitFor,
} from "../helpers/per-year-drafts-dom.js";

afterEach(cleanupDoms);

describe("Per-year v3 drafts, migration, and extended payloads", () => {
  it("migrates a valid v2 envelope into the matching v3 year slot and fails closed on corrupt/future v3 slots", () => {
    const dom = createDom();
    const v2Key = legacyV2DraftKeyForOwner("user-a");
    dom.win.localStorage.setItem(
      v2Key,
      JSON.stringify({
        schemaVersion: DRAFT_V2_SCHEMA_VERSION,
        ownerId: "user-a",
        savedAt: "2026-02-01T00:00:00.000Z",
        isSample: false,
        draft: { taxInput: DRAFT_2024, options: OPTIONS_2024, confirmations: {}, importWarnings: [], answers: { jobs: "1" } },
      }),
    );

    const restored = loadDraft(dom.win.localStorage, null, { ownerId: "user-a", taxYear: 2024 });
    expect(restored?.options.taxYear).toBe(2024);
    expect(restored?.taxInput?.w2s?.[0]?.employer).toBe("Beta 2024 LLC");
    expect(restored?.answers).toEqual({ jobs: "1" });
    expect(dom.win.localStorage.getItem(v2Key)).toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a", 2024))).not.toBeNull();
    expect(listSavedDraftYears("user-a", dom.win.localStorage)).toEqual([2024]);

    const futureKey = draftKeyForOwner("user-a", 2025);
    const futureRaw = JSON.stringify({
      schemaVersion: DRAFT_SCHEMA_VERSION + 1,
      ownerId: "user-a",
      taxYear: 2025,
      savedAt: "2026-02-02T00:00:00.000Z",
      isSample: false,
      draft: { taxInput: DRAFT_2025, options: OPTIONS_2025 },
    });
    dom.win.localStorage.setItem(futureKey, futureRaw);

    const failed = loadDraftResult(dom.win.localStorage, null, { ownerId: "user-a", taxYear: 2025 });
    expect(failed.draft).toBeNull();
    expect(failed.corrupt).toBe(true);
    expect(failed.reason).toBe("unsupported_version");
    expect(dom.win.localStorage.getItem(futureKey)).toBe(futureRaw);
  });

  it("persists pre-return planning state (taxInput: null), importSources, and audit without raw PDF bytes", () => {
    const dom = createDom();
    const savedAt = saveDraft(
      {
        taxInput: null,
        options: OPTIONS_2025,
        confirmations: {},
        importWarnings: [],
        answers: { jobs: "2" },
        expectedIncomeTypes: ["w2", "1099-int"],
        inventory: [{ form: "primaryW2", issuer: "Acme", status: "waiting" }],
        importSources: {
          records: { w2s: { 0: { uploadIndex: 0, physicalPage: 1 } }, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
          unreadDocs: { "broker.pdf": 2 },
        },
        audit: [
          {
            filename: "w2.pdf",
            pageIndex: 0,
            triage: { formType: "w2", formTypeConfidence: 0.99, route: "text", model: "local", costUsd: 0 },
            totalCostUsd: 0,
            skippedAsNoise: false,
            modelUsed: "local",
            escalated: false,
            recordsExtracted: 1,
          },
        ],
      },
      dom.win.localStorage,
      { ownerId: "user-a", isSample: false },
    );
    expect(savedAt).not.toBeNull();

    const raw = dom.win.localStorage.getItem(draftKeyForOwner("user-a", 2025)) ?? "";
    expect(raw.includes("privacyConsent")).toBe(false);
    expect(raw.includes("uploads")).toBe(false);

    const loaded = loadDraft(dom.win.localStorage, null, { ownerId: "user-a", taxYear: 2025 });
    expect(loaded?.taxInput).toBeNull();
    expect(loaded?.answers).toEqual({ jobs: "2" });
    expect(loaded?.expectedIncomeTypes).toEqual(["w2", "1099-int"]);
    expect(loaded?.inventory).toEqual([{ form: "primaryW2", issuer: "Acme", status: "waiting" }]);
    expect(loaded?.importSources?.records?.w2s[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });
    expect(loaded?.importSources?.unreadDocs).toEqual({ "broker.pdf": 2 });
    expect(loaded?.audit?.[0]?.filename).toBe("w2.pdf");
  });

  it("shows a visible recovery notice when a corrupt v3 draft fails closed on workspace mount", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    dom.win.localStorage.setItem(draftKeyForOwner("user-a", 2025), "{corrupt-json");

    await act(async () =>
      dom.root.render(
        createElement(Workspace, { ...BASE_WORKSPACE_PROPS, ownerId: "user-a", canAutoRestore: true, resumeRequested: true }),
      ),
    );

    await waitFor(() => dom.container.querySelector('[data-testid="draft-recovery-notice"]') !== null);
    expect(dom.container.querySelector('[data-testid="draft-recovery-notice"]')?.textContent).toContain("could not be read");
    expect(readDraftEnvelopeState("user-a", dom.win.localStorage, null, 2025).corrupt).toBe(true);
  });
});

describe("Per-year switching, saved-year markers, and unsaved switch guard", () => {
  it("switches between 2025 and 2024 drafts independently and marks saved years in the selector", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft(
      {
        taxInput: DRAFT_2025,
        options: OPTIONS_2025,
        confirmations: {},
        importWarnings: [],
        answers: { jobs: "2" },
        filingProgress: { federal: "accepted" },
      },
      dom.win.localStorage,
      { ownerId: "user-a", isSample: false },
    );
    saveDraft(
      {
        taxInput: DRAFT_2024,
        options: OPTIONS_2024,
        confirmations: {},
        importWarnings: [],
        answers: { jobs: "1" },
        filingProgress: { federal: "pending" },
      },
      dom.win.localStorage,
      { ownerId: "user-a", isSample: false },
    );

    await act(async () =>
      dom.root.render(
        createElement(Workspace, { ...BASE_WORKSPACE_PROPS, ownerId: "user-a", canAutoRestore: true, resumeRequested: true }),
      ),
    );

    await waitFor(() => dom.container.querySelector('[data-testid="draft-saved-badge"]') !== null);
    const yearSelect = selectByLabel(dom.container, "Tax year");
    const optionLabels = [...yearSelect.options].map((option) => option.textContent);
    expect(optionLabels).toContain("2025 (Saved)");
    expect(optionLabels).toContain("2024 (Saved)");

    await act(async () => {
      changeSelect(yearSelect, "2024");
    });

    await waitFor(() => yearSelect.value === "2024");
    expect(dom.container.querySelector('[data-testid="draft-saved-badge"]')?.textContent).toBe("Saved on this device");
    expect(loadDraft(dom.win.localStorage, null, { ownerId: "user-a", taxYear: 2025 })?.taxInput?.w2s?.[0]?.employer).toBe(
      "Alpha 2025 Corp",
    );
    expect(loadDraft(dom.win.localStorage, null, { ownerId: "user-a", taxYear: 2024 })?.taxInput?.w2s?.[0]?.employer).toBe("Beta 2024 LLC");
  });

  it("prompts before discarding unsaved in-memory work when switching tax years", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");

    await act(async () => dom.root.render(createElement(Workspace, { ...BASE_WORKSPACE_PROPS, ownerId: "user-a", canAutoRestore: false })));
    await waitFor(() => [...dom.container.querySelectorAll("button")].some((btn) => btn.textContent?.trim() === "Start blank return"));
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await waitFor(() => dom.container.querySelector('select[aria-label="Tax year"]') !== null);
    const yearSelect = selectByLabel(dom.container, "Tax year");

    await act(async () => {
      changeSelect(yearSelect, "2024");
    });

    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === true);
    expect(yearSelect.value).toBe("2025");

    await act(async () => buttonByText(dom.container, "Cancel").click());
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === false);
    expect(yearSelect.value).toBe("2025");

    await act(async () => {
      changeSelect(yearSelect, "2024");
    });
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === true);
    await act(async () => buttonByText(dom.container, "Discard & switch to 2024").click());
    await waitFor(() => yearSelect.value === "2024");
  });
});

describe("Sign-out confirmation dialog and beforeunload guard", () => {
  it("registers beforeunload warning for unsaved edits and pending debounced writes, and clears it once saved", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");

    await act(async () => dom.root.render(createElement(Workspace, { ...BASE_WORKSPACE_PROPS, ownerId: "user-a", canAutoRestore: false })));
    await waitFor(() => [...dom.container.querySelectorAll("button")].some((btn) => btn.textContent?.trim() === "Start blank return"));
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await waitFor(() => dom.container.querySelector('select[aria-label="Filing status"]') !== null);

    const unsavedEvent = dispatchBeforeUnload(dom.win);
    expect(unsavedEvent.defaultPrevented).toBe(true);

    await waitFor(() => dom.container.querySelector('[data-testid="draft-opt-in"]') !== null);
    await act(async () => buttonByText(dom.container, "Keep this return on this device").click());
    await waitFor(() => dom.container.querySelector('[data-testid="draft-saved-badge"]') !== null);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, DRAFT_SAVE_DEBOUNCE_MS + 100));
    });
    const savedEvent = dispatchBeforeUnload(dom.win);
    expect(savedEvent.defaultPrevented).toBe(false);

    const statusSelect = selectByLabel(dom.container, "Filing status");
    await act(async () => {
      changeSelect(statusSelect, "single");
    });
    const pendingWriteEvent = dispatchBeforeUnload(dom.win);
    expect(pendingWriteEvent.defaultPrevented).toBe(true);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, DRAFT_SAVE_DEBOUNCE_MS + 100));
    });
    const flushedEvent = dispatchBeforeUnload(dom.win);
    expect(flushedEvent.defaultPrevented).toBe(false);
  });

  const seedOwnerDraft = (dom: DomHandle, ownerId: string, taxInput: TaxReturnInputDraft, options: ReturnOptions) =>
    saveDraft({ taxInput, options, confirmations: {}, importWarnings: [] }, dom.win.localStorage, { ownerId, isSample: false });

  it("prompts before switching tax years when opted in and browser storage becomes unavailable", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    seedOwnerDraft(dom, "user-a", DRAFT_2025, OPTIONS_2025);

    await act(async () =>
      dom.root.render(
        createElement(Workspace, { ...BASE_WORKSPACE_PROPS, ownerId: "user-a", canAutoRestore: true, resumeRequested: true }),
      ),
    );
    await waitFor(() => dom.container.querySelector('[data-testid="draft-saved-badge"]') !== null);

    const setItemSpy = vi.spyOn(dom.win.localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    await act(async () => changeSelect(selectByLabel(dom.container, "Filing status"), "single"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, DRAFT_SAVE_DEBOUNCE_MS + 100));
    });

    const yearSelect = selectByLabel(dom.container, "Tax year");
    setItemSpy.mockClear();
    await act(async () => changeSelect(yearSelect, "2024"));
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === true);
    expect(dom.container.textContent).toContain("Browser storage is unavailable");
    expect(yearSelect.value).toBe("2025");

    await act(async () => buttonByText(dom.container, "Cancel").click());
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === false);
    expect(yearSelect.value).toBe("2025");
    expect(selectByLabel(dom.container, "Filing status").value).toBe("single");

    await act(async () => changeSelect(yearSelect, "2024"));
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === true);
    await act(async () => buttonByText(dom.container, "Discard & switch to 2024").click());
    await waitFor(() => yearSelect.value === "2024");
    expect(setItemSpy).not.toHaveBeenCalled();
  });
});
