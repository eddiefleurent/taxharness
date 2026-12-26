import { calculateAdditionalMedicare } from "../../src/tax/additional-medicare.ts";
import { expectEq } from "./bun_sync_runner_core_checks_helpers.js";

export function runCoreFederalChecks(input, { math, p2025s }) {
  if ((input.extraForms?.form8959?.length ?? 0) > 0) {
    const oneCentWh = calculateAdditionalMedicare(
      [{ id: "w1", employer: "S", owner: "primary", box1WagesCents: 0, box2FedWithheldCents: 0, box6MedicareWithheldCents: 1 }],
      0,
      p2025s,
      math,
    );
    expectEq(oneCentWh.additionalMedicareWithheldCents, 1, "form8959 1-cent withheld");
  }
}
