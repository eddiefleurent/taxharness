import { type TaxReturnInput, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { calculateReturn, sumSafeCents } from "../../../src/tax/engine.js";
import { individualBreakAmounts } from "../../../src/tax/index.js";
import { Fields } from "./fields.js";

export function includeRentalTrades(input: TaxReturnInput, questionnaire: unknown): TaxReturnInput {
  if (!input.passiveActivities?.length || input.qbiTrades?.length) return input;
  const rows = new Fields(questionnaire, "remaining_data", []).group("input").group("return_data").list("scherentslist");
  const { federal } = calculateReturn(input);
  const trades = (federal.form8582?.activities ?? []).flatMap((activity, index) => {
    const row = rows.find((_, i) => activity.id === `property-${i + 1}`);
    if (row?.value("isQBI") !== true || row.value("qualified_business") !== true) return [];
    return [
      {
        id: activity.id,
        qbiCents: activity.netScheduleECents,
        materialParticipation: input.passiveActivities?.[index]?.materialParticipation === true,
        isSstb: row.value("specified_service") === true,
      },
    ];
  });
  if (!trades.length) return input;
  const deductions = individualBreakAmounts(federal.individualBreaks);
  const business = sumSafeCents([
    federal.scheduleCNetProfitCents,
    -federal.deductibleHalfSeTaxCents,
    -deductions.seRetirementDeductionCents,
    -deductions.seHealthInsuranceDeductionCents,
  ]);
  const qbiTrades =
    business === 0
      ? trades
      : [
          {
            id: "business",
            qbiCents: business,
            w2WagesCents: input.qbiW2WagesCents,
            ubiaCents: input.qbiUbiaCents,
            isSstb: input.qbiIsSstb,
            materialParticipation: input.qbiMaterialParticipation,
          },
          ...trades,
        ];
  return TaxReturnInputSchema.parse({ ...input, qbiTrades });
}
