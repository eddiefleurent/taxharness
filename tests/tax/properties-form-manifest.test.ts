import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checksumsPathForYear, listManifestYears, loadFormManifest, parseSha256File } from "../../scripts/dev/form-manifest.js";
import {
  AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
  AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  acroFormTemplatesForYear,
  CORE_IRS_FORM_KEYS,
  CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
  hasFormTemplateForYear,
  OFFICIAL_IRS_FORM_TEMPLATE_KEYS,
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
  RESIDENCY_PACKET_SOURCE_KEYS,
  STATE_FULL_YEAR_PACKET_KEYS,
  SUPPORTING_IRS_FORM_TEMPLATE_KEYS,
} from "../../src/export/acroform-manifest.js";
import { SUPPORTED_ACROFORM_YEARS } from "../../src/export/acroform-years.js";
import { RESIDENCY_SOURCE_KEYS, STATE_FULL_YEAR_KEYS } from "../../src/export/states/acroform-packet-lazy-sources.js";
import { RESIDENCY_FORM_SOURCES } from "../../src/export/states/acroform-packet-residency-sources.js";
import { STATE_FORM_SOURCES } from "../../src/export/states/acroform-packet-state-sources.js";
import { STATE_ACROFORM_REGISTRY, STATE_CREDIT_SCHEDULE_REGISTRY } from "../../src/export/states/state-acroform-registry.js";
import { PRIORITY_OFFICIAL_STATE_PDF_CODES, statePdfFormLabel } from "../../src/tax/states/pdf-tier.js";

describe("single declarative PDF form manifest invariants", () => {
  const manifest = loadFormManifest(2025);

  it("fails the fetch before downloading when the manifest is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "missing-form-manifest-"));
    try {
      for (const file of [
        "scripts/dev/fetch-forms.sh",
        "scripts/dev/fetch-state-urls.sh",
        "scripts/dev/fetch-browser-download.sh",
        "scripts/dev/form-manifest.ts",
        "src/export/acroform-years.ts",
        "src/shared/acroform-years.ts",
      ]) {
        cpSync(file, join(dir, file));
      }
      const result = spawnSync("bash", ["scripts/dev/fetch-forms.sh"], { cwd: dir, encoding: "utf8" });
      expect(result.stderr).toContain("forms-2025.manifest.json");
      expect(result.status).toBeGreaterThan(0);
      expect(result.stdout).not.toContain("Downloading");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps acroform-manifest.ts exports in exact order and bijection with forms-2025.manifest.json", () => {
    expect([...CORE_IRS_FORM_KEYS]).toEqual(Object.keys(manifest.federal.core));
    expect([...SUPPORTING_IRS_FORM_TEMPLATE_KEYS]).toEqual(Object.keys(manifest.federal.supporting));
    expect([...PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS]).toEqual(Object.keys(manifest.federal.paymentVoucher));
    expect([...AMENDMENT_IRS_FORM_TEMPLATE_KEYS]).toEqual(Object.keys(manifest.federal.amendment));
    expect([...OFFICIAL_IRS_FORM_TEMPLATE_KEYS]).toEqual([
      ...Object.keys(manifest.federal.core),
      ...Object.keys(manifest.federal.supporting),
    ]);
    expect([...OFFICIAL_STATE_FORM_TEMPLATE_KEYS]).toEqual(Object.keys(manifest.stateTemplates.official));
    expect([...CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS]).toEqual(Object.keys(manifest.stateTemplates.creditSchedules));
    expect([...AMENDMENT_STATE_FORM_TEMPLATE_KEYS]).toEqual(Object.keys(manifest.stateTemplates.amendment));

    const allDeclaredKeys = [
      ...CORE_IRS_FORM_KEYS,
      ...SUPPORTING_IRS_FORM_TEMPLATE_KEYS,
      ...PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
      ...AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
      ...OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
      ...CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
      ...AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
    ];
    expect(new Set(allDeclaredKeys).size).toBe(allDeclaredKeys.length);
    expect(Object.keys(manifest.downloads).sort()).toEqual([...allDeclaredKeys].sort());
  });

  it("ensures every download entry has valid sha256, file path, and fetchMode or https URL", () => {
    const files = new Set<string>();
    for (const [key, entry] of Object.entries(manifest.downloads)) {
      expect(entry.sha256, `${key} sha256`).toMatch(/^[0-9a-f]{64}$/);
      expect(files.has(entry.file), `duplicate file ${entry.file}`).toBe(false);
      files.add(entry.file);

      const isState = entry.category === "state_official" || entry.category === "state_amendment";
      if (isState) {
        expect(entry.file).toBe(`states/${key}.pdf`);
        expect(entry.jurisdiction).toMatch(/^[A-Z]{2}$/);
        expect(entry.url ?? "", `${key} url`).toMatch(/^https:\/\//);
        expect(entry.fetchMode).toBeUndefined();
      } else {
        expect(entry.file).toBe(`${key}.pdf`);
        expect(entry.jurisdiction).toBe("US");
        expect(entry.fetchMode === "tax_year" || entry.fetchMode === "next_year" || entry.fetchMode === "continuous").toBe(true);
        expect(entry.url).toBeUndefined();
      }
    }
  });

  it("aligns pdf-tier.ts, STATE_ACROFORM_REGISTRY, and official state templates with zero orphans", () => {
    expect([...PRIORITY_OFFICIAL_STATE_PDF_CODES]).toEqual(Object.keys(manifest.states));
    expect(Object.keys(STATE_ACROFORM_REGISTRY).sort()).toEqual([...PRIORITY_OFFICIAL_STATE_PDF_CODES].sort());

    const referencedOfficialKeys = new Set<string>();
    for (const code of PRIORITY_OFFICIAL_STATE_PDF_CODES) {
      const fullLabel = statePdfFormLabel(code, "full_year");
      const pyLabel = statePdfFormLabel(code, "part_year");
      const nrLabel = statePdfFormLabel(code, "nonresident");
      expect(typeof fullLabel === "string" && fullLabel.length > 0, `${code} full_year label`).toBe(true);
      expect(typeof pyLabel === "string" && pyLabel.length > 0, `${code} part_year label`).toBe(true);
      expect(typeof nrLabel === "string" && nrLabel.length > 0, `${code} nonresident label`).toBe(true);

      const resolver = STATE_ACROFORM_REGISTRY[code];
      const residencies = [
        undefined,
        { state: code, residency: "full_year" as const },
        { state: code, residency: "part_year" as const },
        { state: code, residency: "nonresident" as const },
      ];
      for (const residency of residencies) {
        const specs = resolver(residency);
        expect(specs.length, `${code} ${residency?.residency ?? "default"} specs`).toBeGreaterThan(0);
        for (const spec of specs) {
          referencedOfficialKeys.add(spec.key);
          expect(manifest.stateTemplates.official[spec.key], `${spec.key} jurisdiction`).toBe(code);
          const dl = manifest.downloads[spec.key];
          expect(dl?.jurisdiction).toBe(code);
          expect(dl?.url ?? "").toMatch(/^https:\/\//);
          expect(dl?.sha256 ?? "").toMatch(/^[0-9a-f]{64}$/);
        }
      }
    }

    expect([...referencedOfficialKeys].sort()).toEqual([...OFFICIAL_STATE_FORM_TEMPLATE_KEYS].sort());

    const referencedCreditKeys = new Set<string>();
    for (const [code, resolver] of Object.entries(STATE_CREDIT_SCHEDULE_REGISTRY)) {
      if (!resolver) continue;
      for (const spec of resolver(undefined)) {
        referencedCreditKeys.add(spec.key);
        expect(manifest.stateTemplates.creditSchedules[spec.key], `${spec.key} jurisdiction`).toBe(code);
        const dl = manifest.downloads[spec.key];
        expect(dl?.jurisdiction).toBe(code);
        expect(dl?.url ?? "").toMatch(/^https:\/\//);
        expect(dl?.sha256 ?? "").toMatch(/^[0-9a-f]{64}$/);
      }
    }
    expect([...referencedCreditKeys].sort()).toEqual([...CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS].sort());
  });

  it("keeps manifest packetSources keys in exact parity with lazy source sets and form source arrays", () => {
    const officialSet = new Set<string>(OFFICIAL_STATE_FORM_TEMPLATE_KEYS);
    const actualFullYear = new Set(STATE_FORM_SOURCES.map((source) => source.key));
    const actualResidency = new Set(RESIDENCY_FORM_SOURCES.map((source) => source.key));

    expect(new Set(STATE_FULL_YEAR_PACKET_KEYS).size).toBe(STATE_FULL_YEAR_PACKET_KEYS.length);
    expect(new Set(RESIDENCY_PACKET_SOURCE_KEYS).size).toBe(RESIDENCY_PACKET_SOURCE_KEYS.length);
    expect([...STATE_FULL_YEAR_KEYS].sort()).toEqual([...actualFullYear].sort());
    expect([...RESIDENCY_SOURCE_KEYS].sort()).toEqual([...actualResidency].sort());
    for (const key of [...STATE_FULL_YEAR_PACKET_KEYS, ...RESIDENCY_PACKET_SOURCE_KEYS]) {
      expect(officialSet.has(key), `${key} in official templates`).toBe(true);
    }
  });

  it("keeps scripts/dev/forms-2025.sha256 in exact 1-to-1 parity with forms-2025.manifest.json", () => {
    const shaMap = parseSha256File(readFileSync(checksumsPathForYear(2025), "utf8"));
    const expected = new Map(Object.values(manifest.downloads).map((entry) => [entry.file, entry.sha256]));
    expect(shaMap.size).toBe(expected.size);
    for (const [file, sha] of expected) {
      expect(shaMap.get(file), file).toBe(sha);
    }
  });

  it("validates forms-2026.manifest.json integrity, federal and state PDFs, and sha256 parity while keeping 2026 switch off", () => {
    expect([...SUPPORTED_ACROFORM_YEARS]).toEqual([2025]);
    expect(listManifestYears()).toEqual([2025, 2026]);

    const manifest2026 = loadFormManifest(2026);
    expect(manifest2026.taxYear).toBe(2026);
    const core2026 = Object.keys(manifest2026.federal.core);
    const supporting2026 = Object.keys(manifest2026.federal.supporting);
    const voucher2026 = Object.keys(manifest2026.federal.paymentVoucher);
    const amendment2026 = Object.keys(manifest2026.federal.amendment);
    const stateOfficial2026 = Object.keys(manifest2026.stateTemplates.official);
    const stateCredit2026 = Object.keys(manifest2026.stateTemplates.creditSchedules);
    const stateAmendment2026 = Object.keys(manifest2026.stateTemplates.amendment);
    const all2026FederalKeys = [...core2026, ...supporting2026, ...voucher2026, ...amendment2026];
    const all2026StateKeys = [...stateOfficial2026, ...stateCredit2026, ...stateAmendment2026];
    const all2026Keys = [...all2026FederalKeys, ...all2026StateKeys];

    expect(all2026FederalKeys).toHaveLength(54);
    expect(stateOfficial2026).toEqual([
      "nj_1040",
      "nj_1040nr",
      "va_760",
      "va_760py",
      "va_763",
      "az_140",
      "wi_form1",
      "mn_m1",
      "ks_k40",
      "az_140py",
      "az_140nr",
      "wi_form1npr",
      "mn_m1nr",
      "in_it40",
      "in_it40pnr",
      "ks_s_partb",
      "md_502",
      "md_505",
      "mt_form2",
      "ar_ar1000f",
      "ar_ar1000nr",
      "ga_500",
      "de_pit_res",
      "de_200_02",
      "oh_it1040",
      "oh_itnrc",
      "ok_511",
      "ok_511nr",
      "hi_n15",
      "or_40",
      "or_40p",
      "or_40n",
      "mo_1040",
      "mo_nri",
      "mi_1040",
      "mi_schnr",
      "ia_1040",
      "ia_126",
      "ne_1040n",
      "ne_1040n_sch3",
    ]);
    expect(stateCredit2026).toEqual(["ca_540_s", "ny_it112r"]);
    expect(stateAmendment2026).toEqual(["az_140x", "wi_schedule_ar", "ga_500x", "ia_102", "md_502x", "ca_schx"]);
    expect(voucher2026).toContain("f4868");
    expect(Object.keys(manifest2026.states)).toEqual([
      "NJ",
      "VA",
      "AZ",
      "WI",
      "MN",
      "KS",
      "IN",
      "MD",
      "MT",
      "AR",
      "GA",
      "DE",
      "OH",
      "OK",
      "HI",
      "OR",
      "MO",
      "MI",
      "IA",
      "NE",
    ]);
    expect(new Set(all2026Keys).size).toBe(all2026Keys.length);
    expect(Object.keys(manifest2026.downloads).sort()).toEqual([...all2026Keys].sort());

    const omittedStill2025 = ["f8949", "f1040sa", "f2210", "f4562", "f4797", "f8615", "f8995", "f8995a", "f8997"];
    for (const key of omittedStill2025) {
      expect(Object.hasOwn(manifest2026.downloads, key), `${key} must be omitted until 2026 final publishes`).toBe(false);
      expect(hasFormTemplateForYear(2026, key)).toBe(false);
    }

    const year2026Templates = acroFormTemplatesForYear(2026);
    expect(year2026Templates?.core).toEqual(core2026);
    expect(year2026Templates?.supporting).toEqual(supporting2026);
    expect(year2026Templates?.paymentVoucher).toEqual(voucher2026);
    expect(year2026Templates?.amendment).toEqual(amendment2026);
    expect(year2026Templates?.stateOfficial).toEqual(stateOfficial2026);
    expect(year2026Templates?.stateCreditSchedules).toEqual(stateCredit2026);
    expect(year2026Templates?.stateAmendment).toEqual(stateAmendment2026);
    expect(hasFormTemplateForYear(2026, "f1040")).toBe(true);
    expect(hasFormTemplateForYear(2026, "f1040x")).toBe(true);
    expect(hasFormTemplateForYear(2026, "f1040es")).toBe(true);
    for (const stateKey of stateOfficial2026) {
      expect(hasFormTemplateForYear(2026, stateKey)).toBe(true);
    }

    for (const [key, entry] of Object.entries(manifest2026.downloads)) {
      const isUnpinnedNextYear = entry.fetchMode === "next_year" && entry.sha256 === "";
      if (!isUnpinnedNextYear) {
        expect(entry.sha256, `2026 ${key} sha256`).toMatch(/^[0-9a-f]{64}$/);
      }
      const isState = entry.category === "state_official" || entry.category === "state_amendment";
      if (isState) {
        expect(entry.file).toBe(`states/${key}.pdf`);
        expect(entry.jurisdiction).toMatch(/^[A-Z]{2}$/);
        expect(entry.url ?? "", `2026 ${key} url`).toMatch(/^https:\/\//);
        expect(entry.fetchMode).toBeUndefined();
      } else {
        expect(entry.file).toBe(`${key}.pdf`);
        expect(entry.jurisdiction).toBe("US");
        expect(entry.fetchMode === "tax_year" || entry.fetchMode === "next_year" || entry.fetchMode === "continuous").toBe(true);
        expect(entry.url).toBeUndefined();
      }
    }

    const shaMap2026 = parseSha256File(readFileSync(checksumsPathForYear(2026), "utf8"));
    const expected2026 = new Map(
      Object.values(manifest2026.downloads)
        .filter((entry) => entry.sha256.length > 0)
        .map((entry) => [entry.file, entry.sha256]),
    );
    expect(shaMap2026.size).toBe(expected2026.size);
    for (const [file, sha] of expected2026) {
      expect(shaMap2026.get(file), `2026 ${file}`).toBe(sha);
    }
  });

  it("leaks zero 2025 or 2026 manifest download URLs or SHA-256 hashes into dist/assets", () => {
    const assetsDir = join(process.cwd(), "dist", "assets");
    if (!existsSync(assetsDir)) return;
    const bundleText = readdirSync(assetsDir)
      .filter((name) => name.endsWith(".js") || name.endsWith(".mjs"))
      .map((name) => readFileSync(join(assetsDir, name), "utf8"))
      .join("\n");
    for (const year of listManifestYears()) {
      const yearManifest = loadFormManifest(year);
      for (const [key, entry] of Object.entries(yearManifest.downloads)) {
        if (entry.sha256.length > 0) {
          expect(bundleText.includes(entry.sha256), `${year} ${key} sha256 leaked into dist/assets`).toBe(false);
        }
        if (entry.url) {
          expect(bundleText.includes(entry.url), `${year} ${key} url leaked into dist/assets`).toBe(false);
        }
      }
    }
  });
});
