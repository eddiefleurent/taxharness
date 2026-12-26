import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it.each([
  ["tax_year", 503],
  ["continuous", 502],
] as const)("preserves the pinned %s form through a transient HTTP %i", async (mode, status) => {
  const root = mkdtempSync(join(tmpdir(), "irs-retry-"));
  const pdf = "%PDF-1.7\n2025 pinned form\n";
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.url ?? "");
    if (requests.length === 1) res.writeHead(status).end("temporary failure");
    else if (req.url === requests[0]) res.end(pdf);
    else res.writeHead(404).end();
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject).listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing HTTP port");
    const dir = join(root, "scripts/dev");
    mkdirSync(dir, { recursive: true });
    for (const file of ["fetch-forms.sh", "fetch-state-urls.sh", "fetch-browser-download.sh", "verify-form-checksum.sh"]) {
      copyFileSync(join("scripts/dev", file), join(dir, file));
    }
    writeFileSync(join(dir, "forms-2025.sha256"), `${createHash("sha256").update(pdf).digest("hex")}  f1040.pdf\n`);
    const stub = (name: string, body: string) => writeFileSync(join(root, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    stub("bun", `case "$*" in *--irs-list*) echo "${mode} f1040.pdf" ;; esac`);
    stub("pdfinfo", "exit 1");
    stub("pdftotext", 'cat "$3"');
    stub(
      "curl",
      [
        "args=()",
        'for arg in "$@"; do',
        `case "$arg" in https://www.irs.gov/*) arg="$LOCAL_URL/\${arg#https://www.irs.gov/}" ;; http://*|https://*) exit 2 ;; esac`,
        'args+=("$arg")',
        "done",
        `exec "$REAL_CURL" -q --noproxy "*" "\${args[@]}"`,
      ].join("\n"),
    );
    await promisify(execFile)("bash", [join(dir, "fetch-forms.sh"), "--year", "2025"], {
      env: {
        PATH: `${root}:${process.env.PATH}`,
        REAL_CURL: execFileSync("bash", ["-c", "command -v curl"], { encoding: "utf8" }).trim(),
        LOCAL_URL: `http://127.0.0.1:${address.port}`,
      },
    });
    expect(requests).toEqual([requests[0], requests[0]]);
    expect(readFileSync(join(root, "assets/forms/2025/f1040.pdf"), "utf8")).toBe(pdf);
  } finally {
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
});
