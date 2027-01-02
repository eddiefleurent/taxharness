import type { z } from "zod";
import {
  CapitalLotSchema,
  Form1098ESchema,
  Form1098Schema,
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  Form1099SaSchema,
  FormSSA1099Schema,
  FormW2GSchema,
  W2Schema,
} from "../tax/core/schemas.js";
import { Form1099QSchema } from "../tax/core/schemas-forms.js";
import {
  form1098EDedupKey,
  form1098ETwinKey,
  form1098RecordKey,
  form1099DivDedupKey,
  form1099DivTwinKey,
  form1099GDedupKey,
  form1099IntDedupKey,
  form1099IntTwinKey,
  form1099KDedupKey,
  form1099MiscDedupKey,
  form1099NecDedupKey,
  form1099QDedupKey,
  form1099QTwinKey,
  form1099RDedupKey,
  form1099RTwinKey,
  form1099SaDedupKey,
  formSsa1099DedupKey,
  formSsa1099TwinKey,
  formW2GDedupKey,
  structuredLotKey,
  w2DedupKey,
} from "./dedupe.js";
import type { OwnerlessMatchConfig } from "./dedupe-record-owner.js";
import { withCorrectedDedupKey } from "./draft-lifecycle-merge.js";

export const RECORD_KINDS = [
  "w2s",
  "form1099Ints",
  "form1099Divs",
  "form1099Rs",
  "form1099Necs",
  "form1099Miscs",
  "capitalLots",
  "form1099Gs",
  "form1099Ks",
  "formW2Gs",
  "form1098Es",
  "form1098s",
  "form1099Qs",
  "form1099SAs",
  "ssa1099s",
] as const;

export type RecordKind = (typeof RECORD_KINDS)[number];

export function keyed<S extends z.ZodType>(schema: S, key: (record: z.output<S>) => string): (record: unknown) => string {
  return (record) => {
    const parsed = schema.safeParse(record);
    if (!parsed.success) return JSON.stringify(["unparsed", record]);
    try {
      return key(parsed.data);
    } catch {
      return JSON.stringify(["unkeyed", record]);
    }
  };
}

export const RECORD_KEYS: Record<RecordKind, (record: unknown) => string> = {
  w2s: withCorrectedDedupKey(keyed(W2Schema, (record) => w2DedupKey(record.ownerUncertain ? { ...record, owner: "primary" } : record))),
  form1099Ints: withCorrectedDedupKey(keyed(Form1099IntSchema, form1099IntDedupKey)),
  form1099Divs: withCorrectedDedupKey(keyed(Form1099DivSchema, form1099DivDedupKey)),
  form1099Rs: withCorrectedDedupKey(keyed(Form1099RSchema, form1099RDedupKey)),
  form1099Necs: withCorrectedDedupKey(keyed(Form1099NecSchema, form1099NecDedupKey)),
  form1099Miscs: withCorrectedDedupKey(keyed(Form1099MiscSchema, form1099MiscDedupKey)),
  capitalLots: withCorrectedDedupKey(keyed(CapitalLotSchema, structuredLotKey)),
  form1099Gs: withCorrectedDedupKey(keyed(Form1099GSchema, form1099GDedupKey)),
  form1099Ks: withCorrectedDedupKey(keyed(Form1099KSchema, form1099KDedupKey)),
  formW2Gs: withCorrectedDedupKey(keyed(FormW2GSchema, formW2GDedupKey)),
  form1098Es: withCorrectedDedupKey(keyed(Form1098ESchema, form1098EDedupKey)),
  form1099Qs: withCorrectedDedupKey(keyed(Form1099QSchema, form1099QDedupKey)),
  form1099SAs: withCorrectedDedupKey(keyed(Form1099SaSchema, form1099SaDedupKey)),
  ssa1099s: withCorrectedDedupKey(keyed(FormSSA1099Schema, formSsa1099DedupKey)),
  form1098s: keyed(Form1098Schema, form1098RecordKey),
};

export const OWNERLESS_MATCH_CONFIGS: Partial<Record<RecordKind, OwnerlessMatchConfig<unknown>>> = {
  form1099Ints: { twinKeyOf: withCorrectedDedupKey(keyed(Form1099IntSchema, form1099IntTwinKey)), ownerField: "owner" },
  form1099Divs: { twinKeyOf: withCorrectedDedupKey(keyed(Form1099DivSchema, form1099DivTwinKey)), ownerField: "owner" },
  form1099Rs: { twinKeyOf: withCorrectedDedupKey(keyed(Form1099RSchema, form1099RTwinKey)), ownerField: "owner" },
  form1099Qs: { twinKeyOf: withCorrectedDedupKey(keyed(Form1099QSchema, form1099QTwinKey)), ownerField: "owner" },
  form1098Es: { twinKeyOf: withCorrectedDedupKey(keyed(Form1098ESchema, form1098ETwinKey)), ownerField: "owner" },
  ssa1099s: { twinKeyOf: withCorrectedDedupKey(keyed(FormSSA1099Schema, formSsa1099TwinKey)), ownerField: "recipient" },
};
