import { z } from "zod";
import { falseBool, zeroCents } from "./schemas-forms.js";

export const ScheduleRInputSchema = z.object({
  primaryDisabled: falseBool,
  spouseDisabled: falseBool,
  nontaxablePensionAndDisabilityCents: zeroCents,
  livedApartAllYear: falseBool,
});
