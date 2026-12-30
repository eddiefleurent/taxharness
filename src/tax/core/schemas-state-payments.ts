import { z } from "zod";
import { NonNegativeCentsSchema, US_STATE_CODES } from "./schemas-forms.js";

export const STATE_ESTIMATE_HINT = 'Per-state estimated tax payments map in cents, e.g. {"IL": 200000}';

const perState = () => z.partialRecord(z.enum(US_STATE_CODES), NonNegativeCentsSchema).optional();

const VaScheduleAdjInputSchema = z.object({
  additionsCents: NonNegativeCentsSchema.optional(),
  subtractionsCents: NonNegativeCentsSchema.optional(),
  deductionsCents: NonNegativeCentsSchema.optional(),
});

export const STATE_PAYMENT_INPUT_FIELDS = {
  stateUseTaxCents: perState().describe(
    "Per-state consumer's use tax in integer cents. Applied only for VA (Form 760/760PY/763 line 33). For CA, IL, NC, or NY use caUseTaxCents, ilCredits.useTaxCents, ncUseTaxCents, or nyLocalResidency.useTaxCents; nonzero entries for unsupported or inactive states are not applied and block filing readiness.",
  ),
  statePriorYearAppliedCents: perState().describe(
    "Per-state prior-year overpayment applied to this year's estimated tax, in integer cents. Applied for CA (combined on Form 540 line 72 / Form 540NR line 82), NY (combined on Form IT-201 line 75 / Form IT-203 line 65), and VA (Form 760/760PY/763 line 21). Nonzero entries for other or inactive states are not applied and block filing readiness.",
  ),
  stateExtensionPaymentsCents: perState().describe(
    "Per-state extension payments in integer cents. Applied for CA (Form FTB 3519, combined on Form 540 line 72 / Form 540NR line 82), NY (Form IT-370, combined on Form IT-201 line 75 / Form IT-203 line 65), and VA (Form 760/760PY/763 line 22). Nonzero entries for other or inactive states are not applied and block filing readiness.",
  ),
  vaScheduleAdj: VaScheduleAdjInputSchema.optional(),
} as const;
