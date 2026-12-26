import { runAstMutationChecks3 } from "./bun_sync_runner_ast_checks_3.js";
import { runAstMutationChecks9 } from "./bun_sync_runner_ast_checks_9.js";
import { runAstMutationChecks10 } from "./bun_sync_runner_ast_checks_10.js";

export function runAstMutationChecks(input) {
  runAstMutationChecks3(input);
  runAstMutationChecks9();
  runAstMutationChecks10();
}
