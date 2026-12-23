import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, resolve } from "node:path";
import { DocumentImportError } from "../../src/parsers/index.js";

export class LocalPdfError extends DocumentImportError {
  override name = "LocalPdfError";
}

const MAX_TEXT_BYTES = 64 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const MISSING_POPPLER = "Install Poppler (pdftotext) to read PDFs on the local server.";
const PDF_READ_ERROR = "pdftotext could not read the local PDF.";

interface BunPdfRuntime {
  spawn(
    command: string[],
    options: { stdin: Blob; stdout: "pipe"; stderr: "ignore" },
  ): { stdout: ReadableStream<Uint8Array>; exited: Promise<number>; kill(): void };
}

function isBunRuntime(value: unknown): value is BunPdfRuntime {
  return typeof value === "object" && value !== null && "spawn" in value && typeof value.spawn === "function";
}

function resolveExecutable(binary: string): string | null {
  const searchPath: string = process.env.PATH ?? "";
  return (
    searchPath
      .split(delimiter)
      .filter((directory) => directory !== "")
      .map((directory) => resolve(directory, binary))
      .find(isExecutable) ?? null
  );
}

function isExecutable(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function readWithBun(bun: BunPdfRuntime, pdf: Uint8Array, args: string[]): Promise<string> {
  const executable = resolveExecutable("pdftotext");
  if (!executable) throw new LocalPdfError(MISSING_POPPLER);
  const child = bun.spawn([executable, ...args], { stdin: new Blob([Uint8Array.from(pdf)]), stdout: "pipe", stderr: "ignore" });
  const timeout = setTimeout(() => child.kill(), TIMEOUT_MS);
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_TEXT_BYTES) throw new LocalPdfError("The PDF text exceeds the local extraction limit.");
      chunks.push(decoder.decode(value, { stream: true }));
    }
    if ((await child.exited) !== 0) throw new LocalPdfError(PDF_READ_ERROR);
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    child.kill();
    clearTimeout(timeout);
    reader.releaseLock();
  }
}

function readWithNode(pdf: Uint8Array | string, args: string[]): Promise<string> {
  return new Promise((resolveOutput, reject) => {
    const child = execFile("pdftotext", args, { encoding: "utf8", maxBuffer: MAX_TEXT_BYTES, timeout: TIMEOUT_MS }, (error, stdout) => {
      if (error?.code === "ENOENT") {
        reject(new LocalPdfError(MISSING_POPPLER));
      } else if (error) {
        reject(new LocalPdfError(PDF_READ_ERROR));
      } else {
        resolveOutput(stdout);
      }
    });
    if (typeof pdf !== "string") {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(pdf);
    } else {
      child.stdin?.end();
    }
  });
}

export async function extractPdfPagesLocal(pdf: Uint8Array | string): Promise<string[]> {
  const input = typeof pdf === "string" ? resolve(pdf) : "-";
  const args = ["-layout", "-enc", "UTF-8", input, "-"];
  const runtime: object = globalThis;
  const bun = "Bun" in runtime && isBunRuntime(runtime.Bun) ? runtime.Bun : undefined;
  const output = bun && typeof pdf !== "string" ? await readWithBun(bun, pdf, args) : await readWithNode(pdf, args);
  const pages = output.split("\f");
  if (pages.at(-1)?.trim() === "") pages.pop();
  if (!pages.some((page) => page.trim())) {
    throw new LocalPdfError("The PDF has no text layer. Use an OCR-enabled PDF or a structured export.");
  }
  return pages;
}
