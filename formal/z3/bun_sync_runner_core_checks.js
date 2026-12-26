import { runCoreFederalChecks } from "./bun_sync_runner_core_checks_federal.js";
import { runCoreFormChecks } from "./bun_sync_runner_core_checks_forms.js";
import { coreChecksContext } from "./bun_sync_runner_core_checks_helpers.js";

export function runCoreSyncChecks(input) {
  const ctx = coreChecksContext();
  runCoreFederalChecks(input, ctx);
  runCoreFormChecks(input, ctx);
}
