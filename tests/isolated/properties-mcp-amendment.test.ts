import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";
import type { generateAmendmentPacket } from "../../src/export/index.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateAmendment } from "../../src/tax/index.js";

const input = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  form1099Ints: [{ id: "private-id", payer: "Private Issuer", box1InterestCents: 115000 }],
};
const amendment = {
  original: { ...input, form1099Ints: [] },
  previouslyAdjusted: false,
  paidCents: 0,
  overpaymentCents: 0,
  reason: "income",
  confirmed: true,
};
function temp() {
  return realpathSync(mkdtempSync(join(tmpdir(), "amend-mcp-")));
}
describe("local amendment and roll-forward", () => {
  it("creates one separate draft only when given prior and new workspaces", async () => {
    const root = temp();
    try {
      const call = (args: unknown) => dispatchWorkspaceTool("taxharness_roll_forward", args, { root });
      const args = { workspace: "next", rollForwardFrom: "before" };
      expect((await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "before", input }, { root })).isError).toBeUndefined();
      expect((await call({ workspace: "before" })).isError).toBe(true);
      expect((await call({ ...args, input })).isError).toBe(true);
      const created = await call(args);
      expect(created.structuredContent).toMatchObject({ created: true, continuity: { sourceYear: 2025 } });
      expect(JSON.stringify(created)).not.toContain("Private Issuer");
      expect(JSON.stringify(created)).not.toContain(root);
      expect((await call(args)).isError).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it("previews without identifiers and refuses incomplete adjustment history", async () => {
    const call = (args: unknown) => dispatchWorkspaceTool("taxharness_amend_return", args);
    const preview = await call({ input, amendment });
    expect(preview.structuredContent).toMatchObject({
      report: {
        taxYear: 2025,
        rows: expect.arrayContaining([{ line: "1", originalCents: 0, changeCents: 115000, correctedCents: 115000 }]),
      },
    });
    expect(JSON.stringify(preview)).not.toMatch(/private-id|Private Issuer/i);
    expect((await call({ input, amendment: { ...amendment, previouslyAdjusted: true } })).isError).toBe(true);
    expect((await call({ input, amendment: { ...amendment, confirmed: false } })).isError).toBe(true);
  });
  it.skipIf(!existsSync("assets/forms/2025/f1040x.pdf"))("exports a private draft once without replacing it", async () => {
    const root = temp();
    try {
      const call = () => dispatchWorkspaceTool("taxharness_amend_return", { input, amendment, outputDir: root });
      const draft = await call();
      expect(draft.structuredContent).toMatchObject({ draft: "f1040x-draft.pdf" });
      const path = join(root, "f1040x-draft.pdf");
      const original = readFileSync(path);
      expect(original.subarray(0, 5).toString()).toBe("%PDF-");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect((await call()).isError).toBe(true);
      expect(readFileSync(path).equals(original)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it.skipIf(!existsSync("assets/forms/2025/f1040x.pdf"))("exports draft 1040-X from a non-root working directory", async () => {
    const root = temp();
    const prevCwd = process.cwd();
    try {
      process.chdir(tmpdir());
      const draft = await dispatchWorkspaceTool("taxharness_amend_return", { input, amendment, outputDir: root });
      expect(draft.isError).toBeUndefined();
      expect(draft.structuredContent).toMatchObject({ draft: "f1040x-draft.pdf" });
      expect(readFileSync(join(root, "f1040x-draft.pdf")).subarray(0, 5).toString()).toBe("%PDF-");
    } finally {
      process.chdir(prevCwd);
      rmSync(root, { recursive: true, force: true });
    }
  });
  it.skipIf(!existsSync("assets/forms/2025/f1040x.pdf"))("rejects a tampered f1040x.pdf template on draft export", async () => {
    const root = temp();
    const templatesDir = temp();
    try {
      writeFileSync(
        join(templatesDir, "f1040x.pdf"),
        Buffer.concat([readFileSync("assets/forms/2025/f1040x.pdf"), Buffer.from("\n% changed\n")]),
      );
      const result = await amendReturn({ input, amendment, outputDir: root }, { templatesDir });
      expect(result.isError).toBe(true);
      expect(existsSync(join(root, "f1040x-draft.pdf"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(templatesDir, { recursive: true, force: true });
    }
  });
  it("blocks draft PDF export with structured readiness reasons when baseline or corrected return is not ready while allowing preview", async () => {
    const root = temp();
    try {
      const unready = { ...input, filingStatus: "mfs" as const };
      const readyMfs = { ...input, filingStatus: "mfs" as const, spouseItemizes: false };
      const baselineBlockedArgs = { input: readyMfs, amendment: { ...amendment, original: { ...unready, form1099Ints: [] } } };
      const correctedBlockedArgs = { input: unready, amendment: { ...amendment, original: { ...readyMfs, form1099Ints: [] } } };

      const preview = await amendReturn(correctedBlockedArgs);
      expect(preview.isError).toBeUndefined();
      expect(preview.structuredContent).toMatchObject({ report: { taxYear: 2025 } });

      const blockedBaseline = await amendReturn({ ...baselineBlockedArgs, outputDir: root });
      expect(blockedBaseline.isError).toBe(true);
      expect(JSON.parse(blockedBaseline.content[0]?.text ?? "{}")).toMatchObject({
        error: "export_blocked_not_ready",
        baseline: { status: "draft", reasons: expect.arrayContaining([expect.objectContaining({ code: "MFS_SPOUSE_ITEMIZING_CHECK" })]) },
        corrected: { status: "ready", reasons: [] },
        reasons: expect.arrayContaining([expect.objectContaining({ code: "MFS_SPOUSE_ITEMIZING_CHECK" })]),
      });
      expect(existsSync(join(root, "f1040x-draft.pdf"))).toBe(false);

      const blockedCorrected = await amendReturn({ ...correctedBlockedArgs, outputDir: root });
      expect(blockedCorrected.isError).toBe(true);
      expect(JSON.parse(blockedCorrected.content[0]?.text ?? "{}")).toMatchObject({
        error: "export_blocked_not_ready",
        baseline: { status: "ready", reasons: [] },
        corrected: { status: "draft", reasons: expect.arrayContaining([expect.objectContaining({ code: "MFS_SPOUSE_ITEMIZING_CHECK" })]) },
        reasons: expect.arrayContaining([expect.objectContaining({ code: "MFS_SPOUSE_ITEMIZING_CHECK" })]),
      });
      expect(existsSync(join(root, "f1040x-draft.pdf"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("blocks draft PDF export for cents rounding, unconfirmed dependents, and invariants without leaking caller labels", async () => {
    const root = temp();
    try {
      const secretEmployer = "Secret Payroll Holdings 987-65-4321";
      const secretW2Id = "w2-987-65-4321";
      const centsUnconfirmed = {
        taxYear: 2025,
        filingStatus: "single" as const,
        state: "none" as const,
        roundingMode: "cents" as const,
        w2s: [{ id: secretW2Id, owner: "primary" as const, employer: secretEmployer, box1WagesCents: 100, box2FedWithheldCents: 200 }],
      };
      const blocked = await amendReturn({
        input: centsUnconfirmed,
        amendment: { ...amendment, original: { ...centsUnconfirmed, w2s: [] } },
        outputDir: root,
      });
      expect(blocked.isError).toBe(true);
      const rawText = blocked.content[0]?.text ?? "{}";
      expect(rawText).not.toContain(secretEmployer);
      expect(rawText).not.toContain(secretW2Id);
      const payload = JSON.parse(rawText);
      expect(payload).toMatchObject({
        error: "export_blocked_not_ready",
        status: "draft",
        reasons: expect.arrayContaining([
          expect.objectContaining({ code: "CENTS_ESTIMATE" }),
          expect.objectContaining({ code: "DEPENDENT_CREDIT_DEPENDENT_ROSTER" }),
        ]),
      });
      expect(payload.invariants.length).toBeGreaterThan(0);
      expect(existsSync(join(root, "f1040x-draft.pdf"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("previews Form 1040-X amendments across 2022, 2024, 2025, and 2026 and rejects mismatched years", async () => {
    for (const taxYear of [2022, 2024, 2025, 2026] as const) {
      const yearInput = { ...input, taxYear };
      const yearAmendment = { ...amendment, original: { ...yearInput, form1099Ints: [] } };
      const preview = await dispatchWorkspaceTool("taxharness_amend_return", { input: yearInput, amendment: yearAmendment });
      expect(preview.isError).toBeUndefined();
      expect(preview.structuredContent).toMatchObject({
        report: { taxYear, rows: expect.arrayContaining([{ line: "1", originalCents: 0, changeCents: 115000, correctedCents: 115000 }]) },
      });
    }
    const mismatched = await dispatchWorkspaceTool("taxharness_amend_return", {
      input: { ...input, taxYear: 2024 },
      amendment: { ...amendment, original: { ...input, taxYear: 2023, form1099Ints: [] } },
    });
    expect(mismatched.isError).toBe(true);
  });

  it.skipIf(!existsSync("assets/forms/2025/f1040x.pdf"))(
    "exports standalone Form 1040-X PDF drafts and safe checklist-only packets for 2022, 2024, and 2026",
    async () => {
      for (const taxYear of [2022, 2024, 2026] as const) {
        const draftDir = temp();
        const packetDir = temp();
        try {
          const yearInput = { ...input, taxYear };
          const yearAmendment = { ...amendment, original: { ...yearInput, form1099Ints: [] } };

          const draftRes = await dispatchWorkspaceTool("taxharness_amend_return", {
            input: yearInput,
            amendment: yearAmendment,
            outputDir: draftDir,
          });
          expect(draftRes.isError).toBeUndefined();
          expect(draftRes.structuredContent).toMatchObject({ draft: "f1040x-draft.pdf", report: { taxYear } });
          expect(readFileSync(join(draftDir, "f1040x-draft.pdf")).subarray(0, 5).toString()).toBe("%PDF-");

          const packetRes = await dispatchWorkspaceTool("taxharness_amend_return", {
            input: yearInput,
            amendment: yearAmendment,
            outputDir: packetDir,
            packet: true,
          });
          expect(packetRes.isError).toBeUndefined();
          expect(packetRes.structuredContent).toMatchObject({
            packet: "f1040x-packet.pdf",
            forms: ["f1040x"],
            removedForms: [],
            report: { taxYear },
            warnings: expect.arrayContaining([expect.stringContaining("only available for tax years 2025")]),
          });
          expect(readFileSync(join(packetDir, "f1040x-packet.pdf")).subarray(0, 5).toString()).toBe("%PDF-");
        } finally {
          rmSync(draftDir, { recursive: true, force: true });
          rmSync(packetDir, { recursive: true, force: true });
        }
      }
    },
    30_000,
  );

  it("succeeds for calculation-only amendReturn when scripts/ and assets/ are absent", async () => {
    const emptyRoot = temp();
    try {
      for (const taxYear of [2022, 2024, 2025, 2026] as const) {
        const yearInput = { ...input, taxYear };
        const yearAmendment = { ...amendment, original: { ...yearInput, form1099Ints: [] } };
        const preview = await amendReturn({ input: yearInput, amendment: yearAmendment }, { packageRoot: emptyRoot });
        expect(preview.isError).toBeUndefined();
        expect(preview.structuredContent).toMatchObject({
          report: { taxYear, rows: expect.arrayContaining([{ line: "1", originalCents: 0, changeCents: 115000, correctedCents: 115000 }]) },
        });
      }
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  it("loads pinned federal and state templates from dist/forms in packaged installs and falls back for non-AcroForm years", async () => {
    const packageRoot = temp();
    const out2025 = temp();
    const out2026 = temp();
    const out2024 = temp();
    try {
      const f1040xBytes = Buffer.from("%PDF-1.7\n% packaged f1040x\n");
      const f1040Bytes = Buffer.from("%PDF-1.7\n% packaged f1040\n");
      const caSchxBytes = Buffer.from("%PDF-1.7\n% packaged ca_schx\n");
      const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

      mkdirSync(join(packageRoot, "dist", "forms", "2025", "states"), { recursive: true });
      writeFileSync(join(packageRoot, "dist", "forms", "2025", "f1040x.pdf"), f1040xBytes);
      writeFileSync(join(packageRoot, "dist", "forms", "2025", "f1040.pdf"), f1040Bytes);
      writeFileSync(join(packageRoot, "dist", "forms", "2025", "states", "ca_schx.pdf"), caSchxBytes);
      writeFileSync(
        join(packageRoot, "dist", "forms", "forms-2025.sha256"),
        `${[`${sha256(f1040xBytes)}  f1040x.pdf`, `${sha256(f1040Bytes)}  f1040.pdf`, `${sha256(caSchxBytes)}  states/ca_schx.pdf`].join("\n")}\n`,
      );
      writeFileSync(join(packageRoot, "dist", "forms", "forms-2026.sha256"), `${sha256(f1040xBytes)}  f1040x.pdf\n`);

      const makeStubGenerator = (
        onLoad: (loader: (key: string) => Promise<Uint8Array | undefined>) => Promise<void>,
      ): typeof generateAmendmentPacket => {
        return async (corrected, raw, loadTemplate, filed) => {
          await onLoad(loadTemplate);
          const report = calculateAmendment(corrected, raw, calculateReturn, filed);
          return {
            pdf: new Uint8Array(Buffer.from("%PDF-1.7\n% stub packet\n")),
            report,
            forms: ["f1040x"],
            removedForms: [],
            warnings: [],
            diagnostics: [],
            manualSteps: [],
            pageCount: 1,
            statePackets: [],
          };
        };
      };

      const res2025 = await amendReturn(
        { input, amendment, outputDir: out2025, packet: true },
        {
          packageRoot,
          generatePacket: makeStubGenerator(async (load) => {
            expect(Buffer.from((await load("f1040x")) ?? new Uint8Array()).equals(f1040xBytes)).toBe(true);
            expect(Buffer.from((await load("f1040")) ?? new Uint8Array()).equals(f1040Bytes)).toBe(true);
            expect(Buffer.from((await load("states/ca_schx")) ?? new Uint8Array()).equals(caSchxBytes)).toBe(true);
          }),
        },
      );
      expect(res2025.isError).toBeUndefined();
      expect(existsSync(join(out2025, "f1040x-packet.pdf"))).toBe(true);

      const input2026 = { ...input, taxYear: 2026 };
      const res2026 = await amendReturn(
        { input: input2026, amendment: { ...amendment, original: { ...input2026, form1099Ints: [] } }, outputDir: out2026, packet: true },
        {
          packageRoot,
          generatePacket: makeStubGenerator(async (load) => {
            expect(Buffer.from((await load("f1040x")) ?? new Uint8Array()).equals(f1040xBytes)).toBe(true);
            expect(await load("f1040")).toBeUndefined();
          }),
        },
      );
      expect(res2026.isError).toBeUndefined();

      const input2024 = { ...input, taxYear: 2024 };
      const res2024 = await amendReturn(
        { input: input2024, amendment: { ...amendment, original: { ...input2024, form1099Ints: [] } }, outputDir: out2024, packet: true },
        {
          packageRoot,
          generatePacket: makeStubGenerator(async (load) => {
            expect(Buffer.from((await load("f1040x")) ?? new Uint8Array()).equals(f1040xBytes)).toBe(true);
            expect(await load("states/ca_schx")).toBeUndefined();
          }),
        },
      );
      expect(res2024.isError).toBeUndefined();
    } finally {
      rmSync(packageRoot, { recursive: true, force: true });
      rmSync(out2025, { recursive: true, force: true });
      rmSync(out2026, { recursive: true, force: true });
      rmSync(out2024, { recursive: true, force: true });
    }
  });

  it("rejects tampered PDFs and symlinks when loading packaged templates from dist/forms", async () => {
    const packageRoot = temp();
    const outTampered = temp();
    const outSymlink = temp();
    try {
      const validBytes = Buffer.from("%PDF-1.7\n% valid f1040x\n");
      const hash = createHash("sha256").update(validBytes).digest("hex");
      mkdirSync(join(packageRoot, "dist", "forms", "2025"), { recursive: true });
      writeFileSync(join(packageRoot, "dist", "forms", "forms-2025.sha256"), `${hash}  f1040x.pdf\n`);
      writeFileSync(join(packageRoot, "dist", "forms", "2025", "f1040x.pdf"), Buffer.concat([validBytes, Buffer.from("% tampered\n")]));

      const tampered = await amendReturn({ input, amendment, outputDir: outTampered }, { packageRoot });
      expect(tampered.isError).toBe(true);
      expect(existsSync(join(outTampered, "f1040x-draft.pdf"))).toBe(false);

      const externalPdf = join(packageRoot, "external-f1040x.pdf");
      writeFileSync(externalPdf, validBytes);
      rmSync(join(packageRoot, "dist", "forms", "2025", "f1040x.pdf"));
      symlinkSync(externalPdf, join(packageRoot, "dist", "forms", "2025", "f1040x.pdf"));

      const symlinked = await amendReturn({ input, amendment, outputDir: outSymlink }, { packageRoot });
      expect(symlinked.isError).toBe(true);
      expect(existsSync(join(outSymlink, "f1040x-draft.pdf"))).toBe(false);
    } finally {
      rmSync(packageRoot, { recursive: true, force: true });
      rmSync(outTampered, { recursive: true, force: true });
      rmSync(outSymlink, { recursive: true, force: true });
    }
  });

  it("stages all 13 state amendment PDFs and forms-2025.sha256 via copy-form-templates.ts --year 2025", () => {
    const stageRoot = temp();
    try {
      const repoRoot = resolve(process.cwd());
      const manifest = loadFormManifest(2025, repoRoot);
      const amendmentStateKeys = Object.keys(manifest.stateTemplates.amendment);
      expect(amendmentStateKeys).toHaveLength(13);

      mkdirSync(join(stageRoot, "config"), { recursive: true });
      mkdirSync(join(stageRoot, "scripts", "dev"), { recursive: true });
      mkdirSync(join(stageRoot, "assets", "forms", "2025", "states"), { recursive: true });
      copyFileSync(join(repoRoot, "config", "forms-2025.manifest.json"), join(stageRoot, "config", "forms-2025.manifest.json"));
      copyFileSync(join(repoRoot, "scripts", "dev", "forms-2025.sha256"), join(stageRoot, "scripts", "dev", "forms-2025.sha256"));

      const irsKeys = [
        ...Object.keys(manifest.federal.core),
        ...Object.keys(manifest.federal.supporting),
        ...Object.keys(manifest.federal.paymentVoucher),
        ...Object.keys(manifest.federal.amendment),
      ];
      for (const key of irsKeys) {
        writeFileSync(join(stageRoot, "assets", "forms", "2025", `${key}.pdf`), `%PDF-1.7\n% ${key}\n`);
      }
      const stateKeys = [
        ...Object.keys(manifest.stateTemplates.official),
        ...Object.keys(manifest.stateTemplates.creditSchedules),
        ...amendmentStateKeys,
      ];
      for (const key of stateKeys) {
        writeFileSync(join(stageRoot, "assets", "forms", "2025", "states", `${key}.pdf`), `%PDF-1.7\n% ${key}\n`);
      }

      const scriptPath = join(repoRoot, "scripts", "dev", "copy-form-templates.ts");
      execFileSync("bun", [scriptPath, "--year", "2025", "--require", "--root", stageRoot], { stdio: "pipe" });

      for (const key of amendmentStateKeys) {
        expect(existsSync(join(stageRoot, "dist", "forms", "2025", "states", `${key}.pdf`))).toBe(true);
      }
      expect(existsSync(join(stageRoot, "dist", "forms", "forms-2025.sha256"))).toBe(true);
      expect(readFileSync(join(stageRoot, "dist", "forms", "forms-2025.sha256"), "utf8")).toBe(
        readFileSync(join(stageRoot, "scripts", "dev", "forms-2025.sha256"), "utf8"),
      );

      rmSync(join(stageRoot, "scripts", "dev", "forms-2025.sha256"));
      const missingChecksum = spawnSync("bun", [scriptPath, "--year", "2025", "--require", "--root", stageRoot], { encoding: "utf8" });
      expect(missingChecksum.status).toBe(1);
      expect(missingChecksum.stderr).toContain("forms-2025.sha256");
    } finally {
      rmSync(stageRoot, { recursive: true, force: true });
    }
  });
});
