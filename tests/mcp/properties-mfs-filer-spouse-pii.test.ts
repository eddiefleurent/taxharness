import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect } from "vitest";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const REMINDER = "Spouse name and SSN (required on MFS Form 1040)";

const primary = {
  firstName: "Tess",
  lastName: "Example",
  ssn: "900-11-2222",
  streetAddress: "100 Sample Rd",
  city: "Boston",
  state: "MA",
  zip: "02108",
};

const letters = fc
  .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz"), { minLength: 1, maxLength: 10 })
  .map((chars) => `Q${chars.join("")}`);

const spouse = fc.record({
  spouseFirstName: letters,
  spouseLastName: letters,
  spouseSsn: fc.integer({ min: 0, max: 999_999 }).map((n) => `900${String(n).padStart(6, "0")}`),
});

const returnInput = (filingStatus: string, state: string, wages: number) => ({
  taxYear: 2025,
  filingStatus,
  state,
  roundingMode: "wholeDollar",
  ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wages, box2FedWithheldCents: Math.floor(wages / 5) }],
});

async function withPacket<T>(
  input: Record<string, unknown>,
  filer: Record<string, unknown>,
  check: (result: { isError: boolean; text: string; dir: string }) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "mfs-spouse-pii-"));
  try {
    const response = await dispatchLocalFilingPacket({ input, filer, outputDir: dir });
    return await check({ isError: response.isError === true, text: String(response.content[0]?.text), dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function form1040(dir: string) {
  const form = (await PDFDocument.load(await readFile(join(dir, "01-federal-1040-packet.pdf")))).getForm();
  return (field: string) => form.getTextField(`f1040.topmostSubform[0].Page1[0].${field}`).getText() ?? "";
}

describe("married filing separately spouse identity", () => {
  test("writes spouse SSN and MFS-line full name on the 1040 and leaves joint-only name boxes blank", async () => {
    await fc.assert(
      fc.asyncProperty(spouse, fc.integer({ min: 30_000, max: 150_000 }), async (identity, dollars) => {
        await withPacket(returnInput("mfs", "MA", dollars * 100), { ...primary, ...identity }, async ({ isError, text, dir }) => {
          expect(isError, text).toBe(false);
          expect(JSON.parse(text).handFillPiiFields).not.toContain(REMINDER);
          const field = await form1040(dir);
          expect(field("f1_19[0]").replace(/\D/g, "")).toBe(identity.spouseSsn);
          expect(field("Checkbox_ReadOrder[0].f1_28[0]")).toBe(`${identity.spouseFirstName} ${identity.spouseLastName}`);
          expect(field("f1_17[0]")).toBe("");
          expect(field("f1_18[0]")).toBe("");
          expect(field("f1_14[0]")).toBe(primary.firstName);
        });
      }),
      { numRuns: 4 },
    );
  }, 120_000);

  test("accepts MFS without spouse identity and asks for it to be hand-filled", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 30_000, max: 150_000 }), async (dollars) => {
        await withPacket(returnInput("mfs", "MA", dollars * 100), primary, async ({ isError, text, dir }) => {
          expect(isError, text).toBe(false);
          expect(JSON.parse(text).handFillPiiFields).toContain(REMINDER);
          const field = await form1040(dir);
          expect(field("f1_19[0]")).toBe("");
          expect(field("Checkbox_ReadOrder[0].f1_28[0]")).toBe("");
        });
      }),
      { numRuns: 3 },
    );
  }, 120_000);

  test("still rejects spouse identity on single and head of household returns", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("single", "hoh"), spouse, async (status, identity) => {
        await withPacket(returnInput(status, "none", 6_000_000), { ...primary, ...identity }, async ({ isError, text }) => {
          expect(isError).toBe(true);
          expect(JSON.parse(text).error).toContain("spouse fields cannot be provided");
        });
      }),
      { numRuns: 8 },
    );
  }, 60_000);
});
