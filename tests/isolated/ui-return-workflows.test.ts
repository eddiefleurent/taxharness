import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { clearDraft, type DraftStorage, loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { CountInput, MoneyInput, parseMoneyDraft, TextInput } from "../../src/ui/review/ReviewInputs.js";
import * as coldLoad from "../../src/ui/shared/cold-load.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { runProperty } from "../helpers/property-harness.js";
import { makeWorkspaceSampleReady } from "../helpers/ui-ready-harness.js";
import { deferred, mountDom, setValue } from "../helpers/ui-return-workflows-helpers.js";

describe("async calc race, export disabling, and retry state", () => {
  it("commits options synchronously, ignores stale async calculations, disables export when result is null, and offers retry on failure", async () => {
    const caDeferred = deferred<ReturnType<typeof calculateReturn>>();
    const nyDeferred = deferred<ReturnType<typeof calculateReturn>>();
    const nyRetryDeferred = deferred<ReturnType<typeof calculateReturn>>();
    let callNum = 0;

    vi.spyOn(coldLoad, "initialResultFor").mockImplementation((input) =>
      input && (input.state === "CA" || input.state === "NY") ? null : input ? calculateReturn({ ...input, state: "none" }) : null,
    );
    vi.spyOn(coldLoad, "calculateReturnAsync").mockImplementation(() => {
      callNum += 1;
      if (callNum === 1) return caDeferred.promise;
      if (callNum === 2) return nyDeferred.promise;
      return nyRetryDeferred.promise;
    });

    const dom = await mountDom(createElement(Workspace, { startWithSample: true, focusUpload: false, onHome: () => undefined }));
    const stateSelect = dom.container.querySelector('select[aria-label="State"]') as unknown as HTMLSelectElement;
    const exportBtn = () => dom.container.querySelector('[data-testid="export-filing-pdf"]') as HTMLButtonElement;
    const export8949Btn = () => dom.container.querySelector('[data-testid="export-form-8949"]') as HTMLButtonElement;
    const readyInput = { ...SAMPLE_2025_INPUT, roundingMode: "wholeDollar" as const, federalDependentCredits: { dependents: [] } };
    await makeWorkspaceSampleReady(dom.win, dom.container);

    await act(async () => setValue(dom.win, stateSelect as unknown as Element, "CA", "select"));
    expect(stateSelect.value).toBe("CA");
    expect(exportBtn().disabled).toBe(true);
    expect(export8949Btn().disabled).toBe(true);
    expect(dom.container.textContent).toContain("Calculating return");

    await act(async () => setValue(dom.win, stateSelect as unknown as Element, "NY", "select"));
    expect(stateSelect.value).toBe("NY");

    const baseResult = calculateReturn({ ...readyInput, state: "none" });
    await act(async () => {
      caDeferred.resolve({
        ...baseResult,
        state: { ...baseResult.state, code: "CA", name: "California", formName: "Form 540", status: "calculated" },
      });
      await Promise.resolve();
    });
    expect(stateSelect.value).toBe("NY");
    expect(exportBtn().disabled).toBe(true);

    await act(async () => {
      nyDeferred.reject(new Error("Offline state module error"));
      await Promise.resolve();
    });
    expect(dom.container.textContent).toContain("Offline state module error");
    expect(exportBtn().disabled).toBe(true);
    const retryBtn = dom.container.querySelector('[data-testid="retry-calculation"]') as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();
    await act(async () => retryBtn.click());
    await act(async () => {
      nyRetryDeferred.resolve({
        ...baseResult,
        state: { ...baseResult.state, code: "NY", name: "New York", formName: "Form IT-201", status: "calculated" },
      });
      await Promise.resolve();
    });
    expect(exportBtn().disabled).toBe(false);
    expect(export8949Btn().disabled).toBe(false);
  });

  it("disables ReturnBar export buttons when hasResult is false even with hasReturn true", () => {
    const html = renderToStaticMarkup(
      createElement(ReturnBar, {
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
        roundingMode: "cents",
        loading: false,
        hasReturn: true,
        hasResult: false,
        calculating: true,
        exportMode: "ready",
        busy: null,
        onOptionsChange: () => undefined,
        onExport: () => undefined,
        onExport8949: () => undefined,
      }),
    );
    expect(html).toContain("Calculating…");
    expect(html.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("ReviewInputs sync/parsing and draft validation", () => {
  it("parses money with BigInt, normalizes -0 to 0, rejects negative unsigned, and syncs external prop changes", async () => {
    runProperty({
      name: "parseMoneyDraft integer exactness",
      runs: 60,
      baseSeed: 0xf3b0_0001,
      generate: (rng) => ({ whole: rng.int(0, 999_999_999), cents: rng.int(0, 99), signed: rng.bool() }),
      check: ({ whole, cents, signed }) => {
        const formatted = `$${whole.toLocaleString("en-US")}.${String(cents).padStart(2, "0")}`;
        expect(parseMoneyDraft(` ${formatted} `, { signed })).toEqual({ ok: true, value: whole * 100 + cents });
        const neg = parseMoneyDraft(`-${formatted}`, { signed });
        if (!signed) expect(neg).toEqual({ ok: false });
        else expect(neg).toEqual({ ok: true, value: whole === 0 && cents === 0 ? 0 : -(whole * 100 + cents) });
      },
    });
    const zero = parseMoneyDraft("-0.00", { signed: true });
    expect(zero.ok && Object.is(zero.value, 0)).toBe(true);
    expect(parseMoneyDraft("90071992547409.91")).toEqual({ ok: true, value: Number.MAX_SAFE_INTEGER });

    const onChange = vi.fn();
    const dom = await mountDom(createElement(MoneyInput, { label: "Amount", value: 1000, onChange }));
    const input = dom.container.querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("10.00");
    await dom.render(createElement(MoneyInput, { label: "Amount", value: 2500, onChange }));
    expect(input.value).toBe("25.00");

    const textDom = await mountDom(createElement(TextInput, { label: "Desc", value: "A", onChange: () => undefined }));
    await textDom.render(createElement(TextInput, { label: "Desc", value: "B", onChange: () => undefined }));
    expect((textDom.container.querySelector("input") as HTMLInputElement).value).toBe("B");

    const countDom = await mountDom(createElement(CountInput, { label: "Months", value: 6, max: 12, onChange }));
    await act(async () => setValue(countDom.win, countDom.container.querySelector("input")!, "13"));
    expect(countDom.container.querySelector("input")!.getAttribute("aria-invalid")).toBe("true");
    expect(countDom.container.textContent).toContain("0 to 12");
  });

  it("fails closed on corrupted/stale drafts in loadDraft without deleting them", () => {
    const entries = new Map<string, string>();
    const storage: DraftStorage = {
      getItem: (k) => entries.get(k) ?? null,
      setItem: (k, v) => void entries.set(k, v),
      removeItem: (k) => void entries.delete(k),
    };
    saveDraft(
      {
        taxInput: { ...SAMPLE_2025_INPUT },
        options: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
        confirmations: {},
        importWarnings: [],
      },
      storage,
    );
    expect(loadDraft(storage)).not.toBeNull();

    const envelope = JSON.parse(entries.get(draftKeyForOwner(DEVICE_OWNER)) ?? "{}") as Record<string, unknown>;
    entries.set(
      draftKeyForOwner(DEVICE_OWNER),
      JSON.stringify({
        ...envelope,
        draft: {
          taxInput: { taxYear: 2019, w2s: "bad" },
          options: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
        },
      }),
    );
    expect(loadDraft(storage)).toBeNull();
    expect(entries.size).toBe(1);
    clearDraft(DEVICE_OWNER, storage);
  });
});
