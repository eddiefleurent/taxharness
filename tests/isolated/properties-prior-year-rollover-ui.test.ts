import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { type FiledPacketDraft, FiledPacketDraftSchema } from "../../src/tax/index.js";
import { type DraftStorage, loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { PriorYearRolloverModal } from "../../src/ui/hub/PriorYearRolloverModal.js";
import {
  classifiedPriorYearPdf,
  isPriorYearReturnPdf,
  markLedgerReviewed,
  previewPriorYearRollover,
} from "../../src/ui/hub/prior-year-rollover.js";

const mounted: Root[] = [];
let win: Window;

async function mount(el: ReactElement): Promise<HTMLElement> {
  win = new Window({ url: "http://127.0.0.1:4173/" });
  for (const [key, value] of Object.entries({
    window: win,
    document: win.document,
    navigator: win.navigator,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    FormData: win.FormData,
    Blob: win.Blob,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    SVGElement: win.SVGElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const node = document.createElement("div");
  document.body.appendChild(node);
  const root = createRoot(node);
  mounted.push(root);
  await act(async () => {
    root.render(el);
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  return node;
}

afterEach(async () => {
  for (const root of mounted.splice(0)) await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

function button(node: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(node.querySelectorAll("button")).find((b) => b.textContent?.includes(text));
  if (!found) throw new Error(`No button ${text}`);
  return found;
}

async function click(element: HTMLElement | null) {
  if (!element) throw new Error("missing element");
  await act(async () => {
    element.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
}

const extracted = {
  taxYear: 2024,
  confirmed: false,
  lines: [
    {
      form: "Form 1040",
      line: "24",
      amountCents: 1_200_000,
      evidence: { page: 2, printedLabel: "Total tax", legibility: "clear", sourceKind: "local_mcp" },
    },
  ],
  warnings: [],
  carryovers: {
    shortTermLossCarryforwardCents: 250_000,
    amtCreditCarryforwardCents: 80_000,
    safeHarbor: { priorYearAgiCents: 9_000_000, priorYearTaxCents: 1_200_000, priorYearFilingStatus: "single" },
  },
};

const blank: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "TX", roundingMode: "cents" };

describe("prior-year rollover review drawer", () => {
  it("keeps the draft local and marks the ledger reviewed only after the user checks each balance", async () => {
    const applied: Array<[TaxReturnInputDraft, FiledPacketDraft]> = [];
    const closed: string[] = [];
    const fetchSpy = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ draft: extracted }));
    const file = new File([new Uint8Array([37, 80, 68, 70, 45])], "2024 Form 1040.pdf", { type: "application/pdf", lastModified: 0 });
    const node = await mount(
      createElement(PriorYearRolloverModal, {
        file,
        targetTaxYear: 2025,
        taxInput: blank,
        onApply: (next, draft) => applied.push([next, draft]),
        onClose: () => closed.push("close"),
      }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const title = document.getElementById(dialog?.getAttribute("aria-labelledby") ?? "");
    expect(title?.textContent).toBe("Start 2025 from your filed 2024 return");
    const input = document.querySelector("textarea");
    if (!input) throw new Error("Missing draft input");
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, JSON.stringify(extracted));
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(document.querySelector('[data-testid="prior-year-rollover-review"]')).toBeNull();
    await click(document.querySelector<HTMLElement>('[data-testid="filed-evidence"] input[type="checkbox"]'));
    await click(button(document, "Confirm extracted lines"));
    const review = document.querySelector('[data-testid="prior-year-rollover-review"]');
    expect(review?.textContent).toContain("Short-term capital loss carryover");
    expect(review?.textContent).toContain("Prior-year minimum tax credit (Form 8801)");
    expect(review?.textContent).toContain("From your filed 2024 return, not reviewed yet");
    expect(review?.textContent).toContain("100% of last year's tax");
    const apply = () => button(document, "Add to my 2025 return");
    expect(apply().disabled).toBe(true);
    await click(document.querySelector<HTMLElement>('[data-testid="prior-year-rollover-reviewed"]'));
    expect(document.querySelector('[data-testid="prior-year-rollover-review"]')?.textContent).toContain("Reviewed by you");
    await click(apply());
    expect(applied).toHaveLength(1);
    const [next, draft] = applied[0] ?? [];
    expect(draft?.taxYear).toBe(2024);
    expect(next?.carryoverLedger?.reviewed).toBe(true);
    expect(next?.carryoverLedger?.entries.map((row) => [row.kind, row.amountCents, row.provenance])).toEqual([
      ["shortTerm", 250_000, "user_attested"],
      ["amt", 80_000, "user_attested"],
    ]);
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(closed).toEqual(["close"]);
    void node;
  });

  it("carries exactly the positive balances the user confirmed and never marks review on its own", () => {
    const cents = fc.option(fc.integer({ min: 0, max: 1e10 }), { nil: undefined });
    fc.assert(
      fc.property(fc.record({ st: cents, lt: cents, amt: cents, passive: cents }), fc.boolean(), (values, userReviewed) => {
        const draft = FiledPacketDraftSchema.parse({
          taxYear: 2024,
          confirmed: true,
          lines: [],
          warnings: [],
          carryovers: {
            ...(values.st !== undefined && { shortTermLossCarryforwardCents: values.st }),
            ...(values.lt !== undefined && { longTermLossCarryforwardCents: values.lt }),
            ...(values.amt !== undefined && { amtCreditCarryforwardCents: values.amt }),
            ...(values.passive !== undefined && { passiveLossCarryforwardCents: values.passive }),
          },
        });
        const preview = previewPriorYearRollover(draft, 2025, blank);
        if (!preview.ok) throw new Error(preview.error);
        const expected = [values.st, values.lt, values.amt, values.passive].filter((v): v is number => v !== undefined && v > 0);
        expect(preview.rows.map((row) => row.amountCents).sort((a, b) => a - b)).toEqual(expected.sort((a, b) => a - b));
        expect(preview.nextInput.carryoverLedger?.reviewed).toBe(false);
        const applied = userReviewed ? markLedgerReviewed(preview.nextInput, preview.keptExistingLedger) : preview.nextInput;
        expect(applied.carryoverLedger?.reviewed).toBe(userReviewed);
      }),
      { numRuns: 80 },
    );
  });

  it("asks for the return from the year before and keeps a ledger the user already has", () => {
    const draft = FiledPacketDraftSchema.parse({ ...extracted, confirmed: true });
    const wrongYear = previewPriorYearRollover({ ...draft, taxYear: 2023 }, 2025, blank);
    expect(wrongYear).toEqual({ ok: false, error: "Use your filed 2024 return to start your 2025 return." });
    const existing = previewPriorYearRollover(draft, 2025, blank);
    if (!existing.ok) throw new Error(existing.error);
    const ledger = existing.nextInput.carryoverLedger;
    const kept = previewPriorYearRollover(draft, 2025, { ...blank, ...(ledger && { carryoverLedger: ledger }) });
    if (!kept.ok) throw new Error(kept.error);
    expect(kept.keptExistingLedger).toBe(true);
    expect(markLedgerReviewed(kept.nextInput, true).carryoverLedger?.reviewed).toBe(false);
  });

  it("routes only PDFs named as last year's filed return", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2023, max: 2026 }),
        fc.integer({ min: 2018, max: 2026 }),
        fc.constantFrom("Form 1040", "tax return", "Tax_Return", "filed", "W-2", "1099-B statement", "brokerage"),
        fc.constantFrom(".pdf", ".PDF", ".csv", ".txt"),
        (taxYear, nameYear, label, extension) => {
          const name = `${nameYear} ${label}${extension}`;
          const expected =
            extension.toLowerCase() === ".pdf" &&
            nameYear === taxYear - 1 &&
            ["Form 1040", "tax return", "Tax_Return", "filed"].includes(label);
          expect(isPriorYearReturnPdf({ name, type: "" }, taxYear)).toBe(expected);
        },
      ),
    );
  });

  it("opens the review drawer for a PDF that import classified as last year's Form 1040, whatever its file name", () => {
    const names = ["2025_Return.pdf", "Smith_Fed.pdf", "scan0001.PDF", "taxes.pdf", "notes.txt", "Smith_Fed.csv"];
    fc.assert(
      fc.property(
        fc.integer({ min: 2023, max: 2026 }),
        fc.integer({ min: 2018, max: 2026 }),
        fc.subarray(names, { minLength: 1 }),
        fc.nat({ max: 5 }),
        fc.constantFrom<"prior_year_1040" | "no_tax_content" | undefined>("prior_year_1040", "no_tax_content", undefined),
        (taxYear, summaryYear, picked, which, skipReason) => {
          const files = picked.map((name) => ({ name, type: name.toLowerCase().endsWith(".pdf") ? "application/pdf" : "text/plain" }));
          const target = files[which % files.length];
          const audit = target
            ? [
                { filename: target.name, skipReason },
                { filename: "W-2.pdf", skipReason: undefined },
              ]
            : [];
          const opened = classifiedPriorYearPdf(audit, files, summaryYear, taxYear);
          const expected =
            target !== undefined &&
            skipReason === "prior_year_1040" &&
            summaryYear === taxYear - 1 &&
            target.name.toLowerCase().endsWith(".pdf")
              ? target
              : undefined;
          expect(opened).toBe(expected);
        },
      ),
    );
    expect(
      classifiedPriorYearPdf([{ filename: "Smith_Fed.pdf", skipReason: "prior_year_1040" }], [{ name: "Smith_Fed.pdf" }], undefined, 2026),
    ).toBe(undefined);
  });
});

it("reopens saved rollover evidence from the retired PDF importer without allowing it on new packets", () => {
  return fc.assert(
    fc.property(fc.integer({ min: 1, max: 1000000 }), fc.boolean(), (amountCents, reviewed) => {
      const entries = new Map<string, string>();
      const storage: DraftStorage = {
        getItem: (key) => entries.get(key) ?? null,
        setItem: (key, value) => void entries.set(key, value),
        removeItem: (key) => void entries.delete(key),
      };
      const options = { taxYear: 2025, filingStatus: "single", state: "TX", roundingMode: "cents" } as const;
      const citation = { page: 2, printedLabel: "Short-term loss", legibility: "clear", sourceKind: "local_mcp" } as const;
      saveDraft(
        {
          options,
          confirmations: {},
          importWarnings: [],
          taxInput: {
            ...blank,
            carryoverLedger: {
              version: 1,
              sourceYear: 2024,
              reviewed,
              provenance: "user_attested",
              entries: [{ kind: "shortTerm", amountCents, provenance: "user_attested", evidence: [citation] }],
              expectedDocuments: [],
              warnings: ["Review prior-year amounts."],
            },
          },
        },
        storage,
      );
      for (const [key, value] of entries) entries.set(key, value.replaceAll("local_mcp", "byok_pdf"));
      const evidence = { ...citation, sourceKind: "byok_pdf" };
      expect(loadDraft(storage)?.taxInput?.carryoverLedger).toMatchObject({ reviewed, entries: [{ amountCents, evidence: [evidence] }] });
      const line = extracted.lines[0];
      expect(FiledPacketDraftSchema.safeParse({ ...extracted, lines: [{ ...line, evidence }] }).success).toBe(false);
    }),
    { numRuns: 12 },
  );
});
