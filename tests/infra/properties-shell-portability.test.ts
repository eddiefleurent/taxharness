import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const FETCH_SCRIPTS = ["fetch-forms.sh", "fetch-state-urls.sh", "fetch-browser-download.sh", "verify-form-checksum.sh"];
const tempDir = mkdtempSync(join(tmpdir(), "taxharness-shell-"));

afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

function which(tool: string): string {
  return spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
}

describe("fetch scripts stay portable to stock macOS", () => {
  it.each(FETCH_SCRIPTS)("%s avoids Bash 4 builtins and bare expansion of possibly empty form lists", (name) => {
    const source = readFileSync(join(REPO_ROOT, "scripts/dev", name), "utf8");
    expect(source).not.toMatch(/\b(mapfile|readarray)\b/);
    expect(source).not.toMatch(/\bin "\$\{(IRS|STATE|AMENDMENT_STATE)_FORMS\[@\]\}"/);
  });

  it.skipIf(!which("shasum"))("verifies checksums with shasum when sha256sum is absent", () => {
    for (const tool of ["bash", "shasum", "awk"]) symlinkSync(which(tool), join(tempDir, tool));
    const file = join(tempDir, "form.pdf");
    const manifest = join(tempDir, "forms.sha256");
    writeFileSync(file, "%PDF-synthetic");
    writeFileSync(manifest, `${createHash("sha256").update("%PDF-synthetic").digest("hex")}  form.pdf\n`);
    const verify = () =>
      spawnSync(join(tempDir, "bash"), [join(REPO_ROOT, "scripts/dev/verify-form-checksum.sh"), "form.pdf", file, manifest], {
        encoding: "utf8",
        env: { PATH: tempDir },
      });
    expect(verify().status).toBe(0);
    writeFileSync(file, "%PDF-tampered");
    const mismatch = verify();
    expect(mismatch.status).toBe(1);
    expect(mismatch.stderr).toContain("SHA-256 mismatch");
  });
});
