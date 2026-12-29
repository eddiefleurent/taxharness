import * as fc from "fast-check";
import { Window } from "happy-dom";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasEncryptDictionary } from "../../src/security/pdf-preflight.js";
import { parseIngestForm } from "../../src/server/ingest/ingest-form.js";
import { buildIngestForm, requestIngest } from "../../src/ui/upload/ingest-request.js";
import { executeIngestBatch } from "../../src/ui/upload/use-local-batch.js";
import { makeZip } from "../helpers/import-fixtures.js";
import { encryptLegacyFixture, encryptR5Fixture, fixture } from "../helpers/pdf-unlock-fixtures.js";

const RETURN_OPTIONS = { taxYear: 2025 as const, filingStatus: "mfj" as const, state: "NC" as const, roundingMode: "cents" as const };

type UnlockScheme = "r2" | "r4" | "r5" | "r6";

async function ownerOnlyPdf(scheme: UnlockScheme, width: number, ownerPassword: string): Promise<Uint8Array> {
  if (scheme === "r2") return encryptLegacyFixture("", { version: 1, revision: 2, keyLen: 5, aes: false }, width, -4, ownerPassword);
  if (scheme === "r4") return encryptLegacyFixture("", { version: 4, revision: 4, keyLen: 16, aes: true }, width, -4, ownerPassword);
  if (scheme === "r5") return encryptR5Fixture("", width);
  return (await fixture("", width, true, true, ownerPassword)).locked;
}

async function waitForPasswordInput(): Promise<HTMLInputElement> {
  await vi.waitFor(() => expect(document.querySelector("dialog input[type=password]")).not.toBeNull());
  const input = document.querySelector<HTMLInputElement>("dialog input[type=password]");
  if (!input) throw new Error("Expected password input inside unlock dialog");
  return input;
}

function clickDialogButton(selector: string): void {
  const button = document.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error(`Expected dialog button matching ${selector}`);
  button.click();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("upload PDF unlock decoupled from triage image rendering", () => {
  it("unlocks user-password PDFs in executeIngestBatch without triage flags, supports retry/cancel, and reports unlockedFiles", async () => {
    const win = new Window();
    vi.stubGlobal("document", win.document);
    try {
      const password = crypto.randomUUID();
      const { file } = await fixture(password, 504);
      const postedForms: FormData[] = [];
      const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.body instanceof FormData) postedForms.push(init.body);
        return Response.json({ taxInput: {}, result: {} });
      });
      vi.stubGlobal("fetch", fetchSpy);

      const runBatch = () =>
        executeIngestBatch({
          files: [file],
          options: RETURN_OPTIONS,
          names: { primary: "Alex Doe", spouse: "" },
          signal: new AbortController().signal,
          onProgress: () => undefined,
        });

      const cancelled = runBatch();
      const cancelInput = await waitForPasswordInput();
      cancelInput.value = password;
      clickDialogButton("dialog button");
      await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
      expect(cancelInput.value).toBe("");
      expect(document.querySelector("dialog")).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();

      const pending = runBatch();
      const wrongInput = await waitForPasswordInput();
      wrongInput.value = `wrong-${password}`;
      clickDialogButton("dialog button:last-child");

      const retryInput = await waitForPasswordInput();
      expect(wrongInput.value).toBe("");
      expect(document.body.textContent).toContain("Try again");
      expect(fetchSpy).not.toHaveBeenCalled();

      retryInput.value = password;
      clickDialogButton("dialog button:last-child");

      const outcome = await pending;
      expect(retryInput.value).toBe("");
      expect(document.querySelector("dialog")).toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(postedForms).toHaveLength(1);

      const posted = postedForms[0];
      if (!posted) throw new Error("Expected posted FormData");
      expect([...posted.keys()].some((key) => key.startsWith("triageImage:"))).toBe(false);
      expect(posted.get("taxYear")).toBe("2025");
      expect(posted.get("filingStatus")).toBe("mfj");
      expect(posted.get("state")).toBe("NC");
      expect(posted.get("primaryNames")).toBe("Alex Doe");

      const uploadedFiles = posted.getAll("files").filter((entry): entry is File => typeof entry !== "string");
      expect(uploadedFiles).toHaveLength(1);
      const uploaded = uploadedFiles[0];
      if (!uploaded) throw new Error("Expected uploaded File");
      expect(uploaded.name).toBe(file.name);
      expect(uploaded).not.toBe(file);

      const uploadedBytes = new Uint8Array(await uploaded.arrayBuffer());
      expect(hasEncryptDictionary(uploadedBytes)).toBe(false);
      expect(new TextDecoder().decode(uploadedBytes).includes(password)).toBe(false);
      const parsedPdf = await PDFDocument.load(uploadedBytes);
      expect(parsedPdf.getPageCount()).toBe(2);
      expect(parsedPdf.getPage(0).getSize()).toEqual({ width: 504, height: 680 });
      expect(parsedPdf.getTitle()).toBe("Synthetic Form W-2");

      const serverParsed = await parseIngestForm(posted);
      expect(serverParsed instanceof Response).toBe(false);

      expect(outcome.unlockedFiles?.length).toBe(1);
      expect(outcome.unlockedFiles?.[0]).toBe(uploaded);
    } finally {
      await win.happyDOM.close();
    }
  });

  it("transparently unlocks owner-password-only PDFs in executeIngestBatch and requestIngest without prompting or rendering triage images", {
    timeout: 30_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<UnlockScheme>("r2", "r4", "r5", "r6"), fc.integer({ min: 340, max: 612 }), async (scheme, width) => {
        const ownerPassword = `owner-${crypto.randomUUID()}`;
        const lockedBytes = await ownerOnlyPdf(scheme, width, ownerPassword);
        const lockedFile = new File([new Uint8Array(lockedBytes)], `owner-${scheme}.pdf`, { type: "application/pdf" });
        const postedForms: FormData[] = [];
        vi.stubGlobal(
          "fetch",
          vi.fn(async (_url: string, init?: RequestInit) => {
            if (init?.body instanceof FormData) postedForms.push(init.body);
            return Response.json({ taxInput: {}, result: {} });
          }),
        );

        const outcome = await executeIngestBatch({
          files: [lockedFile],
          options: RETURN_OPTIONS,
          names: { primary: "", spouse: "" },
          signal: new AbortController().signal,
          onProgress: () => undefined,
        });

        expect(postedForms).toHaveLength(1);
        const posted = postedForms[0];
        if (!posted) throw new Error("Expected posted FormData");
        expect([...posted.keys()].some((key) => key.startsWith("triageImage:"))).toBe(false);

        const uploaded = posted.getAll("files").filter((entry): entry is File => typeof entry !== "string")[0];
        if (!uploaded) throw new Error("Expected uploaded File");
        expect(uploaded).not.toBe(lockedFile);
        const uploadedBytes = new Uint8Array(await uploaded.arrayBuffer());
        expect(hasEncryptDictionary(uploadedBytes)).toBe(false);
        const recovered = await PDFDocument.load(uploadedBytes);
        expect(recovered.getPageCount()).toBe(2);
        expect(recovered.getPage(0).getSize()).toEqual({ width, height: 680 });
        expect(recovered.getTitle()).toBe("Synthetic Form W-2");
        expect(outcome.unlockedFiles).toEqual([uploaded]);

        const onUnlocked = vi.fn();
        const form = buildIngestForm(RETURN_OPTIONS, { primary: "", spouse: "" }, [lockedFile]);
        await requestIngest(form, () => undefined, undefined, { onUnlocked });
        expect(onUnlocked).toHaveBeenCalledTimes(1);
        const reported = onUnlocked.mock.calls[0]?.[0] as File[] | undefined;
        expect(reported?.length).toBe(1);
        expect(reported?.[0]).not.toBe(lockedFile);
      }),
      { numRuns: 4 },
    );
  });

  it("preserves plain PDFs, synthetic non-PDF bytes, intact ZIPs, and pre-aborted signals without invoking onUnlocked", async () => {
    const { original } = await fixture("unused-secret", 450);
    const plainPdf = new File([new Uint8Array(original)], "plain.pdf", { type: "application/pdf" });
    const fakePdf = new File(["not-a-pdf"], "synthetic.pdf", { type: "application/pdf" });
    const zipWithPdf = new File([makeZip([{ name: "inside.pdf", content: original }])], "packet.zip", { type: "application/zip" });

    for (const file of [plainPdf, fakePdf, zipWithPdf]) {
      const postedForms: FormData[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
          if (init?.body instanceof FormData) postedForms.push(init.body);
          return Response.json({ taxInput: {}, result: {} });
        }),
      );
      const onUnlocked = vi.fn();
      const form = buildIngestForm(RETURN_OPTIONS, { primary: "", spouse: "" }, [file]);
      await requestIngest(form, () => undefined, undefined, { onUnlocked });
      expect(onUnlocked).not.toHaveBeenCalled();
      expect(postedForms).toHaveLength(1);
      expect(postedForms[0]).toBe(form);
      const uploaded = postedForms[0]?.getAll("files").filter((entry): entry is File => typeof entry !== "string") ?? [];
      expect(uploaded.map((entry) => entry.name)).toEqual([file.name]);
    }

    const controller = new AbortController();
    controller.abort();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const onUnlocked = vi.fn();
    const abortedForm = buildIngestForm(RETURN_OPTIONS, { primary: "", spouse: "" }, [plainPdf]);
    await expect(requestIngest(abortedForm, () => undefined, controller.signal, { onUnlocked })).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(onUnlocked).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
