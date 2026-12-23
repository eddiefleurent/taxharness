import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type ExportMode, ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { UploadPanel } from "../../src/ui/upload/UploadPanel.js";
import { runProperty } from "../helpers/property-harness.js";

describe("Privacy consent disclosures and export freedom properties", () => {
  it("Property LG-1: UploadPanel defers consent until cloud files are queued and gates Process on affirmative consent", () => {
    runProperty<{ fileCount: number; loading: boolean; privacyConsent: boolean; compact: boolean }>({
      name: "upload privacy consent gate",
      runs: 40,
      baseSeed: 0x1a00_0001,
      generate: (rng) => ({ fileCount: rng.int(0, 4), loading: rng.bool(0.3), privacyConsent: rng.bool(0.5), compact: rng.bool(0.5) }),
      check: ({ fileCount, loading, privacyConsent, compact }) => {
        const files = Array.from({ length: fileCount }, (_, idx) => new File(["x"], `doc-${idx}.pdf`, { type: "application/pdf" }));
        const markup = renderToStaticMarkup(
          createElement(UploadPanel, {
            files,
            loading,
            names: { primary: "", spouse: "" },
            focusUpload: false,
            compact,
            privacyConsent,
            onPrivacyConsentChange: () => undefined,
            onNamesChange: () => undefined,
            onAddFiles: () => undefined,
            onRemoveFile: () => undefined,
            onProcess: () => undefined,
          }),
        );

        if (fileCount === 0) {
          expect(markup).toContain('data-testid="upload-privacy-reassurance"');
          expect(markup).not.toContain('data-testid="upload-privacy-notice"');
          expect(markup).not.toContain('data-testid="upload-privacy-consent"');
          expect(markup).not.toContain('data-testid="upload-footer-actions"');
          expect(markup).toContain("Structured files are processed locally.");
          expect(markup).not.toContain("Process 0");
          expect(markup).not.toContain("Confirm the privacy notice above to process your files.");
          return;
        }

        expect(markup).toContain('data-testid="upload-privacy-notice"');
        expect(markup).toContain('data-testid="upload-privacy-details"');
        expect(markup).toContain("Technical &amp; retention details");
        expect(markup).toContain("OpenRouter");
        expect(markup).toContain("OPENROUTER_API_KEY");
        expect(markup).toContain('data-testid="upload-privacy-consent"');

        const consentIdx = markup.indexOf('data-testid="upload-privacy-consent"');
        const footerIdx = markup.indexOf('data-testid="upload-footer-actions"');
        expect(footerIdx).toBeGreaterThan(consentIdx);

        const shouldDisable = loading || !privacyConsent;
        const processMatch = markup.match(/<button[^>]*class="btn btn-primary"[^>]*>/);
        expect(processMatch).not.toBeNull();
        expect(processMatch?.[0]?.includes("disabled")).toBe(shouldDisable);
        if (!loading) {
          expect(markup).toContain(`Process ${fileCount} ${fileCount === 1 ? "file" : "files"}`);
        }

        if (!privacyConsent) {
          expect(markup).toContain("Confirm the privacy notice above to process your files.");
        } else {
          expect(markup).not.toContain("Confirm the privacy notice above to process your files.");
        }
      },
    });
  });

  it("Property LG-2: ReturnBar never prices or locks the filled IRS PDF export in any export mode", () => {
    const modes: ExportMode[] = ["ready", "summary", "unsupported"];
    for (const exportMode of modes) {
      for (const taxYear of [2024, 2025] as const) {
        const markup = renderToStaticMarkup(
          createElement(ReturnBar, {
            taxYear,
            filingStatus: "mfj",
            state: "NC",
            roundingMode: "cents",
            loading: false,
            hasReturn: true,
            exportMode,
            busy: null,
            onOptionsChange: () => undefined,
            onExport: () => undefined,
            onExport8949: () => undefined,
          }),
        );
        expect(markup).not.toMatch(/\$\d/);
        expect(markup).not.toMatch(/unlock/i);
      }
    }
  });
});
