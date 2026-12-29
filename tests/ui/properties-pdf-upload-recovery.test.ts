import { PDFDocument } from "pdf-lib";
import { expect, it } from "vitest";
import { requestIngest } from "../../src/ui/upload/ingest-request.js";
import { applyIngestFailure } from "../../src/ui/upload/upload-recovery.js";
import { makeZip } from "../helpers/import-fixtures.js";
import { encryptR5Fixture } from "../helpers/pdf-unlock-fixtures.js";

it.each([
  [false, false],
  [true, false],
  [true, true],
] as const)("keeps valid PDFs ready (triage %s, archive %s)", async (triageImages, archive) => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const valid = new File([new Uint8Array(await pdf.save())], "valid.pdf");
  const bytes = Buffer.from(await encryptR5Fixture("synthetic"));
  const unsupported = Buffer.from(bytes.toString("latin1").replace("/AESV3", "/Bogus"), "latin1");
  const rejected = new File([unsupported], "unsupported-encrypted.pdf");
  const failed = archive
    ? new File(
        [
          makeZip([
            { name: "first.pdf", content: new Uint8Array(await valid.arrayBuffer()) },
            { name: rejected.name, content: unsupported },
          ]),
        ],
        "documents.zip",
      )
    : rejected;
  const files = [valid, failed];
  const form = new FormData();
  for (const file of files) form.append("files", file);
  const error = await requestIngest(form, () => undefined, undefined, { triageImages }).catch((reason: unknown) => reason);
  expect(error).toMatchObject({ code: "encrypted_pdf", filename: rejected.name, documentIndex: 1 });
  const statuses = applyIngestFailure(new Map(), files, error);
  expect(statuses.get(valid)).toEqual({ kind: "ready" });
  expect(statuses.get(failed)).toMatchObject({ kind: "failed", code: "encrypted_pdf" });
});
