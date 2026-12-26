import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect } from "vitest";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const folders: string[] = [];
const primary = {
  firstName: "Tess",
  lastName: "Example",
  ssn: "900-11-2222",
  streetAddress: "100 Sample Rd",
  city: "Raleigh",
  state: "NC",
  zip: "27601",
};
const joint = { ...primary, spouseFirstName: "Pat", spouseLastName: "Test", spouseSsn: "900-33-4444" };
const base = {
  taxYear: 2025,
  filingStatus: "mfj",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
};

afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function packet(input: Record<string, unknown>, filer: typeof primary) {
  const dir = await mkdtemp(join(tmpdir(), "mcp-headless-identity-"));
  folders.push(dir);
  const response = await dispatchLocalFilingPacket({ input, filer, outputDir: dir });
  return { response, dir };
}

async function readPacket(input: Record<string, unknown>, filer: typeof primary) {
  const { response, dir } = await packet(input, filer);
  expect(response.isError, response.content[0]?.text).not.toBe(true);
  return (await PDFDocument.load(await readFile(join(dir, "01-federal-1040-packet.pdf")))).getForm();
}

describe("headless federal packet identity", () => {
  test("prints only the survivor on QSS, retains the distinct status, and does not silently ignore conflicting identities", async () => {
    const input = {
      ...base,
      qualifyingSurvivingSpouse: true,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    };
    const form = await readPacket(input, primary);
    const field = (key: string) => `f1040.topmostSubform[0].Page1[0].${key}`;
    expect(form.getCheckBox(field("c1_8[1]")).isChecked()).toBe(true);
    expect(form.getTextField(field("f1_14[0]")).getText()).toBe(primary.firstName);
    expect(form.getTextField(field("f1_19[0]")).getText() ?? "").toBe("");
    expect((await packet(input, joint)).response.isError).toBe(true);
    expect((await packet(base, primary)).response.isError).toBe(true);
  });

  test.each(["primary", "spouse", "both"])(
    "preserves the identity of each attached individual schedule for %s activity",
    async (activity) => {
      const p = activity !== "spouse";
      const s = activity !== "primary";
      const ira = { nondeductibleBasisCents: 100_000, yearEndTraditionalIraValueCents: 100_000 };
      const form = await readPacket(
        {
          ...base,
          hsa: {
            coverage: "self",
            eligibleMonths: 12,
            spouseCoverage: "self",
            spouseEligibleMonths: 12,
            priorYearExcessHsaCents: p ? 150_000 : 0,
            spousePriorYearExcessHsaCents: s ? 150_000 : 0,
            yearEndAccountValueCents: p ? 150_000 : 0,
            spouseYearEndAccountValueCents: s ? 150_000 : 0,
          },
          ...(p ? { form8606: ira } : {}),
          ...(s ? { spouseForm8606: ira } : {}),
        },
        joint,
      );
      for (const key of ["f5329", "f8606", "f8889"]) {
        for (const owner of ["primary", "spouse"]) {
          if (owner === "primary" ? !p : !s) continue;
          const suffix = owner === "spouse" && (p || key === "f8606") ? "_spouse" : "";
          const field = (n: string) => `${key}${suffix}.topmostSubform[0].Page1[0].f1_${key === "f8606" ? "0" : ""}${n}[0]`;
          const name = owner === "primary" ? "Tess Example" : "Pat Test";
          expect(form.getTextField(field("1")).getText()).toBe(key === "f8889" ? "Tess Example & Pat Test" : name);
          expect(form.getTextField(field("2")).getText()?.replace(/\D/g, "")).toBe(owner === "primary" ? "900112222" : "900334444");
        }
      }
    },
  );
});
