import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findTemplatesRoot } from "../../src/mcp/packet/filing-packet.js";
import { formatCliVersion, formatListenError, parseLocalServerArgs } from "../../src/server/local-server.js";
import { findLocalFormsDir, localTemplatePath, readLocalPdfTemplate, resolveLocalFormsDir } from "../../src/server/paths.js";

const VALID_PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const tempDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-templates-cli-"));
  tempDirs.push(dir);
  return dir;
}

function sha256Hex(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Unified local PDF template resolution and integrity", () => {
  it("resolves identically between HTTP and MCP and prefers assets/forms over dist/forms", () => {
    const root = makeTempRoot();
    const assetsDir = join(root, "assets", "forms", "2025");
    const distDir = join(root, "dist", "forms", "2025");
    mkdirSync(assetsDir, { recursive: true });
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(assetsDir, "f1040.pdf"), VALID_PDF);
    writeFileSync(join(distDir, "f1040.pdf"), VALID_PDF);

    expect(findTemplatesRoot(2025, root)).toBe(assetsDir);
    expect(findLocalFormsDir(root, 2025)).toBe(assetsDir);
    expect(resolveLocalFormsDir(root, 2025)).toBe(assetsDir);
    expect(localTemplatePath(root, 2025, "f1040")).toBe(join(assetsDir, "f1040.pdf"));
  });

  it("falls back to dist/forms when assets/forms is absent", () => {
    const root = makeTempRoot();
    const distDir = join(root, "dist", "forms", "2025");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(join(distDir, "f1040.pdf"), VALID_PDF);

    expect(findTemplatesRoot(2025, root)).toBe(distDir);
    expect(resolveLocalFormsDir(root, 2025)).toBe(distDir);
    expect(localTemplatePath(root, 2025, "f1040")).toBe(join(distDir, "f1040.pdf"));
  });

  it("ignores symlinked template files", async () => {
    const root = makeTempRoot();
    const distDir = join(root, "dist", "forms", "2025");
    const externalFile = join(root, "real.pdf");
    mkdirSync(distDir, { recursive: true });
    writeFileSync(externalFile, VALID_PDF);
    symlinkSync(externalFile, join(distDir, "f1040.pdf"));

    expect(findTemplatesRoot(2025, root)).toBeNull();
    expect(await readLocalPdfTemplate(join(distDir, "f1040.pdf"))).toBeUndefined();
  });

  it("rejects files missing the %PDF- magic header", async () => {
    const root = makeTempRoot();
    const badPath = join(root, "f1040.pdf");
    writeFileSync(badPath, Buffer.from("not a pdf"));

    await expect(readLocalPdfTemplate(badPath, { rootDir: root, taxYear: 2025, entryName: "f1040.pdf" })).rejects.toThrow(/%PDF-/);
  });

  it("verifies sha256 manifest checksums when a manifest is present", async () => {
    const root = makeTempRoot();
    const formsDir = join(root, "assets", "forms", "2025");
    const manifestDir = join(root, "scripts", "dev");
    mkdirSync(formsDir, { recursive: true });
    mkdirSync(manifestDir, { recursive: true });

    const pdfPath = join(formsDir, "f1040.pdf");
    writeFileSync(pdfPath, VALID_PDF);
    const manifestPath = join(manifestDir, "forms-2025.sha256");
    writeFileSync(manifestPath, `${sha256Hex(VALID_PDF)}  f1040.pdf\n`);

    const loaded = await readLocalPdfTemplate(pdfPath, { rootDir: root, taxYear: 2025, entryName: "f1040.pdf" });
    expect(loaded).toEqual(new Uint8Array(VALID_PDF));

    writeFileSync(manifestPath, `${"0".repeat(64)}  f1040.pdf\n`);
    await expect(readLocalPdfTemplate(pdfPath, { rootDir: root, taxYear: 2025, entryName: "f1040.pdf" })).rejects.toThrow(
      /SHA-256 mismatch/,
    );
  });
});

describe("Local server CLI UX", () => {
  it("parses --version and -v flags", () => {
    expect(parseLocalServerArgs(["--version"], {}).version).toBe(true);
    expect(parseLocalServerArgs(["-v"], {}).version).toBe(true);
    expect(parseLocalServerArgs([], {}).version).toBe(false);
  });

  it("formats package name and version from package.json", () => {
    const root = makeTempRoot();
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "taxharness", version: "1.2.3" }));
    expect(formatCliVersion(root)).toBe("taxharness 1.2.3");
  });

  it("formats EADDRINUSE errors with a friendly --port suggestion", () => {
    const busyError = Object.assign(new Error("Failed to listen"), { code: "EADDRINUSE" });
    const message = formatListenError(busyError, "127.0.0.1", 8787);
    expect(message).toContain("8787");
    expect(message).toContain("already in use");
    expect(message).toContain("--port <other>");

    const ipv6Message = formatListenError(busyError, "::1", 9000);
    expect(ipv6Message).toContain("[::1]");
    expect(ipv6Message).toContain("9000");

    expect(formatListenError(new Error("boom"), "127.0.0.1", 8787)).toBeNull();
  });
});
