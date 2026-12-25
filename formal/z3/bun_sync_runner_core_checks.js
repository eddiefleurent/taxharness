import { runCoreCreditChecks } from "./bun_sync_runner_core_checks_credits.js";
import { runCoreFederalChecks } from "./bun_sync_runner_core_checks_federal.js";
import { runCoreFormChecks } from "./bun_sync_runner_core_checks_forms.js";
import { coreChecksContext } from "./bun_sync_runner_core_checks_helpers.js";
import { runCorePtcChecks } from "./bun_sync_runner_core_checks_ptc.js";

export function runCoreSyncChecks(input) {
  const ctx = coreChecksContext();
  runCoreFederalChecks(input, ctx);
  runCorePtcChecks(input, ctx);
  runCoreCreditChecks(input, ctx);
  runCoreFormChecks(input, ctx);
}
