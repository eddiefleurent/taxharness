import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeFormalCacheKey } from "../../scripts/verify/formal-cache.js";
import {
  defaultExportGateChecks,
  EXPORT_RECONCILIATION_TEMPLATE_INPUTS,
  exportGateCacheMap,
  runExportGates,
  selectExportGateChecks,
} from "../../scripts/verify/run-export-gates.js";
import { type FormalCheckSpec, formatReport, parseRunnerArgs } from "../../scripts/verify/run-formal-z3.js";
import { CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS, OFFICIAL_STATE_FORM_TEMPLATE_KEYS } from "../../src/export/acroform-manifest.js";
import { SUPPORTING_FORM_KEYS, supportingTemplateKey } from "../../src/export/federal/supporting-forms.js";

describe("export-gates parallel runner", () => {
  it("builds all five export gate check specs with bun and template cache inputs", () => {
    const formalDir = "formal";
    const specs = defaultExportGateChecks({ formalDir, bunPath: "/usr/local/bin/bun" });

    expect(specs.map((spec) => spec.name)).toEqual([
      "export-reconciliation",
      "export-gate",
      "readiness-matrix",
      "schema-parity-2026",
      "pdf-visual-audit",
    ]);
    expect(specs.every((spec) => spec.command === "/usr/local/bin/bun")).toBe(true);
    expect(specs.map((spec) => path.basename(spec.args[0]!))).toEqual([
      "check-export-reconciliation.ts",
      "check-export-gate.ts",
      "check-readiness-matrix.ts",
      "check-2026-schema-parity.ts",
      "audit-pdf-visuals.ts",
    ]);

    const visualAudit = specs.find((spec) => spec.name === "pdf-visual-audit");
    expect(visualAudit?.env?.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES).toBe("1");
    expect(visualAudit?.cache?.entrypoints).toEqual(["scripts/verify/audit-pdf-visuals.ts"]);
    for (const input of [
      "assets/forms/2025/*.pdf",
      "assets/forms/2025/states/*.pdf",
      "src/export/acroform-manifest.ts",
      "src/export/**/*.ts",
      "scripts/verify/audit-pdf-visuals*.ts",
    ]) {
      expect(visualAudit?.cache?.extraInputs).toContain(input);
    }

    const reconciliation = specs.find((spec) => spec.name === "export-reconciliation");
    expect(reconciliation?.env?.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES).toBe("1");
    expect(reconciliation?.cache?.entrypoints).toEqual([
      path.join(formalDir, "export", "check-export-reconciliation.ts"),
      path.join(formalDir, "export", "export-reconciliation-worker.ts"),
    ]);
    for (const input of EXPORT_RECONCILIATION_TEMPLATE_INPUTS) {
      expect(reconciliation?.cache?.extraInputs).toContain(input);
    }
    expect(reconciliation?.cache?.extraInputs).toContain("assets/forms/2025/*.pdf");
    expect(reconciliation?.cache?.extraInputs).toContain("assets/forms/2025/states/*.pdf");
    expect(reconciliation?.cache?.extraInputs).toContain("src/export/acroform-manifest.ts");

    const report = formatReport(
      specs.map((spec) => ({ name: spec.name, exitCode: 0, signal: null, durationMs: 500, stdout: "RESULT ok\n", stderr: "" })),
      750,
      "verify-export-gates",
    );
    expect(report).toContain("=== verify-export-gates summary (wall 0.75s) ===");
  });

  it("filters export gate checks by --spec and fails closed on unknown or missing spec names", () => {
    const readiness = selectExportGateChecks(parseRunnerArgs(["--spec", "readiness-matrix"]));
    expect(readiness.map((spec) => spec.name)).toEqual(["readiness-matrix"]);
    expect(readiness[0]?.env?.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES).toBeUndefined();

    const pair = selectExportGateChecks(parseRunnerArgs(["--spec", "export-gate,readiness-matrix"]));
    expect(pair.map((spec) => spec.name)).toEqual(["export-gate", "readiness-matrix"]);

    expect(() => selectExportGateChecks(parseRunnerArgs(["--spec", "does-not-exist"]))).toThrow("unknown export gate spec");
    expect(() => selectExportGateChecks(parseRunnerArgs(["--spec"]))).toThrow("unknown export gate spec");
    const unknown = spawnSync("bun", ["scripts/verify/run-export-gates.ts", "--spec", "does-not-exist"], { encoding: "utf8" });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("unknown export gate spec");
  });

  it("invalidates export-reconciliation cache keys when 2025 PDFs or acroform-manifest change", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-export-gates-cache-"));
    try {
      const formalDir = "formal";
      mkdirSync(path.join(workspace, formalDir, "export"), { recursive: true });
      mkdirSync(path.join(workspace, "assets/forms/2025"), { recursive: true });
      mkdirSync(path.join(workspace, "src/export"), { recursive: true });
      writeFileSync(path.join(workspace, "tsconfig.json"), "{}\n");
      writeFileSync(path.join(workspace, "package.json"), '{"name":"fixture"}\n');
      writeFileSync(path.join(workspace, formalDir, "export", "check-export-reconciliation.ts"), "export const ok = true;\n");
      writeFileSync(path.join(workspace, "src/export/acroform-manifest.ts"), 'export const CORE = ["f1040"];\n');
      writeFileSync(path.join(workspace, "assets/forms/2025/f1040.pdf"), "%PDF-1.7-v1\n");

      const cacheSpec = exportGateCacheMap(formalDir)["export-reconciliation"]!;
      const keyInitial = await computeFormalCacheKey({ name: "export-reconciliation", cwd: workspace, ...cacheSpec });

      writeFileSync(path.join(workspace, "assets/forms/2025/f1040.pdf"), "%PDF-1.7-v2\n");
      const keyPdfChanged = await computeFormalCacheKey({ name: "export-reconciliation", cwd: workspace, ...cacheSpec });
      expect(keyPdfChanged).not.toBe(keyInitial);

      rmSync(path.join(workspace, "assets/forms/2025/f1040.pdf"));
      const keyPdfRemoved = await computeFormalCacheKey({ name: "export-reconciliation", cwd: workspace, ...cacheSpec });
      expect(keyPdfRemoved).not.toBe(keyPdfChanged);
      expect(keyPdfRemoved).not.toBe(keyInitial);

      writeFileSync(path.join(workspace, "src/export/acroform-manifest.ts"), 'export const CORE = ["f1040", "f8949"];\n');
      const keyManifestChanged = await computeFormalCacheKey({ name: "export-reconciliation", cwd: workspace, ...cacheSpec });
      expect(keyManifestChanged).not.toBe(keyPdfRemoved);

      mkdirSync(path.join(workspace, "assets/forms/2025/states"), { recursive: true });
      writeFileSync(path.join(workspace, "assets/forms/2025/states/me_1040me.pdf"), "%PDF-1.7-state-v1\n");
      const keyStateAdded = await computeFormalCacheKey({ name: "export-reconciliation", cwd: workspace, ...cacheSpec });
      expect(keyStateAdded).not.toBe(keyManifestChanged);

      writeFileSync(path.join(workspace, "assets/forms/2025/states/me_1040me.pdf"), "%PDF-1.7-state-v2\n");
      const keyStateChanged = await computeFormalCacheKey({ name: "export-reconciliation", cwd: workspace, ...cacheSpec });
      expect(keyStateChanged).not.toBe(keyStateAdded);

      rmSync(path.join(workspace, "assets/forms/2025/states/me_1040me.pdf"));
      const keyStateRemoved = await computeFormalCacheKey({ name: "export-reconciliation", cwd: workspace, ...cacheSpec });
      expect(keyStateRemoved).not.toBe(keyStateChanged);
      expect(keyStateRemoved).not.toBe(keyStateAdded);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("preserves export-gate cache keys on unrelated formal edits while invalidating on traced imports and worker edits", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-export-gates-scoping-"));
    try {
      const formalDir = "formal";
      for (const dir of ["export", "federal", "mutation", "conservation"]) {
        mkdirSync(path.join(workspace, formalDir, dir), { recursive: true });
      }
      writeFileSync(path.join(workspace, "tsconfig.json"), "{}\n");
      writeFileSync(path.join(workspace, "package.json"), '{"name":"fixture"}\n');
      writeFileSync(path.join(workspace, formalDir, "export", "shared-dep.ts"), "export const v = 1;\n");
      writeFileSync(
        path.join(workspace, formalDir, "export", "check-export-reconciliation.ts"),
        'import { v } from "./shared-dep.js";\nexport const ok = v;\n',
      );
      writeFileSync(path.join(workspace, formalDir, "export", "export-reconciliation-worker.ts"), "export const w = 1;\n");
      writeFileSync(
        path.join(workspace, formalDir, "export", "check-export-gate.ts"),
        'import { v } from "./shared-dep.js";\nexport const gate = v;\n',
      );
      writeFileSync(path.join(workspace, formalDir, "federal", "readiness-dep.ts"), "export const r = 1;\n");
      writeFileSync(
        path.join(workspace, formalDir, "federal", "check-readiness-matrix.ts"),
        'import { r } from "./readiness-dep.js";\nexport const ready = r;\n',
      );
      writeFileSync(path.join(workspace, formalDir, "mutation", "equivalent-mutants.ts"), "export const m = 1;\n");
      writeFileSync(path.join(workspace, formalDir, "conservation", "check-conservation.ts"), "export const c = 1;\n");

      const cacheMap = exportGateCacheMap(formalDir);
      const checks = ["export-reconciliation", "export-gate", "readiness-matrix"] as const;
      for (const name of checks) {
        expect(cacheMap[name]?.extraInputs).not.toContain(path.join(formalDir, "**/*.ts"));
      }

      const initial = Object.fromEntries(
        await Promise.all(
          checks.map(async (name) => [name, await computeFormalCacheKey({ name, cwd: workspace, ...cacheMap[name]! })] as const),
        ),
      );

      writeFileSync(path.join(workspace, formalDir, "mutation", "equivalent-mutants.ts"), "export const m = 2;\n");
      writeFileSync(path.join(workspace, formalDir, "conservation", "check-conservation.ts"), "export const c = 2;\n");
      for (const name of checks) {
        const afterUnrelated = await computeFormalCacheKey({ name, cwd: workspace, ...cacheMap[name]! });
        expect(afterUnrelated).toBe(initial[name]);
      }

      writeFileSync(path.join(workspace, formalDir, "export", "export-reconciliation-worker.ts"), "export const w = 2;\n");
      const reconAfterWorker = await computeFormalCacheKey({
        name: "export-reconciliation",
        cwd: workspace,
        ...cacheMap["export-reconciliation"]!,
      });
      expect(reconAfterWorker).not.toBe(initial["export-reconciliation"]);
      expect(await computeFormalCacheKey({ name: "export-gate", cwd: workspace, ...cacheMap["export-gate"]! })).toBe(
        initial["export-gate"],
      );

      writeFileSync(path.join(workspace, formalDir, "export", "shared-dep.ts"), "export const v = 2;\n");
      expect(
        await computeFormalCacheKey({ name: "export-reconciliation", cwd: workspace, ...cacheMap["export-reconciliation"]! }),
      ).not.toBe(reconAfterWorker);
      expect(await computeFormalCacheKey({ name: "export-gate", cwd: workspace, ...cacheMap["export-gate"]! })).not.toBe(
        initial["export-gate"],
      );
      expect(await computeFormalCacheKey({ name: "readiness-matrix", cwd: workspace, ...cacheMap["readiness-matrix"]! })).toBe(
        initial["readiness-matrix"],
      );

      writeFileSync(path.join(workspace, formalDir, "federal", "readiness-dep.ts"), "export const r = 2;\n");
      expect(await computeFormalCacheKey({ name: "readiness-matrix", cwd: workspace, ...cacheMap["readiness-matrix"]! })).not.toBe(
        initial["readiness-matrix"],
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("invalidates readiness-matrix cache keys when any src/tax or src/mcp file is added or modified", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-readiness-matrix-cache-"));
    try {
      const formalDir = "formal";
      mkdirSync(path.join(workspace, formalDir, "federal"), { recursive: true });
      mkdirSync(path.join(workspace, "src/tax"), { recursive: true });
      mkdirSync(path.join(workspace, "src/mcp"), { recursive: true });
      writeFileSync(path.join(workspace, "tsconfig.json"), "{}\n");
      writeFileSync(path.join(workspace, "package.json"), '{"name":"fixture"}\n');
      writeFileSync(path.join(workspace, formalDir, "federal", "check-readiness-matrix.ts"), "export const ok = true;\n");
      writeFileSync(path.join(workspace, "src/tax/unimported.ts"), "export const a = 1;\n");
      writeFileSync(path.join(workspace, "src/mcp/unimported.ts"), "export const b = 1;\n");

      const cacheSpec = exportGateCacheMap(formalDir)["readiness-matrix"]!;
      expect(cacheSpec.extraInputs).toContain("src/tax/**/*.ts");
      expect(cacheSpec.extraInputs).toContain("src/mcp/**/*.ts");

      const keyInitial = await computeFormalCacheKey({ name: "readiness-matrix", cwd: workspace, ...cacheSpec });

      writeFileSync(path.join(workspace, "src/tax/unimported.ts"), "export const a = 2;\n");
      const keyTaxChanged = await computeFormalCacheKey({ name: "readiness-matrix", cwd: workspace, ...cacheSpec });
      expect(keyTaxChanged).not.toBe(keyInitial);

      writeFileSync(path.join(workspace, "src/mcp/unimported.ts"), "export const b = 2;\n");
      const keyMcpChanged = await computeFormalCacheKey({ name: "readiness-matrix", cwd: workspace, ...cacheSpec });
      expect(keyMcpChanged).not.toBe(keyTaxChanged);
      expect(keyMcpChanged).not.toBe(keyInitial);

      writeFileSync(path.join(workspace, "src/tax/new-unimported.ts"), "export const c = 3;\n");
      const keyTaxAdded = await computeFormalCacheKey({ name: "readiness-matrix", cwd: workspace, ...cacheSpec });
      expect(keyTaxAdded).not.toBe(keyMcpChanged);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("invalidates pdf-visual-audit cache keys when templates, export mappers, or audit scripts change", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-pdf-visual-audit-cache-"));
    try {
      mkdirSync(path.join(workspace, "assets/forms/2025/states"), { recursive: true });
      mkdirSync(path.join(workspace, "src/export/federal"), { recursive: true });
      mkdirSync(path.join(workspace, "scripts/verify"), { recursive: true });
      writeFileSync(path.join(workspace, "tsconfig.json"), "{}\n");
      writeFileSync(path.join(workspace, "package.json"), '{"name":"fixture"}\n');
      writeFileSync(path.join(workspace, "assets/forms/2025/f1040.pdf"), "%PDF-1.7-v1\n");
      writeFileSync(path.join(workspace, "assets/forms/2025/states/ca_540.pdf"), "%PDF-1.7-ca-v1\n");
      writeFileSync(path.join(workspace, "src/export/acroform-manifest.ts"), 'export const CORE = ["f1040"];\n');
      writeFileSync(path.join(workspace, "src/export/federal/mapper.ts"), "export const m = 1;\n");
      writeFileSync(path.join(workspace, "scripts/verify/audit-pdf-visuals.ts"), "export const run = 1;\n");
      writeFileSync(path.join(workspace, "scripts/verify/audit-pdf-visuals-checks.ts"), "export const c = 1;\n");

      const cacheSpec = exportGateCacheMap("formal")["pdf-visual-audit"]!;
      const keyInitial = await computeFormalCacheKey({ name: "pdf-visual-audit", cwd: workspace, ...cacheSpec });

      writeFileSync(path.join(workspace, "assets/forms/2025/f1040.pdf"), "%PDF-1.7-v2\n");
      const keyFedChanged = await computeFormalCacheKey({ name: "pdf-visual-audit", cwd: workspace, ...cacheSpec });
      expect(keyFedChanged).not.toBe(keyInitial);

      writeFileSync(path.join(workspace, "assets/forms/2025/states/ca_540.pdf"), "%PDF-1.7-ca-v2\n");
      const keyStateChanged = await computeFormalCacheKey({ name: "pdf-visual-audit", cwd: workspace, ...cacheSpec });
      expect(keyStateChanged).not.toBe(keyFedChanged);

      writeFileSync(path.join(workspace, "src/export/federal/mapper.ts"), "export const m = 2;\n");
      const keyMapperChanged = await computeFormalCacheKey({ name: "pdf-visual-audit", cwd: workspace, ...cacheSpec });
      expect(keyMapperChanged).not.toBe(keyStateChanged);

      writeFileSync(path.join(workspace, "scripts/verify/audit-pdf-visuals-checks.ts"), "export const c = 2;\n");
      const keyHelperChanged = await computeFormalCacheKey({ name: "pdf-visual-audit", cwd: workspace, ...cacheSpec });
      expect(keyHelperChanged).not.toBe(keyMapperChanged);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("caches passing export gates, skips caching failures, and propagates non-zero exit codes", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-export-gates-run-"));
    const cacheDir = mkdtempSync(path.join(tmpdir(), "taxharness-export-gates-dir-"));
    try {
      mkdirSync(path.join(workspace, "checks"), { recursive: true });
      writeFileSync(path.join(workspace, "checks/a.ts"), "export const a = 1;\n");
      writeFileSync(path.join(workspace, "checks/b.ts"), "export const b = 2;\n");

      let callsA = 0;
      let callsB = 0;
      let failB = true;

      const specs: FormalCheckSpec[] = [
        { name: "gate-a", command: "bun", args: ["checks/a.ts"], cache: { entrypoints: ["checks/a.ts"], extraInputs: [] } },
        { name: "gate-b", command: "bun", args: ["checks/b.ts"], cache: { entrypoints: ["checks/b.ts"], extraInputs: [] } },
      ];

      const runCheck = async (spec: FormalCheckSpec) => {
        if (spec.name === "gate-a") {
          callsA += 1;
          return { name: spec.name, exitCode: 0, signal: null, durationMs: 10, stdout: "ok\n", stderr: "" };
        }
        callsB += 1;
        return {
          name: spec.name,
          exitCode: failB ? 2 : 0,
          signal: null,
          durationMs: 12,
          stdout: "",
          stderr: failB ? "missing template\n" : "",
        };
      };

      const first = await runExportGates(specs, { cwd: workspace, cacheDir, env: {}, runCheck });
      expect(first.exitCode).toBe(2);
      expect(callsA).toBe(1);
      expect(callsB).toBe(1);

      failB = false;
      const second = await runExportGates(specs, { cwd: workspace, cacheDir, env: {}, runCheck });
      expect(second.exitCode).toBe(0);
      expect(callsA).toBe(1);
      expect(callsB).toBe(2);
      expect(second.results[0]?.stdout).toContain("[formal-cache] HIT");
    } finally {
      rmSync(workspace, { recursive: true, force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("fails closed when 2025 IRS PDFs are absent under TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES=1", () => {
    const emptyCwd = mkdtempSync(path.join(tmpdir(), "taxharness-missing-pdfs-"));
    try {
      const checkScript = path.resolve(process.cwd(), "formal/export/check-export-reconciliation.ts");
      const result = spawnSync(
        "bun",
        ["-e", `const mod = await import(${JSON.stringify(checkScript)}); await mod.verifyExportReconciliation();`],
        { cwd: emptyCwd, encoding: "utf8", env: { ...process.env, TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "1" } },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("Official 2025 IRS or state templates are missing");
    } finally {
      rmSync(emptyCwd, { recursive: true, force: true });
    }
  });

  it("throws an error naming the missing state key when requireTemplates is true and one state PDF is missing", () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-missing-one-state-"));
    try {
      const formsDir = path.join(workspace, "assets/forms/2025");
      const statesDir = path.join(formsDir, "states");
      mkdirSync(statesDir, { recursive: true });
      const federalFiles = [
        "f1040.pdf",
        "f1040sd.pdf",
        "f8949.pdf",
        "f1040sb.pdf",
        "f1040s8.pdf",
        ...SUPPORTING_FORM_KEYS.map((key) => `${supportingTemplateKey(key)}.pdf`),
      ];
      for (const file of federalFiles) {
        writeFileSync(path.join(formsDir, file), "%PDF-1.7\n");
      }
      for (const key of OFFICIAL_STATE_FORM_TEMPLATE_KEYS) {
        if (key === "me_1040me") continue;
        writeFileSync(path.join(statesDir, `${key}.pdf`), "%PDF-1.7\n");
      }
      for (const key of CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS) {
        writeFileSync(path.join(statesDir, `${key}.pdf`), "%PDF-1.7\n");
      }
      const checkScript = path.resolve(process.cwd(), "formal/export/check-export-reconciliation.ts");
      const result = spawnSync(
        "bun",
        [
          "-e",
          `const mod = await import(${JSON.stringify(checkScript)}); await mod.verifyExportReconciliation({ requireTemplates: true });`,
        ],
        { cwd: workspace, encoding: "utf8" },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain("me_1040me");
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  it("runs all present state vectors and reports the missing state key when requireTemplates is false with 78 of 79 state PDFs", () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-non-strict-78-states-"));
    try {
      const formsDir = path.join(workspace, "assets/forms/2025");
      const statesDir = path.join(formsDir, "states");
      mkdirSync(statesDir, { recursive: true });
      const federalFiles = [
        "f1040.pdf",
        "f1040sd.pdf",
        "f8949.pdf",
        "f1040sb.pdf",
        "f1040s8.pdf",
        ...SUPPORTING_FORM_KEYS.map((key) => `${supportingTemplateKey(key)}.pdf`),
      ];
      for (const file of federalFiles) {
        writeFileSync(path.join(formsDir, file), "%PDF-1.7\n");
      }
      for (const key of OFFICIAL_STATE_FORM_TEMPLATE_KEYS) {
        if (key === "me_1040me") continue;
        writeFileSync(path.join(statesDir, `${key}.pdf`), "%PDF-1.7\n");
      }
      for (const key of CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS) {
        writeFileSync(path.join(statesDir, `${key}.pdf`), "%PDF-1.7\n");
      }
      const checkScript = path.resolve(process.cwd(), "formal/export/check-export-reconciliation.ts");
      const script = [
        `const mod = await import(${JSON.stringify(checkScript)});`,
        "const report = await mod.verifyExportReconciliation({",
        "  requireTemplates: false,",
        "  runTasks: async (tasks) => tasks.map((task) => ({",
        '    pdfFields: task.kind === "pdf" ? 1 : 0,',
        '    scheduleChecks: task.kind === "schedule" ? 1 : 0,',
        "    transferChecks: 0,",
        '    statePdfFields: task.kind === "state" ? 1 : 0,',
        "  })),",
        "});",
        "console.log(JSON.stringify(report));",
      ].join("\n");
      const result = spawnSync("bun", ["-e", script], { cwd: workspace, encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      const parsed: unknown = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}");
      expect(parsed).toMatchObject({ templatesFound: true, stateTemplatesFound: false, missingStateTemplates: ["me_1040me"] });
      if (typeof parsed !== "object" || parsed === null) throw new Error("expected report object");
      const vectors = Reflect.get(parsed, "statePdfVectors");
      const fields = Reflect.get(parsed, "statePdfFields");
      expect(typeof vectors).toBe("number");
      expect(vectors).toBeGreaterThanOrEqual(90);
      expect(fields).toBe(vectors);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 30_000);

  const realFormsDir = path.resolve(process.cwd(), "assets/forms/2025");
  const realStatesDir = path.join(realFormsDir, "states");
  const hasRealForms =
    existsSync(path.join(realFormsDir, "f1040.pdf")) &&
    OFFICIAL_STATE_FORM_TEMPLATE_KEYS.filter((key) => key !== "me_1040me").every((key) =>
      existsSync(path.join(realStatesDir, `${key}.pdf`)),
    ) &&
    CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS.every((key) => existsSync(path.join(realStatesDir, `${key}.pdf`)));

  it.skipIf(!hasRealForms && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
    "loads present state PDFs without failing when one state PDF is absent on disk",
    () => {
      const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-real-60-states-"));
      try {
        const formsDir = path.join(workspace, "assets/forms/2025");
        const statesDir = path.join(formsDir, "states");
        mkdirSync(statesDir, { recursive: true });
        for (const entry of readdirSync(realFormsDir)) {
          if (!entry.endsWith(".pdf")) continue;
          symlinkSync(path.join(realFormsDir, entry), path.join(formsDir, entry));
        }
        for (const key of OFFICIAL_STATE_FORM_TEMPLATE_KEYS) {
          if (key === "me_1040me") continue;
          symlinkSync(path.join(realStatesDir, `${key}.pdf`), path.join(statesDir, `${key}.pdf`));
        }
        for (const key of CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS) {
          symlinkSync(path.join(realStatesDir, `${key}.pdf`), path.join(statesDir, `${key}.pdf`));
        }
        const checkScript = path.resolve(process.cwd(), "formal/export/check-export-reconciliation.ts");
        const result = spawnSync(
          "bun",
          [
            "-e",
            `const mod = await import(${JSON.stringify(checkScript)}); const res = await mod.runReconciliationTask({ kind: "state", index: 0 }); console.log(JSON.stringify(res));`,
          ],
          { cwd: workspace, encoding: "utf8" },
        );
        expect(result.status, result.stderr).toBe(0);
        const parsed: unknown = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}");
        expect(parsed).toMatchObject({ pdfFields: 0, scheduleChecks: 0, transferChecks: 0 });
        expect(typeof parsed === "object" && parsed !== null && "statePdfFields" in parsed && Number(parsed.statePdfFields) > 0).toBe(true);
      } finally {
        rmSync(workspace, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it.skipIf(!hasRealForms && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
    "lists exact missing template keys in stderr from audit-pdf-visuals.ts when a pinned template is missing",
    () => {
      const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-audit-missing-state-"));
      try {
        const formsDir = path.join(workspace, "assets/forms/2025");
        mkdirSync(formsDir, { recursive: true });
        symlinkSync(path.resolve(process.cwd(), "src"), path.join(workspace, "src"));
        symlinkSync(path.join(realFormsDir, "f1040.pdf"), path.join(formsDir, "f1040.pdf"));
        const auditScript = path.resolve(process.cwd(), "scripts/verify/audit-pdf-visuals.ts");
        const result = spawnSync("bun", [auditScript, workspace], { cwd: process.cwd(), encoding: "utf8" });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain("me_1040me");
      } finally {
        rmSync(workspace, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
