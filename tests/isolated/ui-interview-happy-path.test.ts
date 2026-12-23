import { Window } from "happy-dom";
import { act, createElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatIngestError } from "../../src/ui/upload/ingest-errors.js";
import { UploadPanel } from "../../src/ui/upload/UploadPanel.js";
import { Workspace, type WorkspaceProps } from "../../src/ui/workbench/Workspace.js";

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const sessions: DomSession[] = [];

function installCanvasAndBitmapStubs(win: Window) {
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xd9]);
  vi.stubGlobal("createImageBitmap", async () => ({ width: 800, height: 1050, close: () => undefined }));
  const proto = win.HTMLCanvasElement.prototype;
  Object.defineProperty(proto, "getContext", {
    configurable: true,
    value: () => ({ fillStyle: "", fillRect: () => undefined, drawImage: () => undefined }),
  });
  Object.defineProperty(proto, "toBlob", {
    configurable: true,
    value: (cb: (blob: Blob | null) => void) => cb(new Blob([jpegBytes], { type: "image/jpeg" })),
  });
}

async function mountWorkspace(over: Partial<WorkspaceProps> = {}, existing?: Window): Promise<DomSession> {
  const win = existing ?? new Window({ url: "http://localhost:5173/" });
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
    "HTMLCanvasElement",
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
  vi.stubGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  installCanvasAndBitmapStubs(win);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const session: DomSession = { win, container, root };
  sessions.push(session);
  const props: WorkspaceProps = { startWithSample: false, focusUpload: false, onHome: () => undefined, ...over };
  await act(async () => root.render(createElement(StrictMode, null, createElement(Workspace, props))));
  return session;
}

function q<T = HTMLElement>(dom: DomSession, selector: string): T {
  const found = dom.container.querySelector(selector);
  if (!found) throw new Error(`Missing element: ${selector}`);
  return found as unknown as T;
}

function buttonByText(dom: DomSession, label: string): HTMLButtonElement {
  const found = [...dom.container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  if (!found) throw new Error(`Missing button: ${label}`);
  return found as HTMLButtonElement;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

async function settleUntil(check: () => boolean, timeoutMs = 1500) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for condition");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

async function uploadFile(win: Window, input: HTMLInputElement, file: File) {
  await act(async () => {
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    input.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
    await Promise.resolve();
  });
}

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    await act(async () => session.root.unmount());
    await session.win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

describe("photo capture and unreadable document routing", () => {
  it("gates glare W-2 photo previews, supports retake/discard, and routes unreadable photos and unreadable_pdf rows to manual entry", async () => {
    const dom = await mountWorkspace();
    const photoInput = q<HTMLInputElement>(dom, 'input[aria-label="Tax document photo"]');
    const glarePhoto = new File([new Uint8Array([1, 2, 3])], "w2-glare.png", { type: "image/png" });
    const retakePhoto = new File([new Uint8Array([4, 5, 6])], "w2-retake.png", { type: "image/png" });

    await uploadFile(dom.win, photoInput, glarePhoto);
    await settleUntil(() => Boolean(dom.container.textContent?.includes("Add page to queue")));
    expect(dom.container.querySelector(".file-list")).toBeNull();
    expect(dom.container.textContent).toContain("Retake photo");

    await uploadFile(dom.win, photoInput, retakePhoto);
    await settleUntil(() => Boolean(dom.container.textContent?.includes("Add page to queue")));
    expect(dom.container.querySelector(".file-list")).toBeNull();

    await click(buttonByText(dom, "Discard photo"));
    expect(q<HTMLCanvasElement>(dom, ".photo-picker canvas").width).toBe(0);
    expect(dom.container.querySelector(".file-list")).toBeNull();

    vi.stubGlobal("createImageBitmap", async () => {
      throw new Error("unreadable_glare");
    });
    await uploadFile(dom.win, photoInput, glarePhoto);
    await settleUntil(() => Boolean(dom.container.querySelector('[data-testid="photo-picker-error"]')));
    expect(q(dom, '[data-testid="photo-picker-error"]').textContent).toContain("enter the amounts manually");
    expect(dom.container.querySelector(".file-list")).toBeNull();

    await click(buttonByText(dom, "Enter amounts manually"));
    await settleUntil(() => Boolean(dom.container.textContent?.includes("2. Review")));
    expect(dom.container.textContent).toContain("2. Review");

    const unreadableMsg = formatIngestError("unreadable_pdf", 400, { filename: "w2-glare.pdf" });
    expect(unreadableMsg).toContain("enter the amounts manually");
    expect(formatIngestError("unreadable_pdf", 400)).toContain("enter the amounts manually");

    let manualClicks = 0;
    const failedFile = new File(["corrupt"], "w2-glare.pdf", { type: "application/pdf" });
    const { createRoot } = await import("react-dom/client");
    const queueBox = document.createElement("div");
    document.body.appendChild(queueBox);
    const queueRoot = createRoot(queueBox);
    const queueSession: DomSession = { win: dom.win, container: queueBox, root: queueRoot };
    await act(async () =>
      queueRoot.render(
        createElement(UploadPanel, {
          files: [failedFile],
          loading: false,
          names: { primary: "", spouse: "" },
          focusUpload: false,
          compact: false,
          privacyConsent: true,
          fileStatuses: new Map([[failedFile, { kind: "failed" as const, message: unreadableMsg, code: "unreadable_pdf" }]]),
          onPrivacyConsentChange: () => undefined,
          onNamesChange: () => undefined,
          onAddFiles: () => undefined,
          onRemoveFile: () => undefined,
          onProcess: () => undefined,
          onManualEntry: () => {
            manualClicks += 1;
          },
        }),
      ),
    );
    expect(queueBox.textContent).toContain("enter the amounts manually");
    await click(q<HTMLButtonElement>(queueSession, 'button[aria-label="Enter w2-glare.pdf manually"]'));
    expect(manualClicks).toBe(1);
    await act(async () => queueRoot.unmount());
    queueBox.remove();
  });
});
