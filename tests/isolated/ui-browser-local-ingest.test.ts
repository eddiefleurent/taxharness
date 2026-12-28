import { deflateRawSync } from "node:zlib";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { unpackZip, ZipSafetyError } from "../../src/parsers/zip.js";
import type { IngestProgress } from "../../src/pipeline/types.js";
import { WORKBENCH_TITLE } from "../../src/ui/App.js";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { DRAFT_SAVE_DEBOUNCE_MS } from "../../src/ui/draft/use-debounced-draft-save.js";
import { ingestProgressText } from "../../src/ui/upload/ingest-request.js";
import { MAX_LOCAL_FILE_BYTES } from "../../src/ui/upload/local-ingest.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { actUntil } from "../helpers/act-settle.js";
import { renderPreloadedApp } from "../helpers/app-mount.js";

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
  render: (el: ReactElement) => Promise<void>;
}

const sessions: DomSession[] = [];

async function mount(el?: ReactElement): Promise<DomSession> {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    sessionStorage: win.sessionStorage,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const session: DomSession = {
    win,
    container,
    root,
    render: async (next: ReactElement) => {
      await act(async () => {
        root.render(next);
        await Promise.resolve();
      });
    },
  };
  sessions.push(session);
  if (el) {
    await session.render(el);
    await settle();
  }
  return session;
}

async function settle(turns = 3) {
  for (let i = 0; i < turns; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

async function settleUntil(check: () => boolean) {
  await actUntil(() => (check() ? true : null));
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  if (!(found instanceof HTMLButtonElement)) throw new Error(`Button not found: ${text}`);
  return found;
}

async function click(el: Element) {
  await act(async () => {
    if (el instanceof HTMLElement) el.click();
    else el.dispatchEvent(new Event("click", { bubbles: true }));
  });
  await settle();
}

async function pickUploadFiles(dom: DomSession, files: File[]) {
  const docsTab = [...dom.container.querySelectorAll(".tabs button")].find((b) => b.textContent?.includes("1. Documents"));
  if (docsTab) await click(docsTab);
  const input = dom.container.querySelector<HTMLInputElement>('.dropzone input[type="file"][multiple]');
  if (!input) throw new Error("Missing current documents upload input");
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, start) => {
  let crc = start;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZip(entries: Array<{ name: string; data: Uint8Array; compress?: boolean }>): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const dirParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const method = entry.compress ? 8 : 0;
    const payload = entry.compress ? new Uint8Array(deflateRawSync(entry.data)) : entry.data;
    const crc = crc32(entry.data);

    const local = new Uint8Array(30 + nameBytes.length + payload.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(payload, 30 + nameBytes.length);
    localParts.push(local);

    const dir = new Uint8Array(46 + nameBytes.length);
    const dv = new DataView(dir.buffer);
    dv.setUint32(0, 0x02014b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 20, true);
    dv.setUint16(8, 0, true);
    dv.setUint16(10, method, true);
    dv.setUint32(16, crc, true);
    dv.setUint32(20, payload.length, true);
    dv.setUint32(24, entry.data.length, true);
    dv.setUint16(28, nameBytes.length, true);
    dv.setUint32(42, offset, true);
    dir.set(nameBytes, 46);
    dirParts.push(dir);
    offset += local.length;
  }

  const dirSize = dirParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + dirSize + end.length;
  const out = new Uint8Array(new ArrayBuffer(total));
  let cursor = 0;
  for (const part of [...localParts, ...dirParts, end]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

function buildMinimalXlsx(): Uint8Array<ArrayBuffer> {
  const enc = (s: string) => new TextEncoder().encode(s);
  const workbook = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="1099-B" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const sheet = [
    `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`,
    `<row r="1"><c r="A1" t="inlineStr"><is><t>Description</t></is></c><c r="B1" t="inlineStr"><is><t>Date Acquired</t></is></c><c r="C1" t="inlineStr"><is><t>Date Sold</t></is></c><c r="D1" t="inlineStr"><is><t>Proceeds</t></is></c><c r="E1" t="inlineStr"><is><t>Cost Basis</t></is></c></row>`,
    `<row r="2"><c r="A2" t="inlineStr"><is><t>20 sh VTI</t></is></c><c r="B2" t="inlineStr"><is><t>2023-03-01</t></is></c><c r="C2" t="inlineStr"><is><t>2025-05-10</t></is></c><c r="D2"><v>5400</v></c><c r="E2"><v>4000</v></c></row>`,
    `</sheetData></worksheet>`,
  ].join("");
  return buildZip([
    { name: "xl/workbook.xml", data: enc(workbook), compress: true },
    { name: "xl/_rels/workbook.xml.rels", data: enc(rels), compress: true },
    { name: "xl/worksheets/sheet1.xml", data: enc(sheet), compress: true },
  ]);
}

const SAMPLE_CSV = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n10 sh AAPL,2024-01-15,2025-06-20,2500.00,1500.00\n";
const SAMPLE_TXF = [
  "V042",
  "ATaxHarness",
  "D01/15/2026",
  "^",
  "TD",
  "N321",
  "C1",
  "L1",
  "P0.5 BTC",
  "D01/10/2025",
  "D08/10/2025",
  "$10000.00",
  "$14000.00",
  "^",
].join("\n");

afterEach(async () => {
  while (sessions.length > 0) {
    const session = sessions.pop()!;
    await act(async () => session.root.unmount());
    await session.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("browser-compatible zip decompression", () => {
  it("unpacks deflated ZIP entries via DecompressionStream and via Node fallback when DecompressionStream is absent", async () => {
    const payload = new TextEncoder().encode(SAMPLE_CSV);
    const zipBytes = buildZip([{ name: "brokerage-2025.csv", data: payload, compress: true }]);

    const viaStream = await unpackZip(zipBytes);
    expect(viaStream).toHaveLength(1);
    expect(viaStream[0]?.filename).toBe("brokerage-2025.csv");
    expect(new TextDecoder().decode(viaStream[0]?.content)).toBe(SAMPLE_CSV);

    vi.stubGlobal("DecompressionStream", undefined);
    const viaNode = await unpackZip(zipBytes);
    expect(viaNode).toHaveLength(1);
    expect(new TextDecoder().decode(viaNode[0]?.content)).toBe(SAMPLE_CSV);
  });

  it("enforces zip entry size limits to block zip bombs", async () => {
    const zipBytes = buildZip([{ name: "big.csv", data: new Uint8Array(2048), compress: true }]);
    await expect(unpackZip(zipBytes, { maxEntryBytes: 1024 })).rejects.toThrow(ZipSafetyError);
  });
});

describe("signed-out workspace entry and browser-local parsing", () => {
  it("describes a browser-local parse as local work instead of an upload", () => {
    expect(ingestProgressText(null, true)).toBe("Parsing files locally…");
    expect(ingestProgressText(null)).toBe("Uploading files…");
    const stages: IngestProgress[] = [
      { stage: "preparing", completed: 0 },
      { stage: "preparing", completed: 3 },
      { stage: "reading", completed: 1, total: 2 },
      { stage: "reading", completed: 2, total: 2 },
    ];
    for (const stage of stages) {
      expect(ingestProgressText(stage, true)).not.toMatch(/upload/i);
    }
  });

  it("opens the workspace with the file picker at / for a signed-out visitor without an auth prompt", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })),
    );

    const dom = await mount();
    await renderPreloadedApp(dom.root, dom.container);
    await actUntil(() => dom.container.querySelector("#browse-files"));

    expect(dom.win.location.pathname).toBe("/");
    expect(dom.win.document.body.dataset.view).toBe("workspace");
    expect(dom.win.document.title).toBe(WORKBENCH_TITLE);
    expect(dom.container.querySelector("#auth-title")).toBeNull();
  });

  it("restores a .taxharness.json snapshot and carryforward JSON locally", async () => {
    const dom = await mount(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined }));

    const serialized = await serializeSnapshot({
      options: { taxYear: 2025, filingStatus: "mfj", state: "OH", roundingMode: "cents" },
      taxInput: SAMPLE_2025_INPUT,
      confirmations: {},
      importWarnings: [],
    });
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) throw new Error(serialized.error);
    const snapshotFile = new File([serialized.value], "return.taxharness.json", { type: "application/json" });
    await pickUploadFiles(dom, [snapshotFile]);
    await settleUntil(() => dom.container.textContent?.includes("4. File") ?? false);

    const cfFile = new File(
      [JSON.stringify({ schemaVersion: 1, priorTaxYear: 2024, shortTermLossCarryforwardCents: 250_000 })],
      "carryforward-2024.json",
      { type: "application/json" },
    );
    await pickUploadFiles(dom, [cfFile]);
    await settleUntil(() => dom.container.querySelector('[data-testid="carryforward-import-status"]') !== null);
  });

  it("parses CSV + TXF, XLSX, and structured-only ZIP in the browser with zero /api/ingest requests", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        calls.push(url);
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const dom = await mount(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined }));

    const csv = new File([SAMPLE_CSV], "brokerage-2025.csv", { type: "text/csv" });
    const txf = new File([SAMPLE_TXF], "crypto-gains.txf", { type: "application/x-txf" });
    await pickUploadFiles(dom, [csv, txf]);

    const chips = [...dom.container.querySelectorAll(".file-chip-name")].map((el) => el.textContent);
    expect(chips).toEqual(["brokerage-2025.csv", "crypto-gains.txf"]);
    expect([...dom.container.querySelectorAll(".file-chip-mode")].map((el) => el.textContent)).toEqual(["Local parse", "Local parse"]);
    expect(dom.container.querySelector('[data-testid="local-only-parse-note"]')?.textContent).toContain(
      "Runs locally in your browser — no sign-in, no server upload, and no AI model calls needed for these files.",
    );
    expect(dom.container.querySelector('[data-testid="upload-privacy-notice"]')).toBeNull();
    expect(dom.container.querySelector('[data-testid="upload-privacy-consent"]')).toBeNull();
    const processBtn = buttonByText(dom.container, "Parse 2 files locally");
    expect(processBtn.disabled).toBe(false);
    await click(processBtn);
    await settleUntil(() => dom.container.querySelector(".tabs button.active") !== null);
    expect(calls.filter((u) => u.startsWith("/api/ingest"))).toEqual([]);
    expect(dom.container.querySelectorAll(".file-chip-name")).toHaveLength(0);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, DRAFT_SAVE_DEBOUNCE_MS + 50));
    });
    expect(dom.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER))).toBeNull();

    const xlsxFile = new File([buildMinimalXlsx()], "broker-1099.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    await pickUploadFiles(dom, [xlsxFile]);
    await click(buttonByText(dom.container, "Parse 1 file locally"));
    await settleUntil(() => dom.container.querySelectorAll(".file-chip-name").length === 0);
    expect(calls.filter((u) => u.startsWith("/api/ingest"))).toEqual([]);

    const structuredZip = buildZip([{ name: "broker.csv", data: new TextEncoder().encode(SAMPLE_CSV), compress: true }]);
    const zipFile = new File([structuredZip], "structured.zip", { type: "application/zip" });
    await pickUploadFiles(dom, [zipFile]);
    await settleUntil(() => dom.container.querySelector('[data-testid="local-only-parse-note"]') !== null);
    await click(buttonByText(dom.container, "Parse 1 file locally"));
    await settleUntil(() => dom.container.querySelectorAll(".file-chip-name").length === 0);
    expect(calls.filter((u) => u.startsWith("/api/ingest"))).toEqual([]);
  });

  it("advances local progress for prepared files and never claims a failed one", async () => {
    vi.stubGlobal("DecompressionStream", undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })),
    );
    const dom = await mount(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined }));

    const seen: string[] = [];
    const capture = (value: string | null | undefined) => {
      const text = value?.trim() ?? "";
      if ((text.startsWith("Prepared") || text === "Parsing files locally…") && seen[seen.length - 1] !== text) seen.push(text);
    };
    const observer = new dom.win.MutationObserver((records) => {
      for (const mutation of records) {
        if (mutation.type === "characterData") capture(mutation.target.textContent);
        for (const node of mutation.addedNodes) capture(node.textContent);
        for (const node of mutation.removedNodes) capture(node.textContent);
      }
    });
    observer.observe(dom.win.document.body, { childList: true, subtree: true, characterData: true });

    const first = new File([SAMPLE_CSV], "first.csv", { type: "text/csv" });
    const second = new File([buildMinimalXlsx()], "second-1099.xlsx", {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
    const broken = new File(["hello\nworld\n"], "broken.csv", { type: "text/csv" });
    await pickUploadFiles(dom, [first, second, broken]);
    await click(buttonByText(dom.container, "Parse 3 files locally"));
    await settleUntil(() => dom.container.textContent?.includes("CSV missing required columns") ?? false);
    observer.disconnect();

    expect(seen).toContain("Parsing files locally…");
    expect(seen).toContain("Prepared 1 of 3 documents");
    expect(seen.some((text) => text.includes("3 of 3"))).toBe(false);
    expect(dom.container.textContent).toContain("CSV missing required columns");
    expect([...dom.container.querySelectorAll(".file-chip-name")].map((el) => el.textContent)).toEqual([
      "first.csv",
      "second-1099.xlsx",
      "broken.csv",
    ]);
  });

  it("fails closed with an inline error and keeps staged files when a structured file cannot be parsed", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(typeof input === "string" ? input : input.toString());
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const dom = await mount(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined }));
    await pickUploadFiles(dom, [new File(["hello\nworld\n"], "broken.csv", { type: "text/csv" })]);
    await click(buttonByText(dom.container, "Parse 1 file locally"));
    await settleUntil(() => dom.container.textContent?.includes("CSV missing required columns") ?? false);
    expect(dom.container.textContent).toContain("CSV missing required columns");
    expect([...dom.container.querySelectorAll(".file-chip-name")].map((el) => el.textContent)).toEqual(["broken.csv"]);
    expect(calls).toEqual([]);
  });

  it("rejects an oversized structured file before reading it into the tab", async () => {
    const dom = await mount(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined }));
    await pickUploadFiles(dom, [new File([new Uint8Array(MAX_LOCAL_FILE_BYTES + 1)], "huge.csv", { type: "text/csv" })]);
    await click(buttonByText(dom.container, "Parse 1 file locally"));
    await settleUntil(() => dom.container.textContent?.includes("64 MB structured import limit") ?? false);
    expect(dom.container.textContent).toContain("64 MB structured import limit");
    expect([...dom.container.querySelectorAll(".file-chip-name")].map((el) => el.textContent)).toEqual(["huge.csv"]);
  });
});
