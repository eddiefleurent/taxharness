import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { verify2026FederalSchemaParity } from "../../scripts/verify/check-2026-schema-parity.js";
import { FORM_1040V_FIELDS } from "../../src/export/federal/f1040v-fields.js";
import { writeVoucherPackets } from "../../src/mcp/packet/vouchers.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { loadLocalTemplate } from "../../src/workspace/local-templates.js";

async function buildPdf(title: string, fieldNames: readonly string[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  fieldNames.forEach((name, index) => {
    const field = form.createTextField(name);
    field.addToPage(page, { x: 50, y: 700 - index * 20, width: 150, height: 16 });
  });
  return doc.save();
}

function makeRepo2026(
  root: string,
  f1040esEntry: Record<string, unknown> = {
    file: "f1040es.pdf",
    jurisdiction: "US",
    category: "payment_voucher",
    fetchMode: "next_year",
    sha256: "",
  },
): void {
  mkdirSync(join(root, "config"), { recursive: true });
  mkdirSync(join(root, "scripts", "dev"), { recursive: true });
  mkdirSync(join(root, "assets", "forms", "2025"), { recursive: true });
  mkdirSync(join(root, "assets", "forms", "2026"), { recursive: true });
  writeFileSync(
    join(root, "config", "forms-2026.manifest.json"),
    JSON.stringify({
      taxYear: 2026,
      states: {},
      federal: { core: {}, supporting: {}, paymentVoucher: { f1040es: true }, amendment: {} },
      stateTemplates: { official: {}, creditSchedules: {}, amendment: {} },
      downloads: { f1040es: f1040esEntry },
    }),
  );
}

describe("upgraded 2026 checkouts with an awaiting-release 1040-ES voucher", () => {
  it("fetch continues past a stale cached 1040-ES and reports the next-year revision awaiting release", () => {
    const dir = mkdtempSync(join(tmpdir(), "stale-voucher-fetch-"));
    try {
      const stubDir = join(dir, "bin");
      const scriptDir = join(dir, "scripts", "dev");
      mkdirSync(stubDir, { recursive: true });
      mkdirSync(scriptDir, { recursive: true });
      for (const file of [
        "scripts/dev/fetch-forms.sh",
        "scripts/dev/fetch-state-urls.sh",
        "scripts/dev/fetch-browser-download.sh",
        "scripts/dev/verify-form-checksum.sh",
      ]) {
        copyFileSync(join(process.cwd(), file), join(scriptDir, file.split("/").at(-1)!));
      }
      writeFileSync(join(scriptDir, "forms-2026.sha256"), `${"a".repeat(64)}  f1040.pdf\n`);
      const stale = "%PDF-1.7\n2026 Form 1040-ES\n%%EOF\n";
      mkdirSync(join(dir, "assets", "forms", "2026"), { recursive: true });
      writeFileSync(join(dir, "assets", "forms", "2026", "f1040es.pdf"), stale);
      const bunStub = [
        "#!/usr/bin/env bash",
        'case "$*" in',
        '  *--years*) printf "2026\\n" ;;',
        '  *--irs-list*) printf "next_year_optional f1040es.pdf\\n" ;;',
        '  *"--list state-official"*) ;;',
        '  *"--list state-amendment"*) ;;',
        "  *) exit 1 ;;",
        "esac",
        "",
      ].join("\n");
      writeFileSync(join(stubDir, "bun"), bunStub, { mode: 0o755 });
      writeFileSync(join(stubDir, "curl"), "#!/usr/bin/env bash\nexit 22\n", { mode: 0o755 });
      writeFileSync(join(stubDir, "pdfinfo"), "#!/usr/bin/env bash\nexit 1\n", { mode: 0o755 });
      writeFileSync(join(stubDir, "pdftotext"), '#!/usr/bin/env bash\ncat "$3"\n', { mode: 0o755 });
      const env = {
        ...process.env,
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        GH_TOKEN: "",
        GITHUB_TOKEN: "",
        TAXHARNESS_FORMS_MIRROR_URL: "",
      };
      const run = spawnSync("bash", [join(scriptDir, "fetch-forms.sh"), "--year", "2026"], { encoding: "utf8", env });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain("awaiting IRS release");
      expect(run.stderr).not.toContain("cached f1040es.pdf failed its checksum");
      expect(run.stdout).toContain("Unavailable 2026 IRS forms: f1040es.pdf");
      expect(readFileSync(join(dir, "assets", "forms", "2026", "f1040es.pdf"), "utf8")).toBe(stale);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("schema parity treats a stale previous-revision 1040-ES PDF as awaiting release and checks only the requested revision", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stale-voucher-parity-"));
    try {
      makeRepo2026(dir);
      const baseline = await buildPdf("2026 Form 1040-ES", ["topmostSubform[0].Page14[0].f14_1[0]"]);
      const stale = await buildPdf("2026 Form 1040-ES", ["topmostSubform[0].Page14[0].f14_1[0]"]);
      const requested = await buildPdf("2027 Form 1040-ES", ["topmostSubform[0].Page14[0].f14_1[0]"]);
      writeFileSync(join(dir, "assets", "forms", "2025", "f1040es.pdf"), baseline);
      writeFileSync(join(dir, "assets", "forms", "2026", "f1040es.pdf"), stale);

      const staleReport = await verify2026FederalSchemaParity({
        rootDir: dir,
        requireTemplates: true,
        zeroDriftKeys: ["f1040es"],
        dedicatedKeys: [],
      });
      expect(staleReport.ok).toBe(true);
      expect(staleReport.checked).toEqual([]);
      expect(staleReport.awaitingRelease).toEqual(["f1040es"]);

      writeFileSync(join(dir, "assets", "forms", "2026", "f1040es.pdf"), requested);
      const requestedReport = await verify2026FederalSchemaParity({
        rootDir: dir,
        requireTemplates: true,
        zeroDriftKeys: ["f1040es"],
        dedicatedKeys: [],
      });
      expect(requestedReport.ok).toBe(true);
      expect(requestedReport.checked).toEqual(["f1040es"]);
      expect(requestedReport.awaitingRelease).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("template loader ignores a stale cached unpinned voucher while exports skip only that voucher", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stale-voucher-export-"));
    try {
      const repoRoot = join(dir, "repo");
      mkdirSync(repoRoot, { recursive: true });
      makeRepo2026(repoRoot);
      const stale = Buffer.from("%PDF-1.7\nstale 2026 voucher\n%%EOF\n");
      writeFileSync(join(repoRoot, "assets", "forms", "2026", "f1040es.pdf"), stale);
      const validVoucher = Buffer.from(await buildPdf("2026 Form 1040-V", Object.values(FORM_1040V_FIELDS)));
      writeFileSync(join(repoRoot, "assets", "forms", "2026", "f1040v.pdf"), validVoucher);
      const voucherHash = createHash("sha256").update(validVoucher).digest("hex");
      writeFileSync(join(repoRoot, "scripts", "dev", "forms-2026.sha256"), `${voucherHash}  f1040v.pdf\n`);

      expect(await loadLocalTemplate(repoRoot, 2026, "f1040es")).toBeUndefined();
      expect(await loadLocalTemplate(repoRoot, 2026, "f1040v")).toEqual(new Uint8Array(validVoucher));

      const draft: TaxReturnInputDraft = {
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        w2s: [{ id: "w2", owner: "primary", employer: "Acme", box1WagesCents: 120_000_00, box2FedWithheldCents: 0 }],
      };
      const input = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(input);
      const outputDir = join(dir, "out");
      mkdirSync(outputDir, { recursive: true });
      const files: Array<{ kind: string; path: string; bytes: number; isOfficialForm: boolean }> = [];
      const written = await writeVoucherPackets({
        input,
        result,
        templatesRoot: join(repoRoot, "assets", "forms", "2026"),
        repoRoot,
        filer: undefined,
        flatten: false,
        outputDir,
        writtenPaths: [],
        files,
        options: { includeVouchers: true, includeExtension4868: false },
      });
      expect(written.voucherWarnings).toContain("Form 1040-ES template not provided; skipped.");
      expect(files.map((file) => file.kind)).toEqual(["form_1040v_voucher"]);
      expect(existsSync(join(outputDir, "04-form-1040v-payment-voucher.pdf"))).toBe(true);
      expect(existsSync(join(outputDir, "06-form-1040es-quarterly.pdf"))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
