import { RECORD_KINDS, type RecordKind } from "../../src/pipeline/return-merge.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { ALT_CENTS, BASE_CENTS, type Kind } from "./conservation-types.js";

export type CrossBatchSupersessionMode = "supersedes" | "conflict_keeps_existing" | "overlap_adds" | "distinct_append" | "informational";

export interface ConservationKindSpec {
  kind: Kind;
  displayName: string;
  recordKind?: RecordKind;
  schemaFields: readonly (keyof TaxReturnInput)[];
  supportsStructuredTxf: boolean;
  crossBatchSupersession: CrossBatchSupersessionMode;
  defaultAmountCents: number;
  altAmountCents: number;
  hasGenerator: true;
  hasOracle: true;
}

export const CONSERVATION_REGISTRY: Record<Kind, ConservationKindSpec> = {
  w2: {
    kind: "w2",
    displayName: "W-2",
    recordKind: "w2s",
    schemaFields: ["w2s"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: BASE_CENTS,
    altAmountCents: ALT_CENTS,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_int": {
    kind: "1099_int",
    displayName: "1099-INT",
    recordKind: "form1099Ints",
    schemaFields: ["form1099Ints"],
    supportsStructuredTxf: true,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: BASE_CENTS,
    altAmountCents: ALT_CENTS,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_div": {
    kind: "1099_div",
    displayName: "1099-DIV",
    recordKind: "form1099Divs",
    schemaFields: ["form1099Divs"],
    supportsStructuredTxf: true,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: BASE_CENTS,
    altAmountCents: ALT_CENTS,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_b": {
    kind: "1099_b",
    displayName: "1099-B",
    recordKind: "capitalLots",
    schemaFields: ["capitalLots"],
    supportsStructuredTxf: true,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: BASE_CENTS,
    altAmountCents: ALT_CENTS,
    hasGenerator: true,
    hasOracle: true,
  },
  crypto: {
    kind: "crypto",
    displayName: "1099-DA",
    recordKind: "capitalLots",
    schemaFields: ["capitalLots"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 1_400_050,
    altAmountCents: 1_600_050,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_r": {
    kind: "1099_r",
    displayName: "1099-R",
    recordKind: "form1099Rs",
    schemaFields: ["form1099Rs"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: BASE_CENTS,
    altAmountCents: ALT_CENTS,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_nec": {
    kind: "1099_nec",
    displayName: "1099-NEC",
    recordKind: "form1099Necs",
    schemaFields: ["form1099Necs"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: BASE_CENTS,
    altAmountCents: ALT_CENTS,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_misc": {
    kind: "1099_misc",
    displayName: "1099-MISC",
    recordKind: "form1099Miscs",
    schemaFields: ["form1099Miscs"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: BASE_CENTS,
    altAmountCents: ALT_CENTS,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_g": {
    kind: "1099_g",
    displayName: "1099-G",
    recordKind: "form1099Gs",
    schemaFields: ["form1099Gs"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 1_200_000,
    altAmountCents: 1_500_000,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_k": {
    kind: "1099_k",
    displayName: "1099-K",
    recordKind: "form1099Ks",
    schemaFields: ["form1099Ks"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 2_500_000,
    altAmountCents: 3_000_000,
    hasGenerator: true,
    hasOracle: true,
  },
  w2_g: {
    kind: "w2_g",
    displayName: "W-2G",
    recordKind: "formW2Gs",
    schemaFields: ["formW2Gs"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 600_000,
    altAmountCents: 800_000,
    hasGenerator: true,
    hasOracle: true,
  },
  form_1098e: {
    kind: "form_1098e",
    displayName: "Form 1098-E",
    recordKind: "form1098Es",
    schemaFields: ["form1098Es"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 120_000,
    altAmountCents: 180_000,
    hasGenerator: true,
    hasOracle: true,
  },
  form_1098: {
    kind: "form_1098",
    displayName: "Form 1098",
    recordKind: "form1098s",
    schemaFields: ["form1098s", "scheduleA"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 1_400_050,
    altAmountCents: 1_600_050,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_q": {
    kind: "1099_q",
    displayName: "1099-Q",
    recordKind: "form1099Qs",
    schemaFields: ["form1099Qs"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 500_000,
    altAmountCents: 650_000,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_sa": {
    kind: "1099_sa",
    displayName: "1099-SA",
    recordKind: "form1099SAs",
    schemaFields: ["form1099SAs"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 350_000,
    altAmountCents: 450_000,
    hasGenerator: true,
    hasOracle: true,
  },
  ssa_1099: {
    kind: "ssa_1099",
    displayName: "SSA-1099",
    recordKind: "ssa1099s",
    schemaFields: ["ssa1099s"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 2_400_000,
    altAmountCents: 2_800_000,
    hasGenerator: true,
    hasOracle: true,
  },
  form_3921: {
    kind: "form_3921",
    displayName: "Form 3921",
    schemaFields: ["isoExercises", "isoBargainElementCents"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "distinct_append",
    defaultAmountCents: 200,
    altAmountCents: 250,
    hasGenerator: true,
    hasOracle: true,
  },
  form_3922: {
    kind: "form_3922",
    displayName: "Form 3922",
    schemaFields: [],
    supportsStructuredTxf: false,
    crossBatchSupersession: "informational",
    defaultAmountCents: 50,
    altAmountCents: 75,
    hasGenerator: true,
    hasOracle: true,
  },
  schedule_k1: {
    kind: "schedule_k1",
    displayName: "Schedule K-1",
    schemaFields: ["scheduleK1s"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 1_800_000,
    altAmountCents: 2_200_000,
    hasGenerator: true,
    hasOracle: true,
  },
  form_1098t: {
    kind: "form_1098t",
    displayName: "Form 1098-T",
    schemaFields: ["form8863"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "conflict_keeps_existing",
    defaultAmountCents: 400_000,
    altAmountCents: 500_000,
    hasGenerator: true,
    hasOracle: true,
  },
  form_1095a: {
    kind: "form_1095a",
    displayName: "Form 1095-A",
    schemaFields: ["form1095As", "form8962"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 60_000,
    altAmountCents: 75_000,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_ltc": {
    kind: "1099_ltc",
    displayName: "1099-LTC",
    schemaFields: ["form1099Ltcs", "acceleratedDeathBenefits"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 900_000,
    altAmountCents: 1_100_000,
    hasGenerator: true,
    hasOracle: true,
  },
  "1099_c": {
    kind: "1099_c",
    displayName: "1099-C",
    schemaFields: ["form1099Cs", "form982"],
    supportsStructuredTxf: false,
    crossBatchSupersession: "supersedes",
    defaultAmountCents: 700_000,
    altAmountCents: 850_000,
    hasGenerator: true,
    hasOracle: true,
  },
};

export const ALL_CONSERVATION_KINDS: readonly Kind[] = Object.values(CONSERVATION_REGISTRY).map((spec) => spec.kind);

export const SPECIAL_FORM_SCHEMA_FIELDS = [
  "scheduleK1s",
  "form8863",
  "form1095As",
  "form8962",
  "form1099Ltcs",
  "acceleratedDeathBenefits",
  "form1099Cs",
  "form982",
  "isoExercises",
] as const;

const MANUAL_ONLY_SCHEMA_FORM_FIELDS: ReadonlySet<string> = new Set([
  "form2106",
  "form2210",
  "form2555",
  "form3903",
  "form4137",
  "form4562",
  "form4684",
  "form4797Section1231GainCents",
  "form5329",
  "form5695",
  "form6252",
  "form6781",
  "form8396",
  "form8582MagiAdjustments",
  "form8606",
  "form8615",
  "form8815",
  "form8824",
  "form8919",
  "form8958",
]);

const SCHEMA_FORM_FIELD_RE = /^(?:w2|form(?:\d|W2)|ssa\d|scheduleK1|capitalLots|isoExercises|acceleratedDeathBenefits)/i;

export interface ExhaustivenessCheckOptions {
  recordKinds?: readonly string[];
  schemaShape?: Readonly<Record<string, unknown>>;
  specialFormFields?: readonly string[];
}

export function assertConservationRegistryExhaustive(options: ExhaustivenessCheckOptions = {}): void {
  const recordKinds = options.recordKinds ?? RECORD_KINDS;
  const schemaShape = options.schemaShape ?? TaxReturnInputSchema.shape;
  const specialFormFields = options.specialFormFields ?? SPECIAL_FORM_SCHEMA_FIELDS;
  const specs = Object.values(CONSERVATION_REGISTRY);
  if (specs.length !== 23) {
    throw new Error(`exhaustiveness: expected 23 registered conservation form families, found ${specs.length}`);
  }
  const coveredRecordKinds = new Set<string>();
  const coveredSchemaFields = new Set<string>();
  for (const spec of specs) {
    if (!spec.hasGenerator || !spec.hasOracle) {
      throw new Error(`exhaustiveness: conservation kind ${spec.kind} lacks an active generator or oracle`);
    }
    if (spec.recordKind) coveredRecordKinds.add(spec.recordKind);
    for (const field of spec.schemaFields) {
      if (!(field in schemaShape)) {
        throw new Error(`exhaustiveness: conservation kind ${spec.kind} maps to missing TaxReturnInputSchema field ${field}`);
      }
      coveredSchemaFields.add(field);
    }
  }
  for (const recordKind of recordKinds) {
    if (!coveredRecordKinds.has(recordKind)) {
      throw new Error(`exhaustiveness: unmapped RECORD_KINDS entry "${recordKind}" in conservation registry`);
    }
  }
  for (const field of specialFormFields) {
    if (!(field in schemaShape)) {
      throw new Error(`exhaustiveness: special form field "${field}" missing from TaxReturnInputSchema`);
    }
    if (!coveredSchemaFields.has(field)) {
      throw new Error(`exhaustiveness: unmapped special form field "${field}" in conservation registry`);
    }
  }
  for (const key of Object.keys(schemaShape)) {
    if (!SCHEMA_FORM_FIELD_RE.test(key)) continue;
    if (!coveredSchemaFields.has(key) && !MANUAL_ONLY_SCHEMA_FORM_FIELDS.has(key)) {
      throw new Error(`exhaustiveness: unmapped TaxReturnInputSchema form field "${key}" in conservation registry`);
    }
  }
}
