import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadLocalTemplate } from "../src/server/paths.js";

it.each([false, true])("loads mixed roots and checks packaged bytes for state=%s", async (state) => {
  const root = mkdtempSync(join(tmpdir(), "mixed-forms-"));
  try {
    const assets = join(root, "assets/forms/2025");
    const dist = join(root, "dist/forms");
    const entry = state ? "states/sample.pdf" : "sample.pdf";
    const path = join(dist, "2025", entry);
    const manifest = join(dist, "forms-2025.sha256");
    const bytes = Buffer.from("%PDF-1.7\n%%EOF\n");
    const load = () => loadLocalTemplate(root, 2025, "sample", state);
    mkdirSync(assets, { recursive: true });
    mkdirSync(join(dist, "2025/states"), { recursive: true });
    writeFileSync(join(assets, "f1040.pdf"), bytes);
    writeFileSync(path, "%PDF-1.7");
    await expect(load()).rejects.toThrow(/Truncated/);
    writeFileSync(path, bytes);
    expect(await load()).toEqual(new Uint8Array(bytes));
    writeFileSync(manifest, `${createHash("sha256").update(bytes).digest("hex")}  ${entry}\n`);
    expect(await load()).toEqual(new Uint8Array(bytes));
    writeFileSync(path, "%PDF-1.6\n%%EOF\n");
    await expect(load()).rejects.toThrow(/SHA-256 mismatch/);
    for (const invalid of ["", "bad", "0".repeat(64) + "  unrelated.pdf"]) {
      writeFileSync(manifest, invalid);
      await expect(load()).rejects.toThrow(/SHA-256/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
