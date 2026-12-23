import { describe, expect, it } from "vitest";
import { parseNativeTranscription } from "../../src/ai/native-pdf/native-pdf.js";
import {
  anonymizeDisputeKeys,
  COMPATIBLE_SCALAR_KEYS,
  diffNativePages,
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
    arrayKey: "form1099Cs" | "form1099Ltcs";
    base: Record<string, unknown>;
    field: string;
    valueA: string;
    valueB: string;
  }> = [
    {
      name: "1099-C box1DateOfIdentifiableEvent",
      arrayKey: "form1099Cs",
      base: form1099CBase,
      field: "box1DateOfIdentifiableEvent",
      valueA: "2025-03-15",
      valueB: "2025-04-15",
    },
    {
      name: "1099-C box4DebtDescription",
      arrayKey: "form1099Cs",
      base: form1099CBase,
      field: "box4DebtDescription",
      valueA: "Credit card",
      valueB: "Auto loan",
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

  it("accounts for every top-level scalar field across all RECORD_ARRAY_KEYS schemas", () => {
    const explicitIdentityKeys = ["accountLast4", "corrected", "voided"] as const;
    const explicitAllowlist = ["label", "description"] as const;
    const known = new Set<string>([
      ...MONEY_KEYS,
      ...PER_SHARE_MONEY_KEYS,
      ...PARTY_NAME_KEYS,
      ...COMPATIBLE_SCALAR_KEYS,
      ...explicitIdentityKeys,
      ...explicitAllowlist,
    ]);

    const missing: string[] = [];
    for (const arrayKey of RECORD_ARRAY_KEYS) {
      const shape = recordObjectShape(arrayKey);
      for (const [fieldName, fieldSchema] of Object.entries(shape)) {
        const def = unwrapZodDef(fieldSchema);
        if (def?.type === "array" || def?.type === "object") continue;
        if (!known.has(fieldName)) missing.push(`${arrayKey}.${fieldName}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
