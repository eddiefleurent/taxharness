import { z } from "zod";
import { type Box12Entry, Box12EntrySchema } from "../tax/core/schemas.js";

export const ExtractedBox12Schema = z
  .array(Box12EntrySchema)
  .nullable()
  .optional()
  .transform((v): Box12Entry[] | null => (v === undefined ? null : v));
