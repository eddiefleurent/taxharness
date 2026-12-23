import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildWorkpaperBundle } from "../../src/export/workpaper/workpaper-bundle.js";
import { isReturnInputRedacted, redactReturnInput } from "../../src/export/workpaper/workpaper-redact.js";
import { verifyWorkpaperBundle } from "../../src/export/workpaper/workpaper-verify.js";
import { readCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

const alphaToken = fc.stringMatching(/^[A-Za-z]{6,14}$/);
const digits3 = fc.integer({ min: 100, max: 999 }).map(String);
const digits2 = fc.integer({ min: 10, max: 99 }).map(String);
const digits4 = fc.integer({ min: 1000, max: 9999 }).map(String);

describe("fail-closed workpaper redaction", () => {
  it("redacts occupation, locality, notes, emails, phones, and TINs across all string fields", () => {
    fc.assert(
      fc.property(alphaToken, alphaToken, alphaToken, alphaToken, digits3, digits2, digits4, (occ, spouseOcc, loc, noteWord, a, b, c) => {
        const email = `${occ.toLowerCase()}@${loc.toLowerCase()}.example`;
        const phone = `(${a}) ${a}-${c}`;
        const ssn = `${a}-${b}-${c}`;
        const ein = `${b}-${a}${c}`;
        const raw = {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          occupation: `Senior ${occ}`,
          spouseOccupation: `Lead ${spouseOcc}`,
          locality: `Town of ${loc}`,
          localJurisdiction: `County ${loc}`,
          notes: `Contact ${noteWord} at ${email} or ${phone}`,
          memo: `Memo ${noteWord} SSN ${ssn}`,
          payerAddress: `123 ${loc} Ave`,
          recipientAddress: `456 ${occ} Blvd`,
          accountLabel: `Checking-${c}`,
          unlistedField: `Reach ${email} phone ${phone} ssn ${ssn} ein ${ein}`,
        };

        const { value, summary } = redactReturnInput(raw);
        const serialized = JSON.stringify(value);

        expect(serialized).not.toContain(occ);
        expect(serialized).not.toContain(spouseOcc);
        expect(serialized).not.toContain(loc);
        expect(serialized).not.toContain(noteWord);
        expect(serialized).not.toContain(email);
        expect(serialized).not.toContain(phone);
        expect(serialized).not.toContain(ssn);
        expect(serialized).not.toContain(ein);
        expect(serialized).not.toContain(`Checking-${c}`);
        expect(summary.person).toBeGreaterThanOrEqual(2);
        expect(summary.address).toBeGreaterThanOrEqual(4);
        expect(summary.identifier).toBeGreaterThanOrEqual(1);
        expect(summary.freeText).toBeGreaterThanOrEqual(3);
        expect(isReturnInputRedacted(value)).toBe(true);
        expect(isReturnInputRedacted(raw)).toBe(false);
      }),
      { numRuns: 40 },
    );
  });

  it("rejects unredacted emails, phones, and TINs in unlisted keys via isReturnInputRedacted", () => {
    expect(isReturnInputRedacted({ custom: "mail user@example.org" })).toBe(false);
    expect(isReturnInputRedacted({ custom: "call 555-234-5678" })).toBe(false);
    expect(isReturnInputRedacted({ custom: "call (555) 234-5678" })).toBe(false);
    expect(isReturnInputRedacted({ custom: "ssn 123-45-6789" })).toBe(false);
    expect(isReturnInputRedacted({ custom: "ein 12-3456789" })).toBe(false);
    expect(isReturnInputRedacted({ occupation: "Software Engineer" })).toBe(false);
    expect(isReturnInputRedacted({ locality: "Durham" })).toBe(false);
    expect(isReturnInputRedacted({ notes: "Private note" })).toBe(false);
    expect(isReturnInputRedacted({ custom: "2025-04-15" })).toBe(true);
    expect(isReturnInputRedacted({ custom: "form-1040-line-1a" })).toBe(true);
  });

  it("builds and verifies a redacted workpaper bundle with W-2 locality and capital lot descriptions without calculation drift", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme Bio Labs",
          box1WagesCents: 9_500_000,
          box2FedWithheldCents: 1_400_000,
          state: "NC",
          box16StateWagesCents: 9_500_000,
          box17StateWithheldCents: 350_000,
          box20LocalityName: "Chapel Hill Secret District",
          localWithholdingRows: [{ state: "NC", locality: "Chapel Hill Secret District", wagesCents: 9_500_000, withheldCents: 0 }],
        },
      ],
      capitalLots: [
        {
          id: "lot-1",
          source: "1099-b",
          broker: "Private Broker LLC",
          accountId: "ACCT-55667788",
          description: "Confidential Note user@private.example 555-867-5309",
          term: "long",
          proceedsCents: 500_000,
          costBasisCents: 300_000,
        },
      ],
    };

    const built = buildWorkpaperBundle(input, { mode: "redacted" });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const decoded = readCanonicalZip(built.zip);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;

    const decoder = new TextDecoder();
    for (const entry of decoded.entries) {
      const text = decoder.decode(entry.bytes);
      expect(text).not.toContain("Chapel Hill Secret District");
      expect(text).not.toContain("Confidential Note");
      expect(text).not.toContain("user@private.example");
      expect(text).not.toContain("555-867-5309");
      expect(text).not.toContain("ACCT-55667788");
      expect(text).not.toContain("Acme Bio Labs");
    }
    expect(verifyWorkpaperBundle(built.zip).ok).toBe(true);
  });

  const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none" };
  const washLot = (id: string, fields: object): NonNullable<TaxReturnInputDraft["capitalLots"]>[number] => ({
    id,
    source: "1099-b",
    broker: "Private Broker",
    description: "Private Holding",
    term: "long",
    proceedsCents: 100_000,
    costBasisCents: 300_000,
    quantity: 10,
    dateSold: "2025-05-01",
    dateAcquired: "2023-01-01",
    ...fields,
  });
  const repurchase = { term: "short", proceedsCents: 500_000, dateAcquired: "2025-05-05", dateSold: "2025-10-01" };
  const localW2 = (box20LocalityName: string): NonNullable<TaxReturnInputDraft["w2s"]>[number] => ({
    id: "w2-1",
    owner: "primary",
    employer: "Private Employer",
    state: "NY",
    box1WagesCents: 9_000_000,
    box2FedWithheldCents: 0,
    box16StateWagesCents: 9_000_000,
    box17StateWithheldCents: 100_000,
    box19LocalWithheldCents: 300_000,
    box20LocalityName,
  });
  const calculationCases: Array<[string, TaxReturnInputDraft]> = [
    ["an SSA-1099 recipient enum", { ...base, ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 1_000_000 }] }],
    ["an unread-page reason enum", { ...base, unreadPages: [{ document: 1, page: 1, reason: "timeout" }] }],
    ["New York City withholding", { ...base, state: "NY", w2s: [localW2("New York City")] }],
    ["Yonkers withholding", { ...base, state: "NY", w2s: [localW2("Yonkers")] }],
    [
      "wash sales matched on descriptions that differ only by case",
      { ...base, capitalLots: [washLot("a", {}), washLot("b", { ...repurchase, description: "PRIVATE HOLDING" })] },
    ],
    [
      "distinct all-digit CUSIPs",
      { ...base, capitalLots: [washLot("a", { cusip: "037833100" }), washLot("b", { ...repurchase, cusip: "594918104" })] },
    ],
  ];

  it.each(calculationCases)("builds a verifiable redacted bundle that keeps %s", (_name, input) => {
    const built = buildWorkpaperBundle(input, { mode: "redacted" });
    expect(built).toMatchObject({ ok: true });
    if (built.ok) expect(verifyWorkpaperBundle(built.zip).ok).toBe(true);
  });

  it("keeps scrubbed record links distinct and leaves codes, dates and identifiers alone", () => {
    const { value } = redactReturnInput({
      lots: [{ id: "555-123-4567", basisAcquisitionId: "555-123-4568" }, { id: "555-123-4568" }],
      safe: ["2025-04-15", "2025-04-15T10:20:30.123Z", "123e4567-e89b-12d3-a456-426614174000", "form-1040-line-1a", "BTC", "1099-b"],
    });
    expect(value).toEqual({
      lots: [{ basisAcquisitionId: "[redacted 1]", id: "[redacted 2]" }, { id: "[redacted 1]" }],
      safe: ["2025-04-15", "2025-04-15T10:20:30.123Z", "123e4567-e89b-12d3-a456-426614174000", "form-1040-line-1a", "BTC", "1099-b"],
    });
  });

  it("redacts phones written with typographic dashes and spaces", () => {
    for (const phone of ["555\u2011123\u20114567", "555\u00a0123\u00a04567", "\uff15\uff15\uff15-123-4567"]) {
      expect(isReturnInputRedacted({ custom: phone })).toBe(false);
      expect(redactReturnInput({ custom: phone }).value).toEqual({ custom: "[redacted]" });
    }
  });

  it("redacts freeform text in code, relationship, account-type, date, warning and link fields", () => {
    fc.assert(
      fc.property(alphaToken, (word) => {
        const secret = `Zq${word}`;
        const raw = {
          accountType: `${secret} family trust`,
          activityCode: `${secret} farm`,
          box2DateWon: `Won with ${secret}`,
          box5Transaction: `${secret} raffle`,
          box6IdentifiableEventCode: secret,
          businessCode: `541511 ${secret}`,
          dateAcquired: `gift from ${secret}`,
          disasterId: `${secret} county flood`,
          femaDisasterCode: `${secret} flood`,
          iaSchoolDistrictCode: secret,
          relationship: `foster ${secret}`,
          warnings: [`Ask ${secret}`],
          source: `${secret} statement`,
          w2s: [{ id: `${secret} W-2` }],
          tradeIds: [`${secret} W-2`],
        };
        const { value } = redactReturnInput(raw);
        expect(JSON.stringify(value)).not.toContain(secret);
        expect(isReturnInputRedacted(value)).toBe(true);
        expect(redactReturnInput({ accountType: `${secret} Roth IRA` }).value).toEqual({ accountType: "IRA" });
        for (const [key, entry] of Object.entries(raw)) expect(isReturnInputRedacted({ [key]: entry }), key).toBe(false);
        const linked = redactReturnInput({ a: { id: `${secret} W-2` }, b: { k1Id: `${secret} W-2` } }).value;
        expect(linked).toEqual({ a: { id: "[redacted 1]" }, b: { k1Id: "[redacted 1]" } });
      }),
      { numRuns: 40 },
    );
  });

  it("keeps record links that differ only by case distinct while matching securities without case", () => {
    fc.assert(
      fc.property(alphaToken, (word) => {
        const upper = `${word.toUpperCase()} LOT`;
        const lower = upper.toLowerCase();
        const { value } = redactReturnInput({
          lots: [{ id: upper }, { id: lower }],
          links: [{ lotId: upper }, { lotId: lower }, { tradeIds: [upper, lower] }],
          events: [{ disasterId: upper }, { disasterId: lower }],
          holdings: [{ description: upper }, { securityKey: lower }],
          accounts: [{ accountId: upper }, { accountId: lower }],
        });
        const out = value as {
          lots: { id: string }[];
          links: { lotId?: string; tradeIds?: string[] }[];
          events: { disasterId: string }[];
          holdings: { description?: string; securityKey?: string }[];
          accounts: { accountId: string }[];
        };
        const [first, second] = out.lots.map((lot) => lot.id);
        expect(first).not.toBe(second);
        expect(out.links).toEqual([{ lotId: first }, { lotId: second }, { tradeIds: [first, second] }]);
        expect(out.events[0]?.disasterId).not.toBe(out.events[1]?.disasterId);
        expect(out.holdings[1]?.securityKey).toBe(out.holdings[0]?.description);
        expect(out.accounts[0]?.accountId).toBe(out.accounts[1]?.accountId);
        expect(JSON.stringify(out).toLowerCase()).not.toContain(word.toLowerCase());
      }),
      { numRuns: 30 },
    );
  });

  it("keeps standard codes, dates and relationships that carry no identity", () => {
    expect(redactReturnInput({ relationship: "legal-ward" }).value).toEqual({ relationship: "legal-ward" });
    const safe = {
      accountType: "Roth IRA",
      activityCode: "111998",
      businessCode: "541511",
      dateAcquired: "Various",
      dateSold: "03/04/2025",
      datePlacedInService: "2025-03-04",
      femaDisasterCode: "DR-4800-NC",
      relationship: "Foster child",
      securityKey: "BRK.B",
    };
    expect(redactReturnInput(safe).value).toEqual(safe);
    expect(isReturnInputRedacted(safe)).toBe(true);
  });

  it("keeps allowlisted W-2, 1099-R, and opportunity-zone codes intact while redacting arbitrary code text", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z]{6,14}$/), (word) => {
        const secret = `Zq${word}`;
        const safe = {
          w2s: [
            {
              box12: [
                { code: "DD", amountCents: 100 },
                { code: "W", amountCents: 200 },
              ],
              box14Items: [{ code: "IRC125", amountCents: 300 }],
            },
          ],
          form1099Rs: [{ box7DistributionCode: "7" }, { box7DistributionCode: "G" }],
          opportunityZones: { beginningHoldings: [{ code: "G" }] },
        };
        expect(redactReturnInput(safe).value).toEqual(safe);
        expect(isReturnInputRedacted(safe)).toBe(true);
        const badCases = [
          { w2s: [{ box12: [{ code: secret, amountCents: 1 }] }] },
          { w2s: [{ box14Items: [{ code: secret, amountCents: 1 }] }] },
          { form1099Rs: [{ box7DistributionCode: secret }] },
          { opportunityZones: { beginningHoldings: [{ code: secret }] } },
        ];
        for (const raw of badCases) {
          expect(isReturnInputRedacted(raw)).toBe(false);
          const { value } = redactReturnInput(raw);
          expect(JSON.stringify(value)).not.toContain(secret);
          expect(JSON.stringify(value)).toContain("[redacted 1]");
          expect(isReturnInputRedacted(value)).toBe(true);
        }
      }),
      { numRuns: 30 },
    );
  });

  it("redacts free-text code payloads such as SECRETPLAN, Acme Secret Plan, and PRIVATE CODE", () => {
    const raw = {
      w2s: [{ box12: [{ code: "SECRETPLAN", amountCents: 100 }], box14Items: [{ code: "Acme Secret Plan", amountCents: 200 }] }],
      form1099Rs: [{ box7DistributionCode: "PRIVATE CODE" }],
      opportunityZones: { endingHoldings: [{ code: "PRIVATE CODE" }] },
    };
    const { value } = redactReturnInput(raw);
    expect(JSON.stringify(value)).not.toContain("SECRETPLAN");
    expect(JSON.stringify(value)).not.toContain("Acme Secret Plan");
    expect(JSON.stringify(value)).not.toContain("PRIVATE CODE");
    expect(isReturnInputRedacted(raw)).toBe(false);
    expect(isReturnInputRedacted(value)).toBe(true);
  });

  it("keeps a prior-year wash sale linked to a lot identified only by its description", () => {
    const { value } = redactReturnInput({
      capitalLots: [{ description: "Acme" }],
      carryoverLedger: { entries: [{ wash: { securityKey: "ACME" } }] },
    });
    expect(value).toEqual({
      capitalLots: [{ description: "[redacted 1]" }],
      carryoverLedger: { entries: [{ wash: { securityKey: "[redacted 1]" } }] },
    });
  });
});
