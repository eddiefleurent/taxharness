import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { mapNativeW2s } from "../../src/pipeline/native-pdf/native-w2-records.js";
import { ownerForRecipient } from "../../src/pipeline/owner.js";
import { excessSocialSecurityCredit } from "../../src/tax/credits.js";

const GIVEN_NAMES: readonly string[] = ["Jane", "John", "Elena", "Marcus", "Priya", "David", "Avery", "Taylor"];
const SURNAME_PARTS: readonly string[] = ["Smith", "Jones", "Garcia", "Lopez", "Rivera", "Miller", "Patel", "Brooks"];
const MIDDLE_INITIALS: readonly string[] = ["A", "M", "Q", "R"];
const NAME_SUFFIXES: readonly string[] = ["Jr.", "Sr.", "III", "MD", "PhD"];
const HYPHEN_SEPARATORS: readonly string[] = ["-", " ", "\u2013", "\u2014", "\u2011", " - ", " \u2013 "];
const OWNERS: readonly ("primary" | "spouse")[] = ["primary", "spouse"];
const SS_MAX_TAX_2025_CENTS = 1_091_820;

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

function formatVariant(
  given: string,
  surnameParts: readonly [string, string],
  separator: string,
  style: "direct" | "middle_initial" | "middle_dot" | "suffix_comma" | "comma" | "comma_middle" | "comma_suffix",
  middle: string,
  suffix: string,
): string {
  const surname = `${surnameParts[0]}${separator}${surnameParts[1]}`;
  if (style === "direct") return `${given} ${surname}`;
  if (style === "middle_initial") return `${given} ${middle} ${surname}`;
  if (style === "middle_dot") return `${given} ${middle}. ${surname}`;
  if (style === "suffix_comma") return `${given} ${surname}, ${suffix}`;
  if (style === "comma") return `${surname}, ${given}`;
  if (style === "comma_middle") return `${surname}, ${given} ${middle}.`;
  return `${surname}, ${given}, ${suffix}`;
}

const variantStyleArb = fc.constantFrom("direct", "middle_initial", "middle_dot", "suffix_comma", "comma", "comma_middle", "comma_suffix");

describe("owner matching hyphen and comma surname normalization", () => {
  it("matches hyphen, space, Unicode dash, middle-initial, suffix, and comma-reversed surnames to the expected owner", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...GIVEN_NAMES),
        fc.constantFrom(...GIVEN_NAMES),
        fc.constantFrom(...SURNAME_PARTS),
        fc.constantFrom(...SURNAME_PARTS),
        fc.constantFrom(...HYPHEN_SEPARATORS),
        fc.constantFrom(...HYPHEN_SEPARATORS),
        variantStyleArb,
        variantStyleArb,
        fc.constantFrom(...MIDDLE_INITIALS),
        fc.constantFrom(...NAME_SUFFIXES),
        fc.constantFrom(...OWNERS),
        (primaryGiven, spouseGiven, surA, surB, rosterSep, formSep, rosterStyle, formStyle, middle, suffix, targetOwner) => {
          fc.pre(primaryGiven !== spouseGiven);
          fc.pre(surA !== surB);
          const surname: readonly [string, string] = [surA, surB];
          const primaryRoster = formatVariant(primaryGiven, surname, rosterSep, rosterStyle, middle, suffix);
          const spouseRoster = formatVariant(spouseGiven, surname, rosterSep, rosterStyle, middle, suffix);
          const targetGiven = targetOwner === "spouse" ? spouseGiven : primaryGiven;
          const candidateName = formatVariant(targetGiven, surname, formSep, formStyle, middle, suffix);
          const result = ownerForRecipient(candidateName, { primaryNames: [primaryRoster], spouseNames: [spouseRoster] }, undefined);
          expect(result).toEqual({ owner: targetOwner, uncertain: false });
        },
      ),
      { numRuns: 150 },
    );
  });

  it("keeps unpunctuated reversed names uncertain for both single-token and multi-token surnames", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...GIVEN_NAMES),
        fc.constantFrom(...SURNAME_PARTS),
        fc.constantFrom(...SURNAME_PARTS),
        fc.constantFrom(...HYPHEN_SEPARATORS),
        (given, surA, surB, sep) => {
          fc.pre(surA !== surB && given !== surA && given !== surB);
          const hints = { spouseNames: [`${given} ${surA}-${surB}`] };
          const reversedMulti = `${surA}${sep}${surB} ${given}`;
          expect(ownerForRecipient(reversedMulti, hints, undefined)).toEqual({ owner: "primary", uncertain: true });
          const singleHints = { spouseNames: [`${given} ${surA}`] };
          expect(ownerForRecipient(`${surA} ${given}`, singleHints, undefined)).toEqual({ owner: "primary", uncertain: true });
        },
      ),
      { numRuns: 60 },
    );
  });

  it("preserves uncertain attribution when both primary and spouse match a candidate name", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...GIVEN_NAMES),
        fc.constantFrom(...SURNAME_PARTS),
        fc.constantFrom(...SURNAME_PARTS),
        fc.constantFrom(...HYPHEN_SEPARATORS),
        fc.constantFrom(...HYPHEN_SEPARATORS),
        (given, surA, surB, primarySep, formSep) => {
          fc.pre(surA !== surB);
          const hints = { primaryNames: [`${given} ${surA}${primarySep}${surB}`], spouseNames: [`${surA}-${surB}, ${given}`] };
          expect(ownerForRecipient(`${given} ${surA}${formSep}${surB}`, hints, undefined)).toEqual({ owner: "primary", uncertain: true });
        },
      ),
      { numRuns: 40 },
    );
  });

  it("treats suffix-only commas as suffixes rather than name inversions", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...GIVEN_NAMES),
        fc.constantFrom(...SURNAME_PARTS),
        fc.constantFrom(...SURNAME_PARTS),
        fc.constantFrom(...NAME_SUFFIXES),
        (given, surA, surB, suffix) => {
          fc.pre(surA !== surB);
          const hints = { spouseNames: [`${given} ${surA}-${surB}`] };
          expect(ownerForRecipient(`${given} ${surA}-${surB}, ${suffix}`, hints, undefined)).toEqual({ owner: "spouse", uncertain: false });
          const commaHints = { spouseNames: [`${surA}-${surB}, ${given}`] };
          expect(ownerForRecipient(`${given} ${surA} ${surB}, ${suffix}`, commaHints, undefined)).toEqual({
            owner: "spouse",
            uncertain: false,
          });
        },
      ),
      { numRuns: 50 },
    );
  });

  it("attributes spouse W-2s and 1099s across hyphen and comma variants and preserves excess Social Security credit", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "Jane Smith-Jones",
          "Jane Smith Jones",
          "Jane Smith\u2013Jones",
          "Jane Smith - Jones",
          "Smith-Jones, Jane",
          "Smith Jones, Jane M.",
          "Jane M. Smith-Jones, Jr.",
        ),
        fc.integer({ min: 600_000, max: SS_MAX_TAX_2025_CENTS }),
        fc.integer({ min: 600_000, max: SS_MAX_TAX_2025_CENTS }),
        (spouseFormName, box4FirstCents, box4SecondCents) => {
          const hints = { primaryNames: ["John Smith-Jones"], spouseNames: ["Jane Smith-Jones"] };
          const parsed = NativePageExtractionSchema.parse({
            pageKind: "tax_form",
            taxYear: 2025,
            legibility: "clear",
            w2s: [
              {
                payerOrEmployerName: "Acme Corp",
                employeeName: spouseFormName,
                box1Wages: "120000.00",
                box2FedWithheld: "15000.00",
                box3SsWages: "120000.00",
                box4SsWithheld: dollars(box4FirstCents),
              },
              {
                payerOrEmployerName: "Beta LLC",
                employeeName: spouseFormName,
                box1Wages: "110000.00",
                box2FedWithheld: "14000.00",
                box3SsWages: "110000.00",
                box4SsWithheld: dollars(box4SecondCents),
              },
            ],
            form1099Necs: [{ payerOrEmployerName: "Client Studio", recipientName: spouseFormName, box1NonemployeeComp: "2500.00" }],
          });
          const { page } = normalizePageToCents(parsed);
          const w2s = mapNativeW2s(page, "doc-owner", hints, "mfj");
          expect(w2s).toHaveLength(2);
          for (const w2 of w2s) {
            expect(w2.owner).toBe("spouse");
            expect(w2.ownerUncertain).toBe(false);
          }
          const expectedCreditCents = Math.max(0, box4FirstCents + box4SecondCents - SS_MAX_TAX_2025_CENTS);
          const { creditCents } = excessSocialSecurityCredit(w2s, { federal: { maxSocialSecurityTaxCents: SS_MAX_TAX_2025_CENTS } });
          expect(creditCents).toBe(expectedCreditCents);
          const batches = nativePageRecords(page, "doc-owner", hints, "mfj");
          const necBatch = batches.find((batch) => batch.kind === "1099_nec");
          expect(necBatch?.records).toHaveLength(1);
          expect(necBatch?.records[0]).toMatchObject({ owner: "spouse" });
        },
      ),
      { numRuns: 40 },
    );
  });
});
