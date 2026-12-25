import { describe, expect, it } from "vitest";
import { parseNativeTranscription } from "../../src/ai/native-pdf/native-pdf.js";
import {
  anonymizeDisputeKeys,
  diffNativePages,
  IGNORED_SCALAR_KEYS,
  METADATA_SCALAR_KEYS,
  PARTY_NAME_KEYS,
  patchKeyOfDispute,
  pickAgreedNativeRead,
} from "../../src/ai/native-pdf/native-pdf-diff.js";
import { MONEY_KEYS, PER_SHARE_MONEY_KEYS } from "../../src/ai/native-pdf/native-pdf-money.js";
import { NativePageExtractionSchema, RECORD_ARRAY_KEYS } from "../../src/ai/native-pdf/native-pdf-schema.js";
import { isFields } from "../../src/ai/untrusted.js";
import { runProperty } from "../helpers/property-harness.js";

const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
const issuer = { payerOrEmployerName: "Synthetic Issuer LLC", accountLast4: "4321" };
const k1Base = { ...issuer, k1OrdinaryBusiness: "12500.00" };
const form1099CBase = { ...issuer, box2AmountOfDebtDischarged: "4500.00" };
const form1099LtcBase = { ...issuer, box1GrossLtcBenefits: "9600.00" };

const page = (wire: object) => parseNativeTranscription(JSON.stringify({ ...envelope, ...wire })).page;

function unwrapZodDef(schema: unknown): Record<string, unknown> | undefined {
  let current = schema;
  const seen = new Set<unknown>();
  while (isFields(current) && isFields(current._zod) && isFields(current._zod.def) && !seen.has(current)) {
    seen.add(current);
    const def = current._zod.def;
    if (def.type === "optional" || def.type === "nullable" || def.type === "default") {
      current = def.innerType;
      continue;
    }
    if (def.type === "pipe") {
      current = def.out;
      continue;
    }
    return def;
  }
  return undefined;
}

function recordObjectShape(arrayKey: (typeof RECORD_ARRAY_KEYS)[number]): Record<string, unknown> {
  const arrayDef = unwrapZodDef(NativePageExtractionSchema.shape[arrayKey]);
  expect(arrayDef?.type).toBe("array");
  const elementDef = unwrapZodDef(arrayDef?.element);
  expect(elementDef?.type).toBe("object");
  const shape = elementDef?.shape;
  expect(isFields(shape)).toBe(true);
  return isFields(shape) ? shape : {};
}

describe("Schedule K-1, Form 1099-C, and Form 1099-LTC diff keys", () => {
  const strictCases: Array<{
    name: string;
    arrayKey: "scheduleK1s" | "form1099Cs" | "form1099Ltcs";
    base: Record<string, unknown>;
    field: string;
    valueA: unknown;
    valueB: unknown;
  }> = [
    { name: "K-1 k1Form", arrayKey: "scheduleK1s", base: k1Base, field: "k1Form", valueA: "1065", valueB: "1120S" },
    { name: "K-1 k1FinalK1", arrayKey: "scheduleK1s", base: k1Base, field: "k1FinalK1", valueA: true, valueB: false },
    {
      name: "1099-C box1DateOfIdentifiableEvent",
      arrayKey: "form1099Cs",
      base: form1099CBase,
      field: "box1DateOfIdentifiableEvent",
      valueA: "2025-03-15",
      valueB: "2025-04-15",
    },
    {
      name: "1099-C box5PersonallyLiable",
      arrayKey: "form1099Cs",
      base: form1099CBase,
      field: "box5PersonallyLiable",
      valueA: true,
      valueB: false,
    },
    {
      name: "1099-C box6IdentifiableEventCode",
      arrayKey: "form1099Cs",
      base: form1099CBase,
      field: "box6IdentifiableEventCode",
      valueA: "A",
      valueB: "B",
    },
    { name: "1099-LTC box3PerDiem", arrayKey: "form1099Ltcs", base: form1099LtcBase, field: "box3PerDiem", valueA: true, valueB: false },
    {
      name: "1099-LTC box3ReimbursedAmount",
      arrayKey: "form1099Ltcs",
      base: form1099LtcBase,
      field: "box3ReimbursedAmount",
      valueA: true,
      valueB: false,
    },
    {
      name: "1099-LTC box4QualifiedContract",
      arrayKey: "form1099Ltcs",
      base: form1099LtcBase,
      field: "box4QualifiedContract",
      valueA: true,
      valueB: false,
    },
    {
      name: "1099-LTC box5ChronicallyIll",
      arrayKey: "form1099Ltcs",
      base: form1099LtcBase,
      field: "box5ChronicallyIll",
      valueA: true,
      valueB: false,
    },
    {
      name: "1099-LTC box5TerminallyIll",
      arrayKey: "form1099Ltcs",
      base: form1099LtcBase,
      field: "box5TerminallyIll",
      valueA: true,
      valueB: false,
    },
    {
      name: "1099-LTC dateCertified",
      arrayKey: "form1099Ltcs",
      base: form1099LtcBase,
      field: "dateCertified",
      valueA: "2025-01-10",
      valueB: "2025-02-20",
    },
  ];

  it.each(strictCases)(
    "disputes conflicts and one-sided omissions for $name in both orders",
    ({ arrayKey, base, field, valueA, valueB }) => {
      const withA = page({ [arrayKey]: [{ ...base, [field]: valueA }] });
      const withB = page({ [arrayKey]: [{ ...base, [field]: valueB }] });
      const omitted = page({ [arrayKey]: [base] });
      const expected = [`${arrayKey} (printed fields)`];

      expect(diffNativePages(withA, withB)).toEqual(expected);
      expect(diffNativePages(withB, withA)).toEqual(expected);
      expect(diffNativePages(withA, omitted)).toEqual(expected);
      expect(diffNativePages(omitted, withA)).toEqual(expected);
      expect(diffNativePages(withB, omitted)).toEqual(expected);
      expect(diffNativePages(omitted, withB)).toEqual(expected);
      expect(diffNativePages(withA, withA)).toEqual([]);
      expect(diffNativePages(withB, withB)).toEqual([]);

      expect(patchKeyOfDispute(expected[0]!)).toBe(arrayKey);
      expect(anonymizeDisputeKeys(expected)).toEqual([`${arrayKey}.fields`]);
      expect(anonymizeDisputeKeys(expected)).not.toContain("other");
    },
  );

  const metadataCases: Array<{
    name: string;
    arrayKey: "form1099Cs";
    base: Record<string, unknown>;
    field: string;
    valueA: string;
    valueB: string;
  }> = [
    {
      name: "1099-C box4DebtDescription",
      arrayKey: "form1099Cs",
      base: form1099CBase,
      field: "box4DebtDescription",
      valueA: "Credit card",
      valueB: "Auto loan",
    },
  ];

  it.each(metadataCases)(
    "disputes conflicts and preserves richer one-sided reads for $name",
    ({ arrayKey, base, field, valueA, valueB }) => {
      const withA = page({ [arrayKey]: [{ ...base, [field]: valueA }] });
      const withB = page({ [arrayKey]: [{ ...base, [field]: valueB }] });
      const omitted = page({ [arrayKey]: [base] });
      const expected = [`${arrayKey} (printed fields)`];

      expect(diffNativePages(withA, withB)).toEqual(expected);
      expect(diffNativePages(withB, withA)).toEqual(expected);
      expect(patchKeyOfDispute(expected[0]!)).toBe(arrayKey);
      expect(anonymizeDisputeKeys(expected)).toEqual([`${arrayKey}.fields`]);

      expect(diffNativePages(withA, omitted)).toEqual([]);
      expect(diffNativePages(omitted, withA)).toEqual([]);
      const pickedAB = pickAgreedNativeRead(withA, omitted).page[arrayKey]?.[0];
      const pickedBA = pickAgreedNativeRead(omitted, withA).page[arrayKey]?.[0];
      expect(Reflect.get(pickedAB ?? {}, field)).toBe(valueA);
      expect(Reflect.get(pickedBA ?? {}, field)).toBe(valueA);
    },
  );

  it("matches an independent oracle for K-1, 1099-C, and 1099-LTC classification symmetry", () => {
    const k1Forms: ReadonlyArray<string | undefined> = [undefined, "1065", "1120S", "1041"];
    const flags: ReadonlyArray<boolean | undefined> = [undefined, false, true];
    const eventCodes: ReadonlyArray<string | undefined> = [undefined, "A", "B", "G"];
    const descriptions: ReadonlyArray<string | undefined> = [undefined, "Credit card", "Auto loan"];

    runProperty({
      name: "k1-1099c-1099ltc-classification-symmetry",
      runs: 80,
      baseSeed: 0x3100_0001,
      generate: (rng) => ({
        k1FormA: rng.pick(k1Forms),
        k1FormB: rng.pick(k1Forms),
        finalA: rng.pick(flags),
        finalB: rng.pick(flags),
        codeA: rng.pick(eventCodes),
        codeB: rng.pick(eventCodes),
        descA: rng.pick(descriptions),
        descB: rng.pick(descriptions),
        illA: rng.pick(flags),
        illB: rng.pick(flags),
      }),
      check: ({ k1FormA, k1FormB, finalA, finalB, codeA, codeB, descA, descB, illA, illB }) => {
        const k1A = page({
          scheduleK1s: [
            { ...k1Base, ...(k1FormA === undefined ? {} : { k1Form: k1FormA }), ...(finalA === undefined ? {} : { k1FinalK1: finalA }) },
          ],
        });
        const k1B = page({
          scheduleK1s: [
            { ...k1Base, ...(k1FormB === undefined ? {} : { k1Form: k1FormB }), ...(finalB === undefined ? {} : { k1FinalK1: finalB }) },
          ],
        });
        const k1Expected = k1FormA !== k1FormB || finalA !== finalB ? ["scheduleK1s (printed fields)"] : [];
        expect(diffNativePages(k1A, k1B)).toEqual(k1Expected);
        expect(diffNativePages(k1B, k1A)).toEqual(k1Expected);

        const cA = page({
          form1099Cs: [
            {
              ...form1099CBase,
              ...(codeA === undefined ? {} : { box6IdentifiableEventCode: codeA }),
              ...(descA === undefined ? {} : { box4DebtDescription: descA }),
            },
          ],
        });
        const cB = page({
          form1099Cs: [
            {
              ...form1099CBase,
              ...(codeB === undefined ? {} : { box6IdentifiableEventCode: codeB }),
              ...(descB === undefined ? {} : { box4DebtDescription: descB }),
            },
          ],
        });
        const descConflict = descA !== undefined && descB !== undefined && descA !== descB;
        const cExpected = codeA !== codeB || descConflict ? ["form1099Cs (printed fields)"] : [];
        expect(diffNativePages(cA, cB)).toEqual(cExpected);
        expect(diffNativePages(cB, cA)).toEqual(cExpected);

        const ltcA = page({ form1099Ltcs: [{ ...form1099LtcBase, ...(illA === undefined ? {} : { box5TerminallyIll: illA }) }] });
        const ltcB = page({ form1099Ltcs: [{ ...form1099LtcBase, ...(illB === undefined ? {} : { box5TerminallyIll: illB }) }] });
        const ltcExpected = illA !== illB ? ["form1099Ltcs (printed fields)"] : [];
        expect(diffNativePages(ltcA, ltcB)).toEqual(ltcExpected);
        expect(diffNativePages(ltcB, ltcA)).toEqual(ltcExpected);
      },
    });
  });
});

describe("native PDF diff exhaustiveness guards", () => {
  it("routes every RECORD_ARRAY_KEYS entry through patchKeyOfDispute and anonymizeDisputeKeys", () => {
    const suffixes: ReadonlyArray<readonly [string, string]> = [
      [" (record count)", ".count"],
      [" (printed amounts)", ".amounts"],
      [" (printed fields)", ".fields"],
      [".accountLast4", ".accountLast4"],
    ];
    for (const key of RECORD_ARRAY_KEYS) {
      for (const [suffix, anonymized] of suffixes) {
        const dispute = `${key}${suffix}`;
        expect(patchKeyOfDispute(dispute)).toBe(key);
        const anonymizedKeys = anonymizeDisputeKeys([dispute]);
        expect(anonymizedKeys).toEqual([`${key}${anonymized}`]);
        expect(anonymizedKeys).not.toContain("other");
      }
    }

    expect(patchKeyOfDispute("priorYearForm1040 (printed amounts)")).toBe("priorYearForm1040");
    expect(anonymizeDisputeKeys(["priorYearForm1040 (printed fields)"])).toEqual(["priorYearForm1040.fields"]);
    expect(patchKeyOfDispute("taxYear")).toBe("taxYear");
    expect(anonymizeDisputeKeys(["taxYear"])).toEqual(["taxYear"]);
    expect(patchKeyOfDispute("legibility")).toBeUndefined();
    expect(anonymizeDisputeKeys(["legibility"])).toEqual(["legibility"]);
    expect(patchKeyOfDispute("unknownForm (printed amounts)")).toBeUndefined();
    expect(anonymizeDisputeKeys(["unknownForm (printed amounts)"])).toEqual(["other"]);
  });

  it("classifies every top-level scalar and nested object and defaults unallowlisted fields to strict consensus", () => {
    const schemaScalars = new Set<string>();
    const nestedObjects: string[] = [];
    const nonStrictScalars = new Set<string>([
      ...MONEY_KEYS,
      ...PER_SHARE_MONEY_KEYS,
      ...PARTY_NAME_KEYS,
      ...METADATA_SCALAR_KEYS,
      ...IGNORED_SCALAR_KEYS,
      "accountLast4",
    ]);

    for (const arrayKey of RECORD_ARRAY_KEYS) {
      const shape = recordObjectShape(arrayKey);
      for (const [fieldName, fieldSchema] of Object.entries(shape)) {
        const def = unwrapZodDef(fieldSchema);
        if (def?.type === "array") continue;
        if (def?.type === "object") {
          nestedObjects.push(`${arrayKey}.${fieldName}`);
          continue;
        }
        schemaScalars.add(fieldName);
      }
    }

    expect(nestedObjects).toEqual(["w2s.box13"]);

    for (const allowlisted of [...METADATA_SCALAR_KEYS, ...IGNORED_SCALAR_KEYS, ...PARTY_NAME_KEYS]) {
      expect(schemaScalars.has(allowlisted)).toBe(true);
    }

    const buckets: ReadonlyArray<readonly string[]> = [
      MONEY_KEYS,
      PER_SHARE_MONEY_KEYS,
      PARTY_NAME_KEYS,
      METADATA_SCALAR_KEYS,
      IGNORED_SCALAR_KEYS,
      ["accountLast4"],
    ];
    const seen = new Set<string>();
    for (const bucket of buckets) {
      for (const key of bucket) {
        expect(seen.has(key)).toBe(false);
        seen.add(key);
      }
    }

    const strictByDefault = [...schemaScalars].filter((field) => !nonStrictScalars.has(field));
    for (const requiredStrict of [
      "voided",
      "corrected",
      "sharesTransferred",
      "quantity",
      "coverageStartDate",
      "coverageEndDate",
      "box1DateOfIdentifiableEvent",
      "dateCertified",
      "box2DateWon",
      "isPersonalOrNonBusiness",
      "box8AtLeastHalfTime",
      "box9GraduateStudent",
      "box7NextYearAcademicPeriod",
      "box7IraSepSimple",
      "box2bTotalDistribution",
      "box3RefundTaxYear",
      "state",
      "k1Form",
      "k1FinalK1",
    ]) {
      expect(strictByDefault).toContain(requiredStrict);
    }

    const base = page({ form1099Ks: [{ ...issuer, box1aGrossAmount: "1500.00" }] });
    for (const [field, value] of [
      ["hypotheticalTaxFlag", true],
      ["hypotheticalTaxCode", "X"],
      ["hypotheticalTaxYear", 2026],
      ["hypotheticalNestedFlags", { electOut: true }],
    ] as const) {
      const withExtra = { ...base, form1099Ks: [{ ...base.form1099Ks![0]!, [field]: value }] };
      expect(diffNativePages(withExtra, base)).toEqual(["form1099Ks (printed fields)"]);
      expect(diffNativePages(base, withExtra)).toEqual(["form1099Ks (printed fields)"]);
      expect(diffNativePages(withExtra, withExtra)).toEqual([]);
    }
  });

  it("disputes one-sided tax scalars and dates symmetrically across forms and nested box13", () => {
    const cases: ReadonlyArray<{
      arrayKey:
        | "form1099Ks"
        | "form1098Ts"
        | "form1099Rs"
        | "form1099Gs"
        | "formW2Gs"
        | "w2s"
        | "form3921s"
        | "form3922s"
        | "capitalLots"
        | "form1095As";
      base: Record<string, unknown>;
      extra: Record<string, unknown>;
    }> = [
      { arrayKey: "form1099Ks", base: { ...issuer, box1aGrossAmount: "2000.00" }, extra: { isPersonalOrNonBusiness: true } },
      { arrayKey: "form1099Ks", base: { ...issuer, box1aGrossAmount: "2000.00" }, extra: { state: "CA" } },
      { arrayKey: "formW2Gs", base: { ...issuer, box1GrossWinnings: "2000.00" }, extra: { state: "NV" } },
      { arrayKey: "formW2Gs", base: { ...issuer, box1GrossWinnings: "2000.00" }, extra: { box2DateWon: "2025-07-04" } },
      { arrayKey: "form1098Ts", base: { ...issuer, box1PaymentsReceived: "4500.00" }, extra: { box7NextYearAcademicPeriod: true } },
      { arrayKey: "form1098Ts", base: { ...issuer, box1PaymentsReceived: "4500.00" }, extra: { box8AtLeastHalfTime: true } },
      { arrayKey: "form1098Ts", base: { ...issuer, box1PaymentsReceived: "4500.00" }, extra: { box9GraduateStudent: true } },
      { arrayKey: "form1099Rs", base: { ...issuer, box1GrossDistribution: "3000.00" }, extra: { box7IraSepSimple: true } },
      { arrayKey: "form1099Rs", base: { ...issuer, box1GrossDistribution: "3000.00" }, extra: { box2bTotalDistribution: true } },
      { arrayKey: "form1099Gs", base: { ...issuer, box2StateLocalRefund: "900.00" }, extra: { box3RefundTaxYear: 2024 } },
      {
        arrayKey: "form3921s",
        base: { ...issuer, exercisePricePerShare: "5.00", fmvPerShareAtExercise: "15.00" },
        extra: { sharesTransferred: "100" },
      },
      {
        arrayKey: "form3922s",
        base: { ...issuer, purchasePricePerShare: "8.50", fmvAtPurchase: "10.00" },
        extra: { sharesTransferred: "50" },
      },
      {
        arrayKey: "capitalLots",
        base: { ...issuer, source: "1099-b", term: "short", proceeds: "1000.00", basis: "1200.00" },
        extra: { quantity: "10" },
      },
      { arrayKey: "form1095As", base: { ...issuer, annualEnrollmentPremium: "6000.00" }, extra: { coverageStartDate: "2025-01-01" } },
      { arrayKey: "form1095As", base: { ...issuer, annualEnrollmentPremium: "6000.00" }, extra: { coverageEndDate: "2025-12-31" } },
      { arrayKey: "w2s", base: { ...issuer, box1Wages: "50000.00" }, extra: { box13: { statutoryEmployee: true } } },
      { arrayKey: "w2s", base: { ...issuer, box1Wages: "50000.00" }, extra: { box13: { thirdPartySickPay: true } } },
      { arrayKey: "w2s", base: { ...issuer, box1Wages: "50000.00" }, extra: { box13: { retirementPlan: true } } },
    ];

    for (const { arrayKey, base, extra } of cases) {
      const withFlag = page({ [arrayKey]: [{ ...base, ...extra }] });
      const omitted = page({ [arrayKey]: [base] });
      const expected = [`${arrayKey} (printed fields)`];
      expect(diffNativePages(withFlag, omitted)).toEqual(expected);
      expect(diffNativePages(omitted, withFlag)).toEqual(expected);
      expect(diffNativePages(withFlag, withFlag)).toEqual([]);
      expect(anonymizeDisputeKeys(expected)).toEqual([`${arrayKey}.fields`]);
    }
  });

  it("merges allowlisted non-tax metadata when one read omits it and disputes conflicts", () => {
    const metadataMerges: ReadonlyArray<{
      arrayKey: "scheduleK1s" | "form1099Ks" | "form1095As" | "formW2Gs";
      base: Record<string, unknown>;
      field: string;
      valueA: string;
      valueB: string;
    }> = [
      { arrayKey: "scheduleK1s", base: k1Base, field: "ein", valueA: "12-3456789", valueB: "98-7654321" },
      { arrayKey: "form1099Ks", base: { ...issuer, box1aGrossAmount: "2000.00" }, field: "copyLabel", valueA: "Copy B", valueB: "Copy 2" },
      {
        arrayKey: "form1095As",
        base: { ...issuer, annualEnrollmentPremium: "6000.00" },
        field: "marketplaceIdentifier",
        valueA: "CA",
        valueB: "NY",
      },
      {
        arrayKey: "form1095As",
        base: { ...issuer, annualEnrollmentPremium: "6000.00" },
        field: "policyNumber",
        valueA: "POL-100",
        valueB: "POL-200",
      },
      {
        arrayKey: "formW2Gs",
        base: { ...issuer, box1GrossWinnings: "2000.00" },
        field: "box5Transaction",
        valueA: "Slot machine",
        valueB: "Poker",
      },
    ];

    for (const { arrayKey, base, field, valueA, valueB } of metadataMerges) {
      const withA = page({ [arrayKey]: [{ ...base, [field]: valueA }] });
      const withB = page({ [arrayKey]: [{ ...base, [field]: valueB }] });
      const omitted = page({ [arrayKey]: [base] });
      expect(diffNativePages(withA, omitted)).toEqual([]);
      expect(diffNativePages(omitted, withA)).toEqual([]);
      expect(Reflect.get(pickAgreedNativeRead(withA, omitted).page[arrayKey]?.[0] ?? {}, field)).toBe(valueA);
      expect(Reflect.get(pickAgreedNativeRead(omitted, withA).page[arrayKey]?.[0] ?? {}, field)).toBe(valueA);
      expect(diffNativePages(withA, withB)).toEqual([`${arrayKey} (printed fields)`]);
      expect(diffNativePages(withB, withA)).toEqual([`${arrayKey} (printed fields)`]);
    }
  });

  it("preserves nested array row signatures while matching reordered multi-row tax fields", () => {
    const kBase = { ...issuer, box1aGrossAmount: "2000.00" };
    const kNestedA = page({ form1099Ks: [{ ...kBase, states: [{ state: "CA", stateTaxWithheld: "100.00" }] }] });
    const kNestedB = page({ form1099Ks: [{ ...kBase, states: [{ state: "NY", stateTaxWithheld: "100.00" }] }] });
    expect(diffNativePages(kNestedA, kNestedB)).toEqual(["form1099Ks (printed amounts)"]);

    const ptcA = page({
      form1095As: [{ ...issuer, months: [{ month: 1, enrollmentPremium: "500.00", slcsp: "450.00", aptc: "200.00" }] }],
    });
    const ptcB = page({
      form1095As: [{ ...issuer, months: [{ month: 2, enrollmentPremium: "500.00", slcsp: "450.00", aptc: "200.00" }] }],
    });
    expect(diffNativePages(ptcA, ptcB)).toEqual(["form1095As (printed amounts)"]);

    const rowCA = { ...kBase, state: "CA", isPersonalOrNonBusiness: true };
    const rowNY = { ...kBase, state: "NY", isPersonalOrNonBusiness: false };
    expect(diffNativePages(page({ form1099Ks: [rowCA, rowNY] }), page({ form1099Ks: [rowNY, rowCA] }))).toEqual([]);
    expect(diffNativePages(page({ form1099Ks: [rowCA, rowNY] }), page({ form1099Ks: [rowNY, { ...kBase, state: "CA" }] }))).toEqual([
      "form1099Ks (printed fields)",
    ]);
  });

  it("matches an independent oracle for W-2 box13 strict consensus across all flag combinations", () => {
    const tri: ReadonlyArray<boolean | undefined> = [undefined, false, true];
    runProperty({
      name: "w2-box13-strict-consensus",
      runs: 80,
      baseSeed: 0x3100_00b1,
      generate: (rng) => ({
        sA: rng.pick(tri),
        sB: rng.pick(tri),
        rA: rng.pick(tri),
        rB: rng.pick(tri),
        tA: rng.pick(tri),
        tB: rng.pick(tri),
      }),
      check: ({ sA, sB, rA, rB, tA, tB }) => {
        const makeBox13 = (s: boolean | undefined, r: boolean | undefined, t: boolean | undefined) => {
          const out: Record<string, boolean> = {};
          if (s !== undefined) out.statutoryEmployee = s;
          if (r !== undefined) out.retirementPlan = r;
          if (t !== undefined) out.thirdPartySickPay = t;
          return Object.keys(out).length ? { box13: out } : {};
        };
        const a = page({ w2s: [{ ...issuer, box1Wages: "50000.00", ...makeBox13(sA, rA, tA) }] });
        const b = page({ w2s: [{ ...issuer, box1Wages: "50000.00", ...makeBox13(sB, rB, tB) }] });
        const expected = sA !== sB || rA !== rB || tA !== tB ? ["w2s (printed fields)"] : [];
        expect(diffNativePages(a, b)).toEqual(expected);
        expect(diffNativePages(b, a)).toEqual(expected);
      },
    });
  });
});
