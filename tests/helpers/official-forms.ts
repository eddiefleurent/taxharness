import { existsSync } from "node:fs";
import { join } from "node:path";
import { it } from "vitest";
import { loadFormManifest } from "../../scripts/dev/form-manifest.js";

export function missingOfficialForms(taxYear: number, root: string = process.cwd()): string[] {
  const { federal, stateTemplates } = loadFormManifest(taxYear);
  const paths = [
    ...[federal.core, federal.supporting].flatMap((forms) => Object.keys(forms).map((key) => `${key}.pdf`)),
    ...[stateTemplates.official, stateTemplates.creditSchedules, stateTemplates.amendment].flatMap((forms) =>
      Object.keys(forms).map((key) => `states/${key}.pdf`),
    ),
  ];
  return paths.filter((path) => !existsSync(join(root, "assets/forms", String(taxYear), path)));
}

export function skipsWithoutOfficialForms(
  missing: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return missing.length > 0 && env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1";
}

export function officialFormsTest(...taxYears: readonly number[]): ReturnType<typeof it.skipIf> {
  return it.skipIf(skipsWithoutOfficialForms(taxYears.flatMap((taxYear) => missingOfficialForms(taxYear))));
}

export const testWithOfficialForms = officialFormsTest(2025);
