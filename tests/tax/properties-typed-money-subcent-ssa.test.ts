import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeEsppDiscountCents, computeIsoBargainElementCents, ExtractedFormSsa1099Schema } from "../../src/ai/index.js";
import { parseNativeTranscription } from "../../src/ai/native-pdf/native-pdf.js";
import { diffNativePages } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { contradictsZero, moneySignatureEntries, parseMoneyToCents, parseMoneyToMicros } from "../../src/ai/native-pdf/native-pdf-money.js";
import { parseNativePatch } from "../../src/ai/native-pdf/native-pdf-patch.js";
import { form3921DedupKey, form3922DedupKey } from "../../src/pipeline/dedupe.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { FILING_STATUSES, FormSSA1099Schema, TAX_YEARS } from "../../src/tax/core/schemas.js";
import { calculateSocialSecurityBenefits } from "../../src/tax/core/social-security.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { createBlankReturnInput } from "../../src/ui/draft/return-state.js";

const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" } as const;

describe("Typed money fields, sub-cent share prices, and signed SSA-1099", () => {
  it("parses currency-before-minus amounts and rejects double-signed strings in parseMoneyToCents", () => {
    expect(parseMoneyToCents("$-123.45")).toEqual({ ok: true, cents: -12345 });
    expect(parseMoneyToCents("$-1,234.56")).toEqual({ ok: true, cents: -123456 });
    expect(parseMoneyToCents("USD $-1,234.56")).toEqual({ ok: true, cents: -123456 });
    expect(parseMoneyToCents("$-0.00")).toEqual({ ok: true, cents: 0 });
    expect(parseMoneyToCents("-$-123.45")).toEqual({ ok: false, reason: "unparseable" });
    expect(parseMoneyToCents("$-123.45-")).toEqual({ ok: false, reason: "unparseable" });
    expect(parseMoneyToCents("-$123.45-")).toEqual({ ok: false, reason: "unparseable" });
    expect(parseMoneyToCents("--123.45")).toEqual({ ok: false, reason: "unparseable" });
    expect(parseMoneyToCents("($-123.45)")).toEqual({ ok: false, reason: "unparseable" });
    expect(parseMoneyToCents("(-$123.45)")).toEqual({ ok: false, reason: "unparseable" });
    expect(parseMoneyToCents("$0.0025")).toEqual({ ok: false, reason: "too_many_decimals" });

    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10_000_000 }), fc.integer({ min: 0, max: 99 }), (dollars, cents) => {
        const formatted = `${dollars.toLocaleString("en-US")}.${String(cents).padStart(2, "0")}`;
        const expected = -(dollars * 100 + cents);
        expect(parseMoneyToCents(`$-${formatted}`)).toEqual({ ok: true, cents: expected });
        expect(parseMoneyToCents(`-$${formatted}`)).toEqual({ ok: true, cents: expected });
        expect(parseMoneyToCents(`($${formatted})`)).toEqual({ ok: true, cents: expected });
      }),
      { numRuns: 50 },
    );
  });

  it("parses sub-cent share prices up to 6 decimal places into exact integer microdollars", () => {
    expect(parseMoneyToMicros("$0.0025")).toEqual({ ok: true, micros: 2_500 });
    expect(parseMoneyToMicros("$1.0025")).toEqual({ ok: true, micros: 1_002_500 });
    expect(parseMoneyToMicros("$12.3450")).toEqual({ ok: true, micros: 12_345_000 });
    expect(parseMoneyToMicros("$10.125")).toEqual({ ok: true, micros: 10_125_000 });
    expect(parseMoneyToMicros("$0.000001")).toEqual({ ok: true, micros: 1 });
    expect(parseMoneyToMicros("$0.0000001")).toEqual({ ok: false, reason: "too_many_decimals" });

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 500_000 }), fc.integer({ min: 0, max: 999_999 }), (dollars, microsPart) => {
        const expected = dollars * 1_000_000 + microsPart;
        const formatted = `$${dollars.toLocaleString("en-US")}.${String(microsPart).padStart(6, "0")}`;
        expect(parseMoneyToMicros(formatted)).toEqual({ ok: true, micros: expected });
      }),
      { numRuns: 50 },
    );
  });

  it("extracts Form 3921, Form 3922, negative SSA-1099 Box 5, and $- 1099-B pages while remaining fail-closed", () => {
    const isoPayload = parseNativeTranscription(
      JSON.stringify({
        ...envelope,
        form3921s: [
          {
            payerOrEmployerName: "Startup Inc",
            dateGranted: "2022-01-15",
            dateExercised: "2025-03-01",
            exercisePricePerShare: "$0.0025",
            fmvPerShareAtExercise: "$1.0025",
            sharesTransferred: "10000",
          },
        ],
      }),
    );
    expect(isoPayload.page.form3921s?.[0]).toMatchObject({
      exercisePricePerShareMicros: 2_500,
      fmvPerShareAtExerciseMicros: 1_002_500,
      sharesTransferred: "10000",
    });
    const isoBatch = nativePageRecords(isoPayload.page, "native-0-0").find((b) => b.kind === "form_3921");
    expect(isoBatch?.kind === "form_3921" && isoBatch.records[0]).toMatchObject({
      corporation: "Startup Inc",
      exercisePricePerShareMicros: 2_500,
      fmvPerShareAtExerciseMicros: 1_002_500,
      sharesTransferred: 10_000,
      bargainElementCents: 1_000_000,
    });

    const esppPayload = parseNativeTranscription(
      JSON.stringify({
        ...envelope,
        form3922s: [
          {
            payerOrEmployerName: "Public Corp",
            dateGranted: "2024-07-01",
            datePurchased: "2025-06-30",
            fmvAtGrant: "$11.5000",
            fmvAtPurchase: "$12.3450",
            purchasePricePerShare: "$10.125",
            sharesTransferred: "100",
          },
        ],
      }),
    );
    expect(esppPayload.page.form3922s?.[0]).toMatchObject({
      fmvAtGrantMicros: 11_500_000,
      fmvAtPurchaseMicros: 12_345_000,
      purchasePricePerShareMicros: 10_125_000,
    });
    const esppBatch = nativePageRecords(esppPayload.page, "native-0-1").find((b) => b.kind === "form_3922");
    expect(esppBatch?.kind === "form_3922" && esppBatch.records[0]).toMatchObject({
      corporation: "Public Corp",
      fmvAtGrantMicros: 11_500_000,
      fmvAtPurchaseMicros: 12_345_000,
      purchasePricePerShareMicros: 10_125_000,
      sharesTransferred: 100,
      discountCents: 22_200,
    });

    for (const printed of ["-$1,200.00", "($1,200.00)", "$-1,200.00"]) {
      const ssaPayload = parseNativeTranscription(
        JSON.stringify({
          ...envelope,
          ssa1099s: [{ recipientName: "Retiree", box5NetBenefits: printed, box6VoluntaryTaxWithheld: "$100.00" }],
        }),
      );
      expect(ssaPayload.page.ssa1099s?.[0]?.box5NetBenefitsCents).toBe(-120_000);
      const ssaBatch = nativePageRecords(ssaPayload.page, "native-0-2").find((b) => b.kind === "ssa_1099");
      expect(ssaBatch?.kind === "ssa_1099" && ssaBatch.records[0]).toMatchObject({
        box5NetBenefitsCents: -120_000,
        box6FederalTaxWithheldCents: 10_000,
      });
    }

    const brokerPayload = parseNativeTranscription(
      JSON.stringify({
        ...envelope,
        capitalLots: [
          {
            payerOrEmployerName: "Brokerage",
            description: "ACME",
            term: "short",
            source: "1099-b",
            proceeds: "$1,000.00",
            basis: "$1,123.45",
            gainLoss: "$-123.45",
          },
        ],
        form1099BSummaries: [
          { payerOrEmployerName: "Brokerage", term: "long", proceeds: "$5,000.00", basis: "$6,234.56", gainLoss: "$-1,234.56" },
        ],
      }),
    );
    expect(brokerPayload.page.capitalLots?.[0]?.gainLossCents).toBe(-12_345);
    expect(brokerPayload.page.form1099BSummaries?.[0]?.gainLossCents).toBe(-123_456);

    const patch = parseNativePatch(
      JSON.stringify({
        form3921s: [{ payerOrEmployerName: "Startup Inc", exercisePricePerShare: "$0.0025", fmvPerShareAtExercise: "$1.0025" }],
      }),
      ["form3921s"],
    );
    expect(patch.form3921s).toEqual([
      { payerOrEmployerName: "Startup Inc", exercisePricePerShareMicros: 2_500, fmvPerShareAtExerciseMicros: 1_002_500 },
    ]);

    expect(() => parseNativeTranscription(JSON.stringify({ ...envelope, form1099Ints: [{ box1Interest: "$12.345" }] }))).toThrow(
      /Invalid printed amount/,
    );
    expect(() => parseNativeTranscription(JSON.stringify({ ...envelope, form3921s: [{ exercisePricePerShare: "$0.0000001" }] }))).toThrow(
      /Invalid printed amount/,
    );
    expect(() => parseNativeTranscription(JSON.stringify({ ...envelope, form3921s: [{ exercisePricePerShare: "-$1.00" }] }))).toThrow(
      /Invalid printed amount/,
    );
    expect(() => parseNativeTranscription(JSON.stringify({ ...envelope, ssa1099s: [{ box6VoluntaryTaxWithheld: "-$50.00" }] }))).toThrow(
      /Invalid printed amount/,
    );
    expect(() =>
      parseNativeTranscription(JSON.stringify({ ...envelope, capitalLots: [{ term: "short", source: "1099-b", gainLoss: "-$-123.45" }] })),
    ).toThrow(/Invalid printed amount/);
    expect(() => parseNativePatch(JSON.stringify({ w2s: [{ box1Wages: "$-100.00" }] }), ["w2s"])).toThrow(/Invalid printed amount/);
  });

  it("compares sub-cent per-share fields consistently in moneySignatureEntries, contradictsZero, and diffNativePages", () => {
    const pageA = parseNativeTranscription(
      JSON.stringify({
        ...envelope,
        form3921s: [
          {
            payerOrEmployerName: "Startup",
            exercisePricePerShare: "$0.0025",
            fmvPerShareAtExercise: "$1.0025",
            sharesTransferred: "10000",
          },
        ],
      }),
    ).page;
    const pageEquivalent = parseNativeTranscription(
      JSON.stringify({
        ...envelope,
        form3921s: [
          {
            payerOrEmployerName: "Startup",
            exercisePricePerShare: "0.002500",
            fmvPerShareAtExercise: "1.002500",
            sharesTransferred: "10000",
          },
        ],
      }),
    ).page;
    const pageDifferent = parseNativeTranscription(
      JSON.stringify({
        ...envelope,
        form3921s: [
          {
            payerOrEmployerName: "Startup",
            exercisePricePerShare: "$0.0026",
            fmvPerShareAtExercise: "$1.0025",
            sharesTransferred: "10000",
          },
        ],
      }),
    ).page;

    expect(diffNativePages(pageA, pageEquivalent)).toEqual([]);
    expect(diffNativePages(pageA, pageDifferent)).toEqual(["form3921s (printed amounts)"]);
    expect(moneySignatureEntries(pageA.form3921s![0]!)).toEqual([
      ["exercisePricePerShareMicros", 2_500],
      ["fmvPerShareAtExerciseMicros", 1_002_500],
    ]);
    expect(contradictsZero({ exercisePricePerShareMicros: 0 }, { exercisePricePerShareMicros: 2_500 })).toBe(true);
    expect(contradictsZero({ exercisePricePerShareMicros: 0 }, { exercisePricePerShareMicros: 0 })).toBe(false);

    const key1 = form3921DedupKey({
      id: "1",
      corporation: "Startup",
      exercisePricePerShareMicros: 2_500,
      fmvPerShareAtExerciseMicros: 1_002_500,
      sharesTransferred: 10_000,
      bargainElementCents: 1_000_000,
    });
    const key2 = form3921DedupKey({
      id: "2",
      corporation: "Startup",
      exercisePricePerShareMicros: 2_600,
      fmvPerShareAtExerciseMicros: 1_002_500,
      sharesTransferred: 10_000,
      bargainElementCents: 999_900,
    });
    expect(key1).not.toBe(key2);

    const esppKey1 = form3922DedupKey({
      id: "1",
      corporation: "Public",
      fmvAtGrantMicros: 11_500_000,
      fmvAtPurchaseMicros: 12_345_000,
      purchasePricePerShareMicros: 10_125_000,
      sharesTransferred: 100,
      discountCents: 22_200,
    });
    const esppKey2 = form3922DedupKey({
      id: "2",
      corporation: "Public",
      fmvAtGrantMicros: 11_500_000,
      fmvAtPurchaseMicros: 12_345_100,
      purchasePricePerShareMicros: 10_125_000,
      sharesTransferred: 100,
      discountCents: 22_201,
    });
    expect(esppKey1).not.toBe(esppKey2);
  });

  it("computes exact fixed-point ISO bargain element and ESPP discount totals before rounding to cents", () => {
    expect(computeIsoBargainElementCents(2_500, 1_002_500, 10_000)).toBe(1_000_000);
    expect(computeEsppDiscountCents(10_125_000, 12_345_000, 100)).toBe(22_200);
    expect(computeIsoBargainElementCents(2_500, 5_000, 2)).toBe(1);

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000_000 }),
        fc.integer({ min: 0, max: 50_000_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        (priceMicros, fmvMicros, shares) => {
          const spread = BigInt(Math.max(0, fmvMicros - priceMicros));
          const expected = Number((2n * spread * BigInt(shares) + 10_000n) / 20_000n);
          expect(computeIsoBargainElementCents(priceMicros, fmvMicros, shares)).toBe(expected);
          expect(computeEsppDiscountCents(priceMicros, fmvMicros, shares)).toBe(expected);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("handles negative SSA-1099 Box 5 across schemas, federal engine, and state Social Security calculations", () => {
    expect(ExtractedFormSsa1099Schema.parse({ box5NetBenefitsCents: -120_000, box6FederalTaxWithheldCents: 0 })).toMatchObject({
      box5NetBenefitsCents: -120_000,
      box6FederalTaxWithheldCents: 0,
    });
    expect(FormSSA1099Schema.parse({ box5NetBenefitsCents: -120_000, box6FederalTaxWithheldCents: 5_000 })).toEqual({
      box5NetBenefitsCents: -120_000,
      box6FederalTaxWithheldCents: 5_000,
    });
    expect(() => ExtractedFormSsa1099Schema.parse({ box5NetBenefitsCents: -120_000, box6FederalTaxWithheldCents: -1 })).toThrow();
    expect(() => FormSSA1099Schema.parse({ box5NetBenefitsCents: -120_000, box6FederalTaxWithheldCents: -1 })).toThrow();

    const math = makeLineMath("cents");
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom(...FILING_STATUSES),
        fc.integer({ min: -5_000_000, max: -1 }),
        fc.integer({ min: 0, max: 20_000_000 }),
        (taxYear, filingStatus, netBenefitsCents, magiCents) => {
          const result = calculateSocialSecurityBenefits(
            {
              taxYear,
              filingStatus,
              ssa1099s: [{ box5NetBenefitsCents: netBenefitsCents, box6FederalTaxWithheldCents: 25_000, recipient: "primary" }],
            },
            magiCents,
            0,
            math,
          );
          expect(result.grossCents).toBe(netBenefitsCents);
          expect(result.taxableCents).toBe(0);
          expect(result.withholdingCents).toBe(25_000);
          expect(result.warnings.map((w) => w.code)).toEqual(["SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW"]);
        },
      ),
      { numRuns: 40 },
    );

    for (const state of ["CA", "MD", "CO", "MO", "RI", "CT", "MN", "ME", "OK", "AR"] as const) {
      const base = createBlankReturnInput({ taxYear: 2025, filingStatus: "mfj", state, roundingMode: "cents" });
      const withNegativeSs = calculateReturn({
        ...base,
        primaryAge: 68,
        spouseAge: 67,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Employer",
            box1WagesCents: 8_000_000,
            box2FedWithheldCents: 500_000,
            box3SsWagesCents: 8_000_000,
            socialSecurityTaxWithheldCents: 496_000,
            box5MedicareWagesCents: 8_000_000,
            box6MedicareWithheldCents: 116_000,
          },
        ],
        form1099Rs: [
          {
            id: "r1",
            payer: "Pension Plan",
            owner: "primary",
            box1GrossDistributionCents: 5_000_000,
            box2aTaxableAmountCents: 5_000_000,
            box2bTaxableAmountNotDetermined: false,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
            isRothConversion: false,
            earlyDistributionException: false,
          },
        ],
        ssa1099s: [{ box5NetBenefitsCents: -120_000, box6FederalTaxWithheldCents: 10_000, recipient: "primary" }],
      });
      const withoutSs = calculateReturn({
        ...base,
        primaryAge: 68,
        spouseAge: 67,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Employer",
            box1WagesCents: 8_000_000,
            box2FedWithheldCents: 500_000,
            box3SsWagesCents: 8_000_000,
            socialSecurityTaxWithheldCents: 496_000,
            box5MedicareWagesCents: 8_000_000,
            box6MedicareWithheldCents: 116_000,
          },
        ],
        form1099Rs: [
          {
            id: "r1",
            payer: "Pension Plan",
            owner: "primary",
            box1GrossDistributionCents: 5_000_000,
            box2aTaxableAmountCents: 5_000_000,
            box2bTaxableAmountNotDetermined: false,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
            isRothConversion: false,
            earlyDistributionException: false,
          },
        ],
        ssa1099s: [],
      });

      expect(withNegativeSs.invariants).toEqual([]);
      expect(withNegativeSs.federal.socialSecurityTaxableCents ?? 0).toBe(0);
      expect(withNegativeSs.warnings.some((w) => w.code === "SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW")).toBe(true);
      expect(withNegativeSs.state.totalTaxCents).toBe(withoutSs.state.totalTaxCents);
      expect(withNegativeSs.federal.totalWithheldCents - withoutSs.federal.totalWithheldCents).toBe(10_000);
    }

    for (const state of ["CO", "MO", "RI"] as const) {
      const base = createBlankReturnInput({ taxYear: 2025, filingStatus: "mfj", state, roundingMode: "cents" });
      const mixedSign = calculateReturn({
        ...base,
        primaryAge: 68,
        spouseAge: 50,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Employer",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 400_000,
            box3SsWagesCents: 6_000_000,
            socialSecurityTaxWithheldCents: 372_000,
            box5MedicareWagesCents: 6_000_000,
            box6MedicareWithheldCents: 87_000,
          },
        ],
        ssa1099s: [
          { box5NetBenefitsCents: 2_000_000, box6FederalTaxWithheldCents: 0, recipient: "primary" },
          { box5NetBenefitsCents: -500_000, box6FederalTaxWithheldCents: 0, recipient: "spouse" },
        ],
      });
      expect(mixedSign.invariants).toEqual([]);
      expect(mixedSign.state.totalTaxCents).toBeGreaterThanOrEqual(0);
    }
  });
});
