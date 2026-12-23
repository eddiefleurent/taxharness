import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILED_PACKET_CONSENT_HEADER, FILED_PACKET_CONSENT_VALUE } from "../../src/server/ingest/index.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  AuditInputSchema,
  comparablePacketLines,
  type FiledPacket,
  FiledPacketDraftSchema,
  FiledPacketSchema,
  secondOpinion,
} from "../../src/tax/index.js";
import { AmendPanel } from "../../src/ui/amend/AmendPanel.js";
import { FILED_PDF_CONSENT_HEADER, FILED_PDF_CONSENT_VALUE, FiledPdfExtraction } from "../../src/ui/amend/FiledPdfExtraction.js";
import {
  amendmentDraftFromSecondOpinion,
  packetFromConfirmedDraft,
  parseSignedDollarsToCents,
} from "../../src/ui/amend/second-opinion-amend-bridge.js";

const mounted: Root[] = [];
let win: Window;

async function mount(el: ReactElement): Promise<HTMLElement> {
  win = new Window({ url: "http://127.0.0.1:4173/" });
  for (const [key, value] of Object.entries({
    window: win,
    document: win.document,
    navigator: win.navigator,
    Event: win.Event,
    FormData: win.FormData,
    Blob: win.Blob,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  }))
    vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const node = document.createElement("div");
  document.body.appendChild(node);
  const root = createRoot(node);
  mounted.push(root);
  await act(async () => root.render(el));
  return node;
}

afterEach(async () => {
  for (const root of mounted.splice(0)) await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

function button(node: HTMLElement, text: string): HTMLButtonElement {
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

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const evidence = (page: number) => ({ page, printedLabel: "Taxable interest", legibility: "clear", sourceKind: "byok_pdf" });
const draft = {
  taxYear: 2025,
  confirmed: false,
  warnings: [],
  lines: [
    { form: "Schedule B", line: "4", amountCents: 12_345, evidence: evidence(3) },
    { form: "Form 1040", line: "11", amountCents: 9_000_000, evidence: evidence(1) },
  ],
};

describe("filed-PDF evidence extraction in Second Opinion", () => {
  it("uses the same consent header as the local route", () => {
    expect([FILED_PDF_CONSENT_HEADER, FILED_PDF_CONSENT_VALUE]).toEqual([FILED_PACKET_CONSENT_HEADER, FILED_PACKET_CONSENT_VALUE]);
  });

  it("makes no network call before consent and only compares lines after explicit confirmation", async () => {
    const fetchSpy = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({ draft }));
    const confirmed: FiledPacket[] = [];
    const node = await mount(
      createElement(FiledPdfExtraction, { pdf: new Uint8Array([37, 80, 68, 70]), onConfirmed: (p) => confirmed.push(p) }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const extract = button(node, "Extract with my OpenRouter key");
    expect(extract.disabled).toBe(true);
    await click(extract);
    await click(button(node, "Copy prompt for a local MCP agent"));
    expect(fetchSpy).not.toHaveBeenCalled();
    await click(node.querySelector<HTMLElement>('[data-testid="filed-pdf-consent"]'));
    await click(button(node, "Extract with my OpenRouter key"));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const headers = new Headers(fetchSpy.mock.calls[0]?.[1]?.headers);
    expect(headers.get(FILED_PDF_CONSENT_HEADER)).toBe(FILED_PDF_CONSENT_VALUE);
    expect(headers.get("x-taxharness-request")).toBe("1");
    expect(node.querySelectorAll('[data-testid="filed-evidence-row"]')).toHaveLength(2);
    const confirm = button(node, "Confirm extracted lines");
    expect(confirm.disabled).toBe(true);
    const box = () => node.querySelector<HTMLInputElement>('[data-testid="filed-evidence"] input[type="checkbox"]');
    await click(box());
    expect(button(node, "Confirm extracted lines").disabled).toBe(false);
    const amount = node.querySelector<HTMLInputElement>('input[aria-label^="Amount for Schedule B line 4"]');
    if (!amount) throw new Error("no amount input");
    await type(amount, "1,000.5");
    expect(button(node, "Confirm extracted lines").disabled).toBe(true);
    await click(node.querySelector<HTMLElement>('button[aria-label="Remove Form 1040 line 11"]'));
    expect(confirmed).toEqual([]);
    await click(box());
    await click(button(node, "Confirm extracted lines"));
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0]?.lines).toEqual([{ form: "Schedule B", line: "4", amountCents: 100_050, evidence: evidence(3) }]);
  });

  it("parses typed dollars to exact cents and rejects anything else", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -99_999_999_999_99n, max: 99_999_999_999_99n }), fc.boolean(), (cents, grouped) => {
        const magnitude = cents < 0n ? -cents : cents;
        const dollars = (magnitude / 100n).toString();
        const text = `${cents < 0n ? "-" : ""}${grouped ? dollars.replace(/\B(?=(\d{3})+(?!\d))/g, ",") : dollars}.${(magnitude % 100n).toString().padStart(2, "0")}`;
        expect(BigInt(parseSignedDollarsToCents(text) ?? Number.NaN)).toBe(cents);
      }),
    );
    for (const bad of ["", "1.234", "abc", "1e5", "--1", "0x10", "1.2.3"]) expect(parseSignedDollarsToCents(bad)).toBeNull();
    expect(packetFromConfirmedDraft(FiledPacketDraftSchema.parse(draft))).toBeNull();
    expect(packetFromConfirmedDraft(FiledPacketDraftSchema.parse({ ...draft, confirmed: true }))?.lines).toHaveLength(2);
  });
});

function household(interest: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "cents",
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: interest }],
  });
}

describe("Second Opinion to Form 1040-X handoff", () => {
  it("fills paid, overpayment, reason and baseline only from filed lines, and never auto-confirms", async () => {
    const input = household(500_000);
    const result = calculateReturn(input);
    const lines = comparablePacketLines(input, result).filter((l) => l.form === "Form 1040" || l.form === "Schedule B");
    const filed = lines.map((l) => (l.form === "Schedule B" && l.line === "4" ? { ...l, amountCents: l.amountCents - 10_000 } : l));
    const owed = [
      ...filed.filter((l) => !(l.form === "Form 1040" && l.line === "37")),
      { form: "Form 1040", line: "37", amountCents: 4_200 },
    ];
    const packet = FiledPacketSchema.parse({ taxYear: 2025, lines: owed });
    const report = secondOpinion(input, result, packet, calculateReturn);
    const handoff = amendmentDraftFromSecondOpinion(report, packet);
    expect(handoff).toMatchObject({ taxYear: 2025, paidCents: 4_200, reason: "income" });
    expect(handoff?.overpaymentCents).toBe(packet.lines.find((l) => l.form === "Form 1040" && l.line === "34")?.amountCents);
    expect(handoff?.baselineLines.some((row) => row.form === "Schedule B" && row.line === "4")).toBe(true);
    expect(handoff?.originalInputJson).toBeUndefined();
    const same = FiledPacketSchema.parse({ taxYear: 2025, lines });
    expect(amendmentDraftFromSecondOpinion(secondOpinion(input, result, same, calculateReturn), same)).toBeNull();
    if (!handoff) throw new Error("no handoff");
    const node = await mount(createElement(AmendPanel, { input, result, initialAmendmentDraft: handoff }));
    const value = (name: string) => node.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value;
    expect(value("paid")).toBe("42.00");
    expect(value("reason")).toBe("income");
    expect(node.querySelector('[data-testid="amend-baseline"]')?.textContent).toContain("Schedule B line 4");
    const confirm = node.querySelector<HTMLInputElement>(".amend-confirm input[type='checkbox']");
    expect(confirm?.checked).toBe(false);
    expect(button(node, "Calculate draft amendment").disabled).toBe(true);
  });
});
