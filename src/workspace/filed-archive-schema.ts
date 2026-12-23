import { z } from "zod";
import { TaxYearSchema } from "../tax/core/schemas.js";
import { AuditInputSchema, FiledValuesSchema, PACKET_FORMS } from "../tax/index.js";

const hash = z.string().regex(/^[a-f0-9]{64}$/);

export const FiledArchiveBodySchema = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z_[a-f0-9-]{36}$/),
  archivedAt: z.iso.datetime(),
  taxYear: TaxYearSchema,
  engineBuild: z.string().min(1).max(128),
  input: AuditInputSchema,
  values: FiledValuesSchema,
  packetLines: z.array(
    z.strictObject({ form: z.enum(PACKET_FORMS), line: z.string(), state: z.string().optional(), amountCents: z.int() }),
  ),
  packets: z.partialRecord(z.enum(["packet", "8949", "transfer-sheet"]), hash),
});

export const FiledArchiveSchema = z.strictObject({ body: FiledArchiveBodySchema, checksum: hash });

export const ArchivedFiledReturnSchema = z.union([FiledArchiveSchema, FiledArchiveBodySchema]);

export type FiledArchive = z.infer<typeof FiledArchiveSchema>;
export type ArchivedFiledReturn = z.infer<typeof ArchivedFiledReturnSchema>;
