import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { limitPassiveRentalLoss } from "../../src/tax/form-8582.ts";

function taxInput(c, fields) {
  return TaxReturnInputSchema.parse({
    taxYear: c.year,
    filingStatus: c.status,
    roundingMode: c.mode,
    ...fields,
  });
}

export function runForm8582Activities(input) {
  if (input.extraForms.form8582Activities.length > 0) {
    const nonBusinessRental = limitPassiveRentalLoss(
      taxInput(
        { year: 2025, status: "single", mode: "cents" },
        {
          scheduleEProperties: [
            {
              propertyType: "1",
              rentsReceivedCents: 100_000,
              section162RentalBusiness: false,
            },
          ],
        },
      ),
      taxParamsFor(2025, "single"),
      5_000_000,
      0,
      makeLineMath("cents"),
    );
    if (nonBusinessRental.scheduleEBusinessNetCents !== 0 || nonBusinessRental.scheduleEOrdinaryIncomeCents !== 100_000) {
      throw new RangeError(
        `Form 8582 section162RentalBusiness=false expected businessNet 0 / ordinary 100000, got ${nonBusinessRental.scheduleEBusinessNetCents}/${nonBusinessRental.scheduleEOrdinaryIncomeCents}`,
      );
    }
  }
  return input.extraForms.form8582Activities.map((c) => {
    const filing = taxInput(c, {
      ...(c.omitActivities ? {} : { passiveActivities: c.activities }),
      ...(c.properties ? { scheduleEProperties: c.properties } : {}),
      ...(c.k1s ? { k1s: c.k1s } : {}),
      ...(c.scalarScheduleE !== undefined ? { scheduleEOrdinaryIncomeCents: c.scalarScheduleE } : {}),
      realEstateProfessional: c.rePro,
      scheduleEMfsLivedApartAllYear: c.livedApart,
      disposedAllPassiveActivities: c.disposedAll ?? false,
    });
    const { eicScheduleEInvestmentIncomeCents: _, ...rest } = limitPassiveRentalLoss(
      filing,
      taxParamsFor(c.year, c.status),
      c.incomeBefore,
      c.adjustments,
      makeLineMath(c.mode),
      c.additionalRental ?? 0,
      c.portfolioRoyalties ?? 0,
      c.halfSe ?? 0,
      c.passiveOilGasWorkingInterests ?? [],
    );
    return rest;
  });
}
