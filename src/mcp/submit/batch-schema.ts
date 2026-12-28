import { z } from "zod";

export const ID = /^taxharness-pdf-v1:([1-9]\d{0,2}):[a-f0-9]{64}$/;
export const TOKEN_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const WORKSPACE_DRAFT_CONFLICT = "Provide either draft or workspace, not both.";
export const EXPECTED_REVISION_WORKSPACE_REQUIRED = "expectedRevision requires workspace.";

const token = z.uuid();
const ownerNames = z.union([z.string().max(8192), z.array(z.string())]).optional();
const OWNER_NAMES_SCHEMA = {
  oneOf: [
    { type: "string", maxLength: 8192 },
    { type: "array", items: { type: "string" } },
  ],
};
export const control = z
  .discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("start"),
      documentId: z.string().regex(ID),
      taxYear: z.int().optional(),
      filingStatus: z.enum(["single", "mfj", "hoh", "mfs"]).optional(),
      state: z.string().max(4).optional(),
      primaryNames: ownerNames,
      spouseNames: ownerNames,
      workspace: z.string().trim().min(1).optional(),
      expectedRevision: z.int().min(1).optional(),
      draft: z.record(z.string(), z.unknown()).optional(),
      includeInput: z.boolean().optional(),
    }),
    z.strictObject({ action: z.literal("append"), token, documents: z.array(z.record(z.string(), z.unknown())).min(1).max(5) }),
    z.strictObject({ action: z.literal("finalize"), token, expectedRevision: z.int().min(1).optional() }),
    z.strictObject({ action: z.literal("read"), token, offset: z.int().nonnegative().optional() }),
    z.strictObject({ action: z.literal("discard"), token }),
  ])
  .refine((value) => value.action !== "start" || !(value.workspace !== undefined && value.draft !== undefined), {
    message: WORKSPACE_DRAFT_CONFLICT,
  })
  .refine((value) => value.action !== "start" || !(value.expectedRevision !== undefined && value.workspace === undefined), {
    message: EXPECTED_REVISION_WORKSPACE_REQUIRED,
  });

export const SUBMIT_BATCH_SCHEMA = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["start", "append", "finalize", "read", "discard"] },
    documentId: { type: "string" },
    token: { type: "string" },
    documents: { type: "array", minItems: 1, maxItems: 5 },
    offset: { type: "integer", minimum: 0 },
    taxYear: { type: "integer" },
    filingStatus: { type: "string", enum: ["single", "mfj", "hoh", "mfs"] },
    state: { type: "string", maxLength: 4 },
    primaryNames: OWNER_NAMES_SCHEMA,
    spouseNames: OWNER_NAMES_SCHEMA,
    workspace: { type: "string" },
    expectedRevision: { type: "integer" },
    draft: { type: "object" },
    includeInput: { type: "boolean" },
  },
  required: ["action"],
  additionalProperties: false,
};
