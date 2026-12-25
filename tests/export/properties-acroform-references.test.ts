import { expect, it, vi } from "vitest";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";

it.each(["99 0 R", "<< /Kids 99 0 R >>", "<< /Kids [99 0 R] >>"])(
  "rejects an unresolved field subtree before loading pdf.js for %s",
  async (field) => {
    const bytes = appendMinimalXref(
      [
        [
          "%PDF-1.4",
          "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
          "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
          "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
          `4 0 obj << /Fields [${field}] >> endobj`,
          "",
        ].join("\n"),
      ],
      "/Root 1 0 R",
    );
    const loadPdfJs = vi.fn();
    expect(await acroformToFiledPacket(bytes, { loadPdfJs })).toEqual({ ok: false, error: "invalid_or_encrypted_pdf" });
    expect(loadPdfJs).not.toHaveBeenCalled();
  },
);
