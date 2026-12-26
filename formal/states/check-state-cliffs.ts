import { assertCliffCatalogShape, assertTaxCliffReport, sweepTaxCliffsSharded } from "./cliff-catalog.js";
import { candidateAmounts } from "./state-thresholds.js";

const cliffs = await sweepTaxCliffsSharded("state", { stateCenters: candidateAmounts });
assertTaxCliffReport(cliffs);
assertCliffCatalogShape("state", cliffs);
console.log(`Checked ${cliffs.observed} state cliffs across ${cliffs.comparisons} income comparisons`);
console.log("RESULT ok");
