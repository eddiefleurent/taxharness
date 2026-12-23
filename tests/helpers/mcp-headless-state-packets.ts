import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { NC_D400_FIELDS } from "../../src/export/states/nc-field-maps.js";
import type { HeadlessClient } from "./mcp-headless-client.js";

export async function statePackets(client: HeadlessClient, dir: string) {
  for (const code of ["NC", "WV"]) {
    const workspace = `packet-${code}`;
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: code,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "state-wages",
          owner: "primary",
          employer: "Synthetic employer",
          state: code,
          box1WagesCents: 8_675_300,
          box2FedWithheldCents: 1_500_000,
          box16StateWagesCents: 8_675_300,
          box17StateWithheldCents: 300_000,
        },
      ],
    };
    await client.call("taxharness_workspace_open", { workspace, input });
    const outputDir = join(dir, workspace);
    const packet = await client.call("taxharness_filing_packet", { workspace, outputDir });
    const official = code === "NC";
    const states = z.array(z.object({ code: z.string(), tier: z.string(), isOfficialForm: z.boolean() })).parse(packet.stateExports);
    assert.deepEqual(states, [{ code, tier: official ? "official" : "worksheet", isOfficialForm: official }]);
    const suffix = official ? "packet.pdf" : "worksheet-DO-NOT-MAIL.pdf";
    const path = join(outputDir, `02-state-${code}-${suffix}`);
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    const pdf = await PDFDocument.load(await readFile(path));
    assert.ok(pdf.getPageCount() >= 1);
    if (official) {
      const form = pdf.getForm();
      assert.equal(form.getTextField(`nc_d400.${NC_D400_FIELDS.federalAgi}`).getText()?.replace(/,/g, ""), "86753");
      assert.equal(form.getTextField(`nc_d400.${NC_D400_FIELDS.withholding}`).getText()?.replace(/,/g, ""), "3000");
    } else {
      assert.match(z.string().parse(packet.worksheetNotice), /NOT mail-ready/);
    }
  }
}
