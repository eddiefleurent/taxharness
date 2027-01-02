import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { listBySection, loadFormManifest, parseStateFilter } from "../../scripts/dev/form-manifest.js";
import {
  buildMissingTemplatesPayload,
  formatFetchFormsCommand,
  renderFullFilingPacketPdf,
  returnStateCodes,
} from "../../src/export/index.js";
import { formatWriteError, sanitizePacketError } from "../../src/mcp/io/local-fs.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { formatRenderedPacketError, mcpPostGenBlockedPayload } from "../../src/mcp/packet/packet-error.js";
import { dispatchLocalTxfWithOutputPath } from "../../src/mcp/packet/txf-output.js";
import { sanitizeExportWriteError } from "../../src/mcp/workspace/export.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/index.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`synthetic ${code}`), { code });
}

const realBun = spawnSync("bash", ["-c", 'command -v bun || echo "$HOME/.bun/bin/bun"'], { encoding: "utf8" }).stdout.trim();
const realSha256sum = spawnSync("bash", ["-c", "command -v sha256sum"], { encoding: "utf8" }).stdout.trim();
const manifestCli = join(process.cwd(), "scripts/dev/form-manifest.ts");

function runManifestCli(args: readonly string[]) {
  return spawnSync(realBun, [manifestCli, ...args], { encoding: "utf8" });
}

const BASE_W2 = [
  { id: "w1", owner: "primary" as const, employer: "Synthetic Employer", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 },
];

const READY_AMEND_INPUT = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  state: "TX" as const,
  roundingMode: "wholeDollar" as const,
  federalDependentCredits: { dependents: [] },
  w2s: BASE_W2,
};

const VALID_AMENDMENT = {
  original: { ...READY_AMEND_INPUT, w2s: [] },
  previouslyAdjusted: false,
  paidCents: 0,
  overpaymentCents: 0,
  reason: "income",
  confirmed: true,
};

describe("property: scoped form manifest filtering and fetch-forms flags", () => {
  it("filters state-official and state-amendment strictly by jurisdiction for none, single, multi, and all", () => {
    const manifest2025 = loadFormManifest(2025);
    const allOfficial = [...Object.keys(manifest2025.stateTemplates.official), ...Object.keys(manifest2025.stateTemplates.creditSchedules)];
    const allAmendment = Object.keys(manifest2025.stateTemplates.amendment);

    expect(listBySection(manifest2025, "state-official", parseStateFilter("none"))).toEqual([]);
    expect(listBySection(manifest2025, "state-amendment", parseStateFilter("none"))).toEqual([]);
    expect(listBySection(manifest2025, "state-official", parseStateFilter("all"))).toEqual(allOfficial);
    expect(listBySection(manifest2025, "state-amendment", parseStateFilter("all"))).toEqual(allAmendment);

    const ncOfficial = listBySection(manifest2025, "state-official", parseStateFilter("NC"));
    expect(ncOfficial.length).toBeGreaterThan(0);
    expect(ncOfficial.every((k) => manifest2025.downloads[k]?.jurisdiction === "NC")).toBe(true);

    const ncCaOfficial = listBySection(manifest2025, "state-official", parseStateFilter("nc, ca"));
    const expectedNcCa = allOfficial.filter((k) => {
      const jur = manifest2025.downloads[k]?.jurisdiction;
      return jur === "NC" || jur === "CA";
    });
    expect(ncCaOfficial).toEqual(expectedNcCa);
    expect(ncCaOfficial.some((k) => manifest2025.downloads[k]?.jurisdiction === "NC")).toBe(true);
    expect(ncCaOfficial.some((k) => manifest2025.downloads[k]?.jurisdiction === "CA")).toBe(true);

    const availableStates = [...new Set(allOfficial.map((k) => manifest2025.downloads[k]?.jurisdiction ?? "").filter(Boolean))];
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...availableStates), { minLength: 1, maxLength: 4 }),
        fc.constantFrom("state-official", "state-amendment"),
        (codes, section) => {
          const source = section === "state-official" ? allOfficial : allAmendment;
          const expected = source.filter((k) => codes.includes(manifest2025.downloads[k]?.jurisdiction ?? ""));
          const cli = runManifestCli(["--year", "2025", `--state=${codes.join(",")}`, "--list", section]);
          expect(cli.status, cli.stderr).toBe(0);
          const actual = cli.stdout
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
          expect(actual).toEqual(expected);
        },
      ),
      { numRuns: 16 },
    );

    const noneCli = runManifestCli(["--year", "2025", "--state", "none", "--list", "state-official"]);
    expect(noneCli.status).toBe(0);
    expect(noneCli.stdout.trim()).toBe("");

    const allCli = runManifestCli(["--year", "2025", "--state", "all", "--list", "state-official"]);
    expect(allCli.status).toBe(0);
    expect(allCli.stdout.trim().split(/\r?\n/)).toEqual(allOfficial);

    const year2026 = loadFormManifest(2026);
    const cli2026 = runManifestCli(["--year", "2026", "--state", "AZ,WI", "--list", "state-amendment"]);
    expect(cli2026.status, cli2026.stderr).toBe(0);
    expect(cli2026.stdout.trim().split(/\r?\n/)).toEqual(
      Object.keys(year2026.stateTemplates.amendment).filter((k) => ["AZ", "WI"].includes(year2026.downloads[k]?.jurisdiction ?? "")),
    );

    for (const bad of ["", "N", "NORTH", "NC,", "NC,12"]) {
      expect(() => parseStateFilter(bad)).toThrow();
    }
  });

  it("passes --state before --list and scopes checksum verification across sha256sum and shasum without unrelated state failures", () => {
    const dir = tempDir("fetch-scope-");
    const stubDir = join(dir, "bin");
    const scriptDir = join(dir, "scripts", "dev");
    const statesDir = join(dir, "assets", "forms", "2025", "states");
    mkdirSync(stubDir, { recursive: true });
    mkdirSync(scriptDir, { recursive: true });
    mkdirSync(statesDir, { recursive: true });
    for (const file of ["fetch-forms.sh", "fetch-state-urls.sh", "fetch-browser-download.sh", "verify-form-checksum.sh"]) {
      copyFileSync(join(process.cwd(), "scripts/dev", file), join(scriptDir, file));
    }
    const goodPdf = "%PDF-1.7\n2025 scoped form\n";
    const hash = createHash("sha256").update(goodPdf).digest("hex");
    writeFileSync(
      join(scriptDir, "forms-2025.sha256"),
      [`${hash}  f1040.pdf`, `${hash}  states/nc_d400.pdf`, `${hash}  states/ca_540.pdf`, `${hash}  states/ny_it112r.pdf`, ""].join("\n"),
    );
    writeFileSync(join(dir, "good.pdf"), goodPdf);
    writeFileSync(join(statesDir, "ca_540.pdf"), "%PDF-1.7\n2025 corrupted ca form\n");
    const bunLog = join(dir, "bun.log");
    const shaLog = join(dir, "sha.log");

    writeFileSync(
      join(stubDir, "bun"),
      [
        "#!/usr/bin/env bash",
        'printf "%s\\n" "$*" >> "$BUN_LOG"',
        'case "$*" in',
        '  *--years*) printf "2025\\n" ;;',
        '  *--irs-list*) printf "tax_year f1040.pdf\\n" ;;',
        '  *"--state NC --list state-official"*) printf "nc_d400\\n" ;;',
        '  *"--state all --list state-official"*) printf "nc_d400\\n" ;;',
        '  *"--list state-official"*) ;;',
        '  *"--list state-amendment"*) ;;',
        '  *--state-url*) printf "https://example.test/nc_d400.pdf\\n" ;;',
        "  *) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    writeFileSync(
      join(stubDir, "curl"),
      [
        "#!/usr/bin/env bash",
        'out=""',
        'while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -A|-H|-w) shift 2 ;; *) shift ;; esac; done',
        'cp "$FETCH_TEST_DIR/good.pdf" "$out"',
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    if (realSha256sum) {
      writeFileSync(
        join(stubDir, "sha256sum"),
        [
          "#!/usr/bin/env bash",
          'case " $* " in',
          '  *" --check "*)',
          '    input="$(mktemp)"',
          '    last=""',
          '    for arg in "$@"; do last="$arg"; done',
          '    if [ -f "$last" ]; then',
          '      printf "FILE:%s\\n" "$last" >> "$SHA_LOG"',
          '      "$REAL_SHA256SUM" "$@"',
          "    else",
          '      cat > "$input"',
          '      printf "STDIN:%s\\n" "$(tr "\\n" "|" < "$input")" >> "$SHA_LOG"',
          '      "$REAL_SHA256SUM" "$@" < "$input"',
          "    fi",
          '    rc=$?; rm -f "$input"; exit "$rc" ;;',
          '  *) exec "$REAL_SHA256SUM" "$@" ;;',
          "esac",
          "",
        ].join("\n"),
        { mode: 0o755 },
      );
    }
    writeFileSync(join(stubDir, "pdfinfo"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
    writeFileSync(join(stubDir, "pdftotext"), '#!/usr/bin/env bash\ncat "$3"\n', { mode: 0o755 });

    const baseEnv = {
      ...process.env,
      PATH: `${stubDir}:${process.env.PATH ?? ""}`,
      FETCH_TEST_DIR: dir,
      BUN_LOG: bunLog,
      SHA_LOG: shaLog,
      REAL_SHA256SUM: realSha256sum,
      REPAIR_CACHED_FORMS: "1",
    };

    const scoped = spawnSync("bash", [join(scriptDir, "fetch-forms.sh"), "--year=2025", "--state=nc"], { encoding: "utf8", env: baseEnv });
    expect(scoped.status, scoped.stderr).toBe(0);
    const scopedBunCalls = readFileSync(bunLog, "utf8");
    expect(scopedBunCalls).toContain("--year 2025 --state NC --list state-official");
    expect(scopedBunCalls).toContain("--year 2025 --state NC --list state-amendment");
    if (realSha256sum) {
      const scopedShaCalls = readFileSync(shaLog, "utf8");
      expect(scopedShaCalls).toContain("STDIN:");
      expect(scopedShaCalls).toContain("f1040.pdf");
      expect(scopedShaCalls).toContain("states/nc_d400.pdf");
      expect(scopedShaCalls).not.toContain("states/ca_540.pdf");
      expect(scopedShaCalls).not.toContain("states/ny_it112r.pdf");
    }

    writeFileSync(bunLog, "");
    writeFileSync(shaLog, "");
    const noneRun = spawnSync("bash", [join(scriptDir, "fetch-forms.sh"), "--year", "2025", "--state", "none"], {
      encoding: "utf8",
      env: baseEnv,
    });
    expect(noneRun.status, noneRun.stderr).toBe(0);
    expect(readFileSync(bunLog, "utf8")).toContain("--state none --list state-official");
    if (realSha256sum) {
      const noneShaCalls = readFileSync(shaLog, "utf8");
      expect(noneShaCalls).toContain("f1040.pdf");
      expect(noneShaCalls).not.toContain("states/nc_d400.pdf");
      expect(noneShaCalls).not.toContain("states/ca_540.pdf");
    }

    writeFileSync(shaLog, "");
    const allFail = spawnSync("bash", [join(scriptDir, "fetch-forms.sh"), "--year", "2025", "--state", "all"], {
      encoding: "utf8",
      env: baseEnv,
    });
    expect(allFail.status).not.toBe(0);
    if (realSha256sum) {
      expect(readFileSync(shaLog, "utf8")).toContain("FILE:");
    }

    const shasumPath = spawnSync("bash", ["-c", "command -v shasum"], { encoding: "utf8" }).stdout.trim();
    if (shasumPath) {
      const macBinDir = join(dir, "mac-bin");
      mkdirSync(macBinDir, { recursive: true });
      for (const tool of ["bash", "bun", "curl", "pdfinfo", "pdftotext"]) {
        const target = tool === "bash" ? "/bin/bash" : join(stubDir, tool);
        symlinkSync(target, join(macBinDir, tool));
      }
      for (const util of ["awk", "cat", "cp", "dirname", "grep", "head", "ls", "mkdir", "mv", "pwd", "rm", "rmdir", "tr"]) {
        const utilPath = spawnSync("bash", ["-c", `command -v ${util}`], { encoding: "utf8" }).stdout.trim();
        if (utilPath) symlinkSync(utilPath, join(macBinDir, util));
      }
      symlinkSync(shasumPath, join(macBinDir, "shasum"));
      const macEnv = { ...baseEnv, PATH: macBinDir };
      const macNone = spawnSync(join(macBinDir, "bash"), [join(scriptDir, "fetch-forms.sh"), "--year", "2025", "--state", "none"], {
        encoding: "utf8",
        env: macEnv,
      });
      expect(macNone.status, macNone.stderr).toBe(0);
      const macNc = spawnSync(join(macBinDir, "bash"), [join(scriptDir, "fetch-forms.sh"), "--year", "2025", "--state", "NC"], {
        encoding: "utf8",
        env: macEnv,
      });
      expect(macNc.status, macNc.stderr).toBe(0);
    }

    const badState = spawnSync("bash", [join(scriptDir, "fetch-forms.sh"), "--year", "2025", "--state", "INVALID"], {
      encoding: "utf8",
      env: baseEnv,
    });
    expect(badState.status).toBe(2);
    expect(badState.stderr).toContain("--state");
  });
});

describe("property: scoped fetch-forms command hints and missing-template payloads", () => {
  it("computes sorted unique state codes and formats YEAR/STATE commands", () => {
    const statePool: FilingStateCode[] = ["NC", "CA", "NY", "TX", "VA", "CO"];
    fc.assert(
      fc.property(
        fc.constantFrom(2024, 2025, 2026),
        fc.array(fc.constantFrom(...statePool), { minLength: 0, maxLength: 4 }),
        (year, codes) => {
          const expectedSorted = [...new Set(codes)].sort();
          const expectedCmd = `make fetch-forms YEAR=${year} STATE=${expectedSorted.length > 0 ? expectedSorted.join(",") : "none"}`;
          expect(formatFetchFormsCommand(year, codes)).toBe(expectedCmd);

          const singleState: FilingStateCode | "none" = codes[0] ?? "none";
          expect(returnStateCodes({ state: singleState })).toEqual(singleState === "none" ? [] : [singleState]);

          if (codes.length > 0) {
            expect(
              returnStateCodes({
                state: "TX",
                partYearStates: codes.map((code) => ({ state: code, residency: "part_year", stateSourceIncomeCents: 100_000 })),
              }),
            ).toEqual(expectedSorted);
          }

          const payload = buildMissingTemplatesPayload(year, ["f1040"], codes);
          expect(payload.suggestedCommand).toBe(expectedCmd);
          expect(payload.error).toContain("Run make fetch-forms");
          expect(payload.error).toContain(`Run ${expectedCmd}.`);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("attaches suggestedCommand across renderFullFilingPacketPdf, formatRenderedPacketError, and mcpPostGenBlockedPayload", async () => {
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      partYearStates: [
        { state: "NC", residency: "part_year", stateSourceIncomeCents: 5_000_000 },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
      ],
      roundingMode: "wholeDollar",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: BASE_W2,
    });
    const result = calculateReturn(parsed);
    const expectedCmd = "make fetch-forms YEAR=2025 STATE=CA,NC";

    const rendered = await renderFullFilingPacketPdf(parsed, {
      loadIrsTemplate: async () => undefined,
      loadStateTemplate: async () => undefined,
    });
    expect(rendered.ok).toBe(false);
    if (!rendered.ok && rendered.code === "irs_template_unavailable") {
      expect(rendered.suggestedCommand).toBe(expectedCmd);
      expect(rendered.message).toContain(`Run ${expectedCmd}.`);
      const formatted = formatRenderedPacketError(rendered, result.invariants, (t) => t);
      expect(formatted.payload.suggestedCommand).toBe(expectedCmd);
    } else {
      throw new Error(`Expected irs_template_unavailable, got ${rendered.ok ? "ok" : rendered.code}`);
    }

    const postGen = mcpPostGenBlockedPayload(
      { status: "draft", reasons: [], manualSteps: [] },
      [],
      ["f1040"],
      false,
      (t) => t,
      expectedCmd,
    );
    expect(postGen.suggestedCommand).toBe(expectedCmd);
    expect(String(postGen.error)).toContain("Run make fetch-forms");
    expect(String(postGen.error)).toContain(expectedCmd);
  });
});

describe("property: shared write-error formatting for ENOSPC/EDQUOT/EROFS and errno coverage", () => {
  it("maps disk-full, quota, read-only, fd-limit, and filesystem errno codes consistently across all writers", () => {
    const cases: Array<{ code: string; pattern: RegExp }> = [
      { code: "ENOSPC", pattern: /No space left on device/i },
      { code: "EDQUOT", pattern: /quota exceeded/i },
      { code: "EROFS", pattern: /Read-only filesystem/i },
      { code: "EMFILE", pattern: /Too many open files/i },
      { code: "ENFILE", pattern: /Too many open files/i },
      { code: "EEXIST", pattern: /already exists/i },
      { code: "ENOENT", pattern: /Parent directory does not exist/i },
      { code: "ELOOP", pattern: /Symlink rejected/i },
      { code: "EACCES", pattern: /Permission denied/i },
      { code: "EPERM", pattern: /Permission denied/i },
    ];

    for (const { code, pattern } of cases) {
      const err = errnoError(code);
      expect(formatWriteError(err, { target: "artifact", fallback: "fallback" })).toMatch(pattern);
      expect(sanitizePacketError(err)).toMatch(pattern);
      expect(sanitizeExportWriteError(err)).toMatch(pattern);
    }
    expect(sanitizePacketError(errnoError("EEXIST"))).toContain("overwrite: true");
    expect(formatWriteError(new Error("boom"), { target: "artifact", fallback: "fallback" })).toBe("fallback");
    expect(sanitizePacketError(new Error("boom"))).toBe("Failed to generate or write filing packet.");
    expect(sanitizeExportWriteError(new Error("boom"))).toBe("Failed to write export file.");
  });

  it("surfaces ENOSPC, EDQUOT, EROFS, EMFILE, and ENFILE from amendReturn packet writes", async () => {
    const out = tempDir("amend-errno-");
    const cases: Array<{ code: string; expected: string }> = [
      { code: "ENOSPC", expected: "No space left on device" },
      { code: "EDQUOT", expected: "quota exceeded" },
      { code: "EROFS", expected: "Read-only filesystem" },
      { code: "EMFILE", expected: "Too many open files" },
      { code: "ENFILE", expected: "Too many open files" },
    ];
    for (const { code, expected } of cases) {
      const res = await amendReturn(
        { input: READY_AMEND_INPUT, amendment: VALID_AMENDMENT, packet: true, outputDir: out },
        {
          generatePacket: async () => {
            throw errnoError(code);
          },
        },
      );
      expect(res.isError).toBe(true);
      const payload = JSON.parse(res.content[0]?.text ?? "{}") as { error?: string };
      expect(payload.error ?? "").toContain(expected);
      expect(payload.error ?? "").toContain("amendment output");
    }
  });

  it("surfaces actionable ENOENT and EEXIST messages from dispatchLocalTxfWithOutputPath", () => {
    const dir = tempDir("txf-errno-");
    const missingParent = join(dir, "missing", "out.txf");
    const enoent = dispatchLocalTxfWithOutputPath({ input: READY_AMEND_INPUT, outputPath: missingParent });
    expect(enoent.isError).toBe(true);
    expect(String((JSON.parse(enoent.content[0]?.text ?? "{}") as { error?: string }).error)).toContain(
      "Parent directory does not exist for TXF outputPath",
    );

    const existing = join(dir, "existing.txf");
    writeFileSync(existing, "already-here");
    const eexist = dispatchLocalTxfWithOutputPath({ input: READY_AMEND_INPUT, outputPath: existing });
    expect(eexist.isError).toBe(true);
    expect(String((JSON.parse(eexist.content[0]?.text ?? "{}") as { error?: string }).error)).toContain(
      "Output file already exists at outputPath",
    );
  });
});
