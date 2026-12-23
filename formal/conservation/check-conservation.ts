import { pathToFileURL } from "node:url";
import { ConservationFailure, verifySourceConservation } from "./conservation-report.js";

export { verifySourceConservation };
export type { ConservationReport } from "./conservation-types.js";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await verifySourceConservation();
    console.log(`Checked ${report.scenarios} scenarios`);
    for (const line of report.lines) console.log(line);
    console.log("RESULT ok");
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = error instanceof ConservationFailure ? error.code : 1;
  }
}
