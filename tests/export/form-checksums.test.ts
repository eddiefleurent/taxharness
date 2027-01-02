import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import {
  AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  CORE_IRS_FORM_KEYS,
  CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
  SUPPORTING_IRS_FORM_TEMPLATE_KEYS,
} from "../../src/export/acroform-manifest.js";
import { localTemplatePath, resolveLocalFormsDir } from "../../src/server/paths.js";

const verifier = join(process.cwd(), "scripts/dev/verify-form-checksum.sh");
const realManifestCli = join(process.cwd(), "scripts/dev/form-manifest.ts");
const realBun = spawnSync("bash", ["-c", 'command -v bun || echo "$HOME/.bun/bin/bun"'], { encoding: "utf8" }).stdout.trim();

function makeBunStub(routes: { years?: string; irsList?: string; stateOfficial?: string; stateAmendment?: string }): string {
  const years = routes.years ?? "2025";
  const lines = [
    "#!/usr/bin/env bash",
    'case "$*" in',
    `  *--years*) printf "${years}\\n" ;;`,
    `  *SUPPORTED_ACROFORM_YEARS*) printf "${years}\\n" ;;`,
  ];
  if (routes.irsList) lines.push(`  *--irs-list*) printf "${routes.irsList}\\n" ;;`);
  else lines.push("  *--irs-list*) ;;");
  if (routes.stateOfficial) lines.push(`  *"--list state-official"*) printf "${routes.stateOfficial}\\n" ;;`);
  else lines.push('  *"--list state-official"*) ;;');
  if (routes.stateAmendment) lines.push(`  *"--list state-amendment"*) printf "${routes.stateAmendment}\\n" ;;`);
  else lines.push('  *"--list state-amendment"*) ;;');
  lines.push('  *--state-url*) shift; exec "$REAL_BUN" "$REAL_MANIFEST_CLI" "$@" ;;');
  lines.push("  *) exit 1 ;;");
  lines.push("esac");
  lines.push("");
  return lines.join("\n");
}

describe("IRS and state form checksum verification", () => {
  it("pins each IRS and state template exactly once", () => {
    const lines = readFileSync("scripts/dev/forms-2025.sha256", "utf8").trim().split("\n");
    expect(lines.every((line) => /^[0-9a-f]{64} {2}(states\/)?[a-z0-9_]+\.pdf$/.test(line))).toBe(true);
    expect(lines.map((line) => line.slice(66)).sort()).toEqual(
      [
        ...[...CORE_IRS_FORM_KEYS, ...SUPPORTING_IRS_FORM_TEMPLATE_KEYS, ...PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS].map(
          (name) => `${name}.pdf`,
        ),
        "f1040x.pdf",
        ...OFFICIAL_STATE_FORM_TEMPLATE_KEYS.map((name) => `states/${name}.pdf`),
        ...CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS.map((name) => `states/${name}.pdf`),
        ...AMENDMENT_STATE_FORM_TEMPLATE_KEYS.map((name) => `states/${name}.pdf`),
      ].sort(),
    );
    expect(lines).toHaveLength(156);
  });

  it("accepts pinned bytes (including states/ entries) and rejects tampering, traversal, missing pins and duplicate pins", () => {
    const dir = mkdtempSync(join(tmpdir(), "form-checksum-"));
    try {
      const pdf = join(dir, "form.pdf");
      const manifest = join(dir, "forms.sha256");
      const content = "%PDF-1.7\nfixture";
      const hash = createHash("sha256").update(content).digest("hex");
      const entry = `${hash}  form.pdf\n`;
      const stateEntry = `${hash}  states/nc_d400.pdf\n`;
      const verify = (name = "form.pdf") => spawnSync("bash", [verifier, name, pdf, manifest], { encoding: "utf8" }).status;
      writeFileSync(pdf, content);
      writeFileSync(manifest, entry + stateEntry);
      expect(verify("form.pdf")).toBe(0);
      expect(verify("states/nc_d400.pdf")).toBe(0);
      expect(verify("../evil.pdf")).not.toBe(0);
      writeFileSync(pdf, `${content}tampered`);
      expect(verify()).not.toBe(0);
      writeFileSync(pdf, content);
      writeFileSync(manifest, "");
      expect(verify()).not.toBe(0);
      writeFileSync(manifest, entry + entry);
      expect(verify()).not.toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("retries state downloads with the default curl User-Agent and falls back to the release mirror", () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-state-forms-"));
    try {
      const stubDir = join(dir, "bin");
      const scriptDir = join(dir, "scripts", "dev");
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(scriptDir, { recursive: true });
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-forms.sh"), join(scriptDir, "fetch-forms.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-state-urls.sh"), join(scriptDir, "fetch-state-urls.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-browser-download.sh"), join(scriptDir, "fetch-browser-download.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/verify-form-checksum.sh"), join(scriptDir, "verify-form-checksum.sh"));
      const goodPdf = "%PDF-1.7\n2025 good state form\n";
      const hash = createHash("sha256").update(goodPdf).digest("hex");
      writeFileSync(join(scriptDir, "forms-2025.sha256"), `${hash}  states/nc_d400.pdf\n${hash}  states/co_dr0104.pdf\n`);
      const bunStub = makeBunStub({ stateOfficial: "nc_d400\\nco_dr0104" });
      const curlStub = [
        "#!/usr/bin/env bash",
        'out=""',
        'url=""',
        'ua=""',
        'while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -A) ua="$2"; shift 2 ;; -w) shift 2 ;; http*) url="$1"; shift ;; *) shift ;; esac; done',
        'case "$url" in',
        '  *ncdor*) if printf "%s" "$ua" | grep -q "TaxHarness"; then exit 22; fi; cp "$FETCH_TEST_DIR/good.pdf" "$out" ;;',
        "  *tax.colorado.gov*) exit 22 ;;",
        '  *github.com/*/releases/download/*) cp "$FETCH_TEST_DIR/good.pdf" "$out" ;;',
        "  *) exit 22 ;;",
        "esac",
        "",
      ].join("\n");
      const writeStub = (name: string, content: string) => writeFileSync(join(stubDir, name), content, { mode: 0o755 });
      writeStub("bun", bunStub);
      writeStub("curl", curlStub);
      writeStub("gh", "#!/usr/bin/env bash\nexit 1\n");
      writeStub("pdfinfo", "#!/usr/bin/env bash\nexit 1\n");
      writeStub("pdftotext", '#!/usr/bin/env bash\ncat "$3"\n');
      writeFileSync(join(dir, "good.pdf"), goodPdf);
      const env = {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        FETCH_TEST_DIR: dir,
        REAL_BUN: realBun,
        REAL_MANIFEST_CLI: realManifestCli,
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
      };
      const run = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], { encoding: "utf8", env });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("Retried https://www.ncdor.gov/");
      expect(run.stdout).toContain("Falling back to pinned release mirror for states/co_dr0104.pdf");
      for (const slot of ["nc_d400.pdf", "co_dr0104.pdf"]) {
        expect(readFileSync(join(dir, "assets", "forms", "2025", "states", slot), "utf8")).toBe(goodPdf);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to the second IRS URL when the first download fails its checksum", () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-forms-"));
    try {
      const stubDir = join(dir, "bin");
      const scriptDir = join(dir, "scripts", "dev");
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(scriptDir, { recursive: true });
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-forms.sh"), join(scriptDir, "fetch-forms.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-state-urls.sh"), join(scriptDir, "fetch-state-urls.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-browser-download.sh"), join(scriptDir, "fetch-browser-download.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/verify-form-checksum.sh"), join(scriptDir, "verify-form-checksum.sh"));
      const goodPdf = "%PDF-1.7\n2025 good form\n";
      const badPdf = "%PDF-1.7\n2025 wrong revision\n";
      const hash = createHash("sha256").update(goodPdf).digest("hex");
      writeFileSync(join(scriptDir, "forms-2025.sha256"), `${hash}  f1040.pdf\n`);
      writeFileSync(join(dir, "good.pdf"), goodPdf);
      writeFileSync(join(dir, "bad.pdf"), badPdf);
      const bunStub = makeBunStub({ irsList: "tax_year f1040.pdf" });
      const curlStub = [
        "#!/usr/bin/env bash",
        'out=""',
        'url=""',
        'while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -w) shift 2 ;; http*) url="$1"; shift ;; *) shift ;; esac; done',
        'case "$url" in *ncdor*) printf "404" ;; *irs-prior*) cp "$FETCH_TEST_DIR/bad.pdf" "$out" ;; *) cp "$FETCH_TEST_DIR/good.pdf" "$out" ;; esac',
        "",
      ].join("\n");
      writeFileSync(join(stubDir, "bun"), bunStub, { mode: 0o755 });
      writeFileSync(join(stubDir, "curl"), curlStub, { mode: 0o755 });
      writeFileSync(join(stubDir, "pdfinfo"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
      writeFileSync(join(stubDir, "pdftotext"), '#!/usr/bin/env bash\ncat "$3"\n', { mode: 0o755 });
      chmodSync(join(stubDir, "bun"), 0o755);
      chmodSync(join(stubDir, "curl"), 0o755);
      chmodSync(join(stubDir, "pdfinfo"), 0o755);
      chmodSync(join(stubDir, "pdftotext"), 0o755);
      const env = {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        FETCH_TEST_DIR: dir,
        REAL_BUN: realBun,
        REAL_MANIFEST_CLI: realManifestCli,
      };
      const run = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], { encoding: "utf8", env });
      expect(run.status, run.stderr).toBe(0);
      const dest = join(dir, "assets", "forms", "2025", "f1040.pdf");
      expect(readFileSync(dest, "utf8")).toBe(goodPdf);
      expect(run.stdout).toContain("Falling back to");
      writeFileSync(dest, badPdf);
      const cached = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], { encoding: "utf8", env });
      expect(cached.status).not.toBe(0);
      expect(cached.stderr).toContain("FORCE=1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to the mirror when a rolling state URL returns a checksum mismatch", () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-state-rolling-"));
    try {
      const stubDir = join(dir, "bin");
      const scriptDir = join(dir, "scripts", "dev");
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(scriptDir, { recursive: true });
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-forms.sh"), join(scriptDir, "fetch-forms.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-state-urls.sh"), join(scriptDir, "fetch-state-urls.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-browser-download.sh"), join(scriptDir, "fetch-browser-download.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/verify-form-checksum.sh"), join(scriptDir, "verify-form-checksum.sh"));
      const goodPdf = "%PDF-1.7\n2025 pinned rolling state form\n";
      const driftedPdf = "%PDF-1.7\n2026 drifted rolling state form\n";
      const hash = createHash("sha256").update(goodPdf).digest("hex");
      const rollingKeys = ["il_1040", "ut_tc40", "pa_nrh"];
      writeFileSync(join(scriptDir, "forms-2025.sha256"), `${rollingKeys.map((k) => `${hash}  states/${k}.pdf`).join("\n")}\n`);
      writeFileSync(join(dir, "good.pdf"), goodPdf);
      writeFileSync(join(dir, "drifted.pdf"), driftedPdf);
      const bunStub = makeBunStub({ stateOfficial: "il_1040\\nut_tc40\\npa_nrh" });
      const curlStub = [
        "#!/usr/bin/env bash",
        'out=""',
        'url=""',
        'while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -A|-H|-w) shift 2 ;; http*) url="$1"; shift ;; *) shift ;; esac; done',
        'case "$url" in',
        '  *github.com/*/releases/download/*) cp "$FETCH_TEST_DIR/good.pdf" "$out" ;;',
        '  *tax.illinois.gov*|*files.tax.utah.gov*|*pa.gov*) cp "$FETCH_TEST_DIR/drifted.pdf" "$out" ;;',
        "  *) exit 22 ;;",
        "esac",
        "",
      ].join("\n");
      const writeStub = (name: string, content: string) => writeFileSync(join(stubDir, name), content, { mode: 0o755 });
      writeStub("bun", bunStub);
      writeStub("curl", curlStub);
      writeStub("gh", "#!/usr/bin/env bash\nexit 1\n");
      const env = {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        FETCH_TEST_DIR: dir,
        REAL_BUN: realBun,
        REAL_MANIFEST_CLI: realManifestCli,
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
        TAXHARNESS_FORMS_MIRROR_URL: "",
      };
      const run = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], { encoding: "utf8", env });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain("Warning: checksum mismatch for states/il_1040.pdf");
      expect(run.stdout).toContain("Falling back to pinned release mirror for states/il_1040.pdf");
      expect(run.stdout).toContain("Falling back to pinned release mirror for states/ut_tc40.pdf");
      expect(run.stdout).toContain("Falling back to pinned release mirror for states/pa_nrh.pdf");
      for (const key of rollingKeys) {
        expect(readFileSync(join(dir, "assets", "forms", "2025", "states", `${key}.pdf`), "utf8")).toBe(goodPdf);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("serves WAF-blocked me_1040me.pdf from TAXHARNESS_FORMS_MIRROR_URL without GH_TOKEN and verifies SHA-256", () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-state-mirror-url-"));
    try {
      const stubDir = join(dir, "bin");
      const scriptDir = join(dir, "scripts", "dev");
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(scriptDir, { recursive: true });
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-forms.sh"), join(scriptDir, "fetch-forms.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-state-urls.sh"), join(scriptDir, "fetch-state-urls.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-browser-download.sh"), join(scriptDir, "fetch-browser-download.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/verify-form-checksum.sh"), join(scriptDir, "verify-form-checksum.sh"));
      const goodPdf = "%PDF-1.7\n2025 pinned maine 1040me\n";
      const badPdf = "%PDF-1.7\n2025 tampered maine 1040me\n";
      const hash = createHash("sha256").update(goodPdf).digest("hex");
      writeFileSync(join(scriptDir, "forms-2025.sha256"), `${hash}  states/me_1040me.pdf\n`);
      writeFileSync(join(dir, "good.pdf"), goodPdf);
      writeFileSync(join(dir, "bad.pdf"), badPdf);
      const bunStub = makeBunStub({ stateOfficial: "me_1040me" });
      const curlStub = [
        "#!/usr/bin/env bash",
        'out=""',
        'url=""',
        'while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -A|-H|-w) shift 2 ;; http*) url="$1"; shift ;; *) shift ;; esac; done',
        'case "$url" in',
        "  *maine.gov*) exit 22 ;;",
        '  https://mirror.example.test/good/me_1040me.pdf) cp "$FETCH_TEST_DIR/good.pdf" "$out" ;;',
        '  https://mirror.example.test/bad/me_1040me.pdf) cp "$FETCH_TEST_DIR/bad.pdf" "$out" ;;',
        "  *) exit 22 ;;",
        "esac",
        "",
      ].join("\n");
      const writeStub = (name: string, content: string) => writeFileSync(join(stubDir, name), content, { mode: 0o755 });
      writeStub("bun", bunStub);
      writeStub("curl", curlStub);
      writeStub("gh", "#!/usr/bin/env bash\nexit 1\n");
      const baseEnv = {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        FETCH_TEST_DIR: dir,
        REAL_BUN: realBun,
        REAL_MANIFEST_CLI: realManifestCli,
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
      };
      const okRun = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], {
        encoding: "utf8",
        env: { ...baseEnv, TAXHARNESS_FORMS_MIRROR_URL: "https://mirror.example.test/good/" },
      });
      expect(okRun.status, okRun.stderr).toBe(0);
      expect(readFileSync(join(dir, "assets", "forms", "2025", "states", "me_1040me.pdf"), "utf8")).toBe(goodPdf);

      rmSync(join(dir, "assets", "forms", "2025", "states", "me_1040me.pdf"), { force: true });
      const badRun = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], {
        encoding: "utf8",
        env: { ...baseEnv, TAXHARNESS_FORMS_MIRROR_URL: "https://mirror.example.test/bad" },
      });
      expect(badRun.status).not.toBe(0);
      expect(badRun.stderr).toContain("GH_TOKEN");
      expect(badRun.stderr).toContain("TAXHARNESS_FORMS_MIRROR_URL");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("continues downloading later state and amendment templates after a failure and reports all failed keys", () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-state-accumulate-"));
    try {
      const stubDir = join(dir, "bin");
      const scriptDir = join(dir, "scripts", "dev");
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(scriptDir, { recursive: true });
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-forms.sh"), join(scriptDir, "fetch-forms.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-state-urls.sh"), join(scriptDir, "fetch-state-urls.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-browser-download.sh"), join(scriptDir, "fetch-browser-download.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/verify-form-checksum.sh"), join(scriptDir, "verify-form-checksum.sh"));
      const goodPdf = "%PDF-1.7\n2025 good state form\n";
      const hash = createHash("sha256").update(goodPdf).digest("hex");
      const keys = ["me_1040me", "mo_nri", "ca_schx", "ny_it201x"];
      writeFileSync(join(scriptDir, "forms-2025.sha256"), `${keys.map((k) => `${hash}  states/${k}.pdf`).join("\n")}\n`);
      writeFileSync(join(dir, "good.pdf"), goodPdf);
      const bunStub = makeBunStub({ stateOfficial: "me_1040me\\nmo_nri", stateAmendment: "ca_schx\\nny_it201x" });
      const curlStub = [
        "#!/usr/bin/env bash",
        'out=""',
        'url=""',
        'while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -A|-H|-w) shift 2 ;; http*) url="$1"; shift ;; *) shift ;; esac; done',
        'case "$url" in',
        '  *dor.mo.gov*|*ftb.ca.gov*) cp "$FETCH_TEST_DIR/good.pdf" "$out" ;;',
        "  *) exit 22 ;;",
        "esac",
        "",
      ].join("\n");
      const writeStub = (name: string, content: string) => writeFileSync(join(stubDir, name), content, { mode: 0o755 });
      writeStub("bun", bunStub);
      writeStub("curl", curlStub);
      writeStub("gh", "#!/usr/bin/env bash\nexit 1\n");
      const env = {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        FETCH_TEST_DIR: dir,
        REAL_BUN: realBun,
        REAL_MANIFEST_CLI: realManifestCli,
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
        TAXHARNESS_FORMS_MIRROR_URL: "",
      };
      const run = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], { encoding: "utf8", env });
      expect(run.status).not.toBe(0);
      const statesDir = join(dir, "assets", "forms", "2025", "states");
      expect(readFileSync(join(statesDir, "mo_nri.pdf"), "utf8")).toBe(goodPdf);
      expect(readFileSync(join(statesDir, "ca_schx.pdf"), "utf8")).toBe(goodPdf);
      expect(existsSync(join(statesDir, "me_1040me.pdf"))).toBe(false);
      expect(existsSync(join(statesDir, "me_1040me.pdf.tmp"))).toBe(false);
      expect(existsSync(join(statesDir, "ny_it201x.pdf"))).toBe(false);
      expect(run.stderr).toContain("failed to download 2 state form template(s): me_1040me ny_it201x");
      expect(run.stderr).toContain("GH_TOKEN");
      expect(run.stderr).toContain("TAXHARNESS_FORMS_MIRROR_URL");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("pins all 2026 federal and state templates in scripts/dev/forms-2026.sha256 without duplicates", () => {
    const manifest2026 = loadFormManifest(2026);
    const lines = readFileSync("scripts/dev/forms-2026.sha256", "utf8").trim().split("\n");
    expect(lines.every((line) => /^[0-9a-f]{64} {2}(?:states\/)?[a-z0-9_]+\.pdf$/.test(line))).toBe(true);
    const files = lines.map((line) => line.slice(66));
    const federalFiles = files.filter((file) => !file.startsWith("states/"));
    const stateFiles = files.filter((file) => file.startsWith("states/"));
    expect(federalFiles).toHaveLength(53);
    expect(stateFiles).toHaveLength(47);
    expect(lines).toHaveLength(100);
    expect(new Set(files).size).toBe(100);
    expect([...files].sort()).toEqual(
      Object.values(manifest2026.downloads)
        .filter((entry) => entry.sha256.length > 0)
        .map((entry) => entry.file)
        .sort(),
    );
  });

  it("fetches both 2025 and 2026 independently and supports --year selection without clobbering 2025", () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-multiyear-"));
    try {
      const stubDir = join(dir, "bin");
      const scriptDir = join(dir, "scripts", "dev");
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(scriptDir, { recursive: true });
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-forms.sh"), join(scriptDir, "fetch-forms.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-state-urls.sh"), join(scriptDir, "fetch-state-urls.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-browser-download.sh"), join(scriptDir, "fetch-browser-download.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/verify-form-checksum.sh"), join(scriptDir, "verify-form-checksum.sh"));

      const pdf2025 = "%PDF-1.7\n2025 form 1040\n";
      const pdf2026 = "%PDF-1.7\n2026 form 1040\n";
      const hash2025 = createHash("sha256").update(pdf2025).digest("hex");
      const hash2026 = createHash("sha256").update(pdf2026).digest("hex");
      writeFileSync(join(scriptDir, "forms-2025.sha256"), `${hash2025}  f1040.pdf\n`);
      writeFileSync(join(scriptDir, "forms-2026.sha256"), `${hash2026}  f1040.pdf\n`);
      writeFileSync(join(dir, "f1040-2025.pdf"), pdf2025);
      writeFileSync(join(dir, "f1040-2026.pdf"), pdf2026);

      const bunStub = makeBunStub({ years: "2025\\n2026", irsList: "tax_year f1040.pdf" });
      const curlStub = [
        "#!/usr/bin/env bash",
        'out=""',
        'url=""',
        'while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -A|-H|-w) shift 2 ;; http*) url="$1"; shift ;; *) shift ;; esac; done',
        'case "$url" in',
        '  *--2025.pdf) cp "$FETCH_TEST_DIR/f1040-2025.pdf" "$out" ;;',
        "  *--2026.pdf) exit 22 ;;",
        '  *irs-pdf/f1040.pdf) cp "$FETCH_TEST_DIR/f1040-2026.pdf" "$out" ;;',
        "  *) exit 22 ;;",
        "esac",
        "",
      ].join("\n");
      const writeStub = (name: string, content: string) => writeFileSync(join(stubDir, name), content, { mode: 0o755 });
      writeStub("bun", bunStub);
      writeStub("curl", curlStub);
      writeStub("pdfinfo", "#!/usr/bin/env bash\nexit 1\n");
      writeStub("pdftotext", '#!/usr/bin/env bash\ncat "$3"\n');

      const env = {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        FETCH_TEST_DIR: dir,
        REAL_BUN: realBun,
        REAL_MANIFEST_CLI: realManifestCli,
      };
      const allRun = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], { encoding: "utf8", env });
      expect(allRun.status, allRun.stderr).toBe(0);
      expect(readFileSync(join(dir, "assets", "forms", "2025", "f1040.pdf"), "utf8")).toBe(pdf2025);
      expect(readFileSync(join(dir, "assets", "forms", "2026", "f1040.pdf"), "utf8")).toBe(pdf2026);

      const singleYearRun = spawnSync("bash", [join(scriptDir, "fetch-forms.sh"), "--year", "2026"], { encoding: "utf8", env });
      expect(singleYearRun.status, singleYearRun.stderr).toBe(0);
      expect(readFileSync(join(dir, "assets", "forms", "2025", "f1040.pdf"), "utf8")).toBe(pdf2025);
      expect(readFileSync(join(dir, "assets", "forms", "2026", "f1040.pdf"), "utf8")).toBe(pdf2026);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fetches shared rolling ia_102 URL across 2025 mirror and 2026 live bytes without clobbering either year", () => {
    const dir = mkdtempSync(join(tmpdir(), "fetch-ia102-shared-url-"));
    try {
      const stubDir = join(dir, "bin");
      const scriptDir = join(dir, "scripts", "dev");
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(scriptDir, { recursive: true });
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-forms.sh"), join(scriptDir, "fetch-forms.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-state-urls.sh"), join(scriptDir, "fetch-state-urls.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/fetch-browser-download.sh"), join(scriptDir, "fetch-browser-download.sh"));
      copyFileSync(join(process.cwd(), "scripts/dev/verify-form-checksum.sh"), join(scriptDir, "verify-form-checksum.sh"));

      const pdf2025 = "%PDF-1.7\n2025 ia 102 revision 41-171e\n";
      const pdf2026 = "%PDF-1.7\n2026 ia 102 revision\n";
      const hash2025 = createHash("sha256").update(pdf2025).digest("hex");
      const hash2026 = createHash("sha256").update(pdf2026).digest("hex");
      writeFileSync(join(scriptDir, "forms-2025.sha256"), `${hash2025}  states/ia_102.pdf\n`);
      writeFileSync(join(scriptDir, "forms-2026.sha256"), `${hash2026}  states/ia_102.pdf\n`);
      writeFileSync(join(dir, "ia_102-2025.pdf"), pdf2025);
      writeFileSync(join(dir, "ia_102-2026.pdf"), pdf2026);

      const url2025 = loadFormManifest(2025).downloads.ia_102?.url;
      const url2026 = loadFormManifest(2026).downloads.ia_102?.url;
      expect(url2025).toBe("https://revenue.iowa.gov/media/2785/download?inline=");
      expect(url2026).toBe(url2025);

      const bunStub = makeBunStub({ years: "2025\\n2026", stateAmendment: "ia_102" });
      const curlStub = [
        "#!/usr/bin/env bash",
        'out=""',
        'url=""',
        'while [ "$#" -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -A|-H|-w) shift 2 ;; http*) url="$1"; shift ;; *) shift ;; esac; done',
        'case "$url" in',
        '  *revenue.iowa.gov/media/2785/*) cp "$FETCH_TEST_DIR/ia_102-2026.pdf" "$out" ;;',
        '  *github.com/*/releases/download/forms-2025-mirror/ia_102.pdf) cp "$FETCH_TEST_DIR/ia_102-2025.pdf" "$out" ;;',
        "  *) exit 22 ;;",
        "esac",
        "",
      ].join("\n");
      const writeStub = (name: string, content: string) => writeFileSync(join(stubDir, name), content, { mode: 0o755 });
      writeStub("bun", bunStub);
      writeStub("curl", curlStub);
      writeStub("gh", "#!/usr/bin/env bash\nexit 1\n");

      const env = {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        FETCH_TEST_DIR: dir,
        REAL_BUN: realBun,
        REAL_MANIFEST_CLI: realManifestCli,
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
        TAXHARNESS_FORMS_MIRROR_URL: "",
      };
      const run = spawnSync("bash", [join(scriptDir, "fetch-forms.sh")], { encoding: "utf8", env });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain("Warning: checksum mismatch for states/ia_102.pdf");
      expect(run.stdout).toContain("Falling back to pinned release mirror for states/ia_102.pdf");
      expect(readFileSync(join(dir, "assets", "forms", "2025", "states", "ia_102.pdf"), "utf8")).toBe(pdf2025);
      expect(readFileSync(join(dir, "assets", "forms", "2026", "states", "ia_102.pdf"), "utf8")).toBe(pdf2026);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolves multi-year local form directories and templates across assets and dist for 2025 and 2026", () => {
    const dir = mkdtempSync(join(tmpdir(), "multiyear-paths-"));
    try {
      mkdirSync(join(dir, "assets", "forms", "2025", "states"), { recursive: true });
      mkdirSync(join(dir, "dist", "forms", "2026"), { recursive: true });
      writeFileSync(join(dir, "assets", "forms", "2025", "f1040.pdf"), "%PDF-1.7");
      writeFileSync(join(dir, "assets", "forms", "2025", "f1040x.pdf"), "%PDF-1.7");
      writeFileSync(join(dir, "assets", "forms", "2025", "states", "nc_d400.pdf"), "%PDF-1.7");
      writeFileSync(join(dir, "dist", "forms", "2026", "f1040.pdf"), "%PDF-1.7");
      writeFileSync(join(dir, "dist", "forms", "2026", "f1040v.pdf"), "%PDF-1.7");

      expect(resolveLocalFormsDir(dir, 2025)).toBe(join(dir, "assets", "forms", "2025"));
      expect(resolveLocalFormsDir(dir, 2026)).toBe(join(dir, "dist", "forms", "2026"));
      expect(localTemplatePath(dir, 2025, "f1040")).toBe(join(dir, "assets", "forms", "2025", "f1040.pdf"));
      expect(localTemplatePath(dir, 2025, "nc_d400", true)).toBe(join(dir, "assets", "forms", "2025", "states", "nc_d400.pdf"));
      expect(localTemplatePath(dir, 2026, "f1040v")).toBe(join(dir, "dist", "forms", "2026", "f1040v.pdf"));
      expect(localTemplatePath(dir, 2026, "f1040x")).toBe(join(dir, "assets", "forms", "2025", "f1040x.pdf"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
