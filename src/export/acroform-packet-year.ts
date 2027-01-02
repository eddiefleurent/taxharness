import { TaxYearSchema } from "../tax/core/schemas.js";
import type { FormSource } from "./acroform-packet-source-kit.js";
import { acroFormYearPipeline, REGISTERED_ACROFORM_YEARS } from "./acroform-year-registry.js";
import { SUPPORTED_ACROFORM_YEARS } from "./acroform-years.js";
import type { BoundedAcroFormIndex } from "./pdf/pdf-acroform-structure.js";

const REVISION_DATE = /\brev(?:ised|ision)?\b[\s.:]*(?:[a-z]+\.?\s+|\d{1,2}[-/])(?:19|20)\d{2}\b/gi;
const TITLE_YEAR = /(?<!\d)(?:19|20)\d{2}(?!\d)/g;
const HI_N15_TITLE = /^N-15 Rev\. (202[56]) NonResident and Part-Year Resident Income Tax Return$/i;

const ALL_FEDERAL_SOURCES: readonly FormSource[] = REGISTERED_ACROFORM_YEARS.flatMap(
  (year) => acroFormYearPipeline(year).federalFormSources,
);

function matchesSourcePrefix(prefix: string, source: FormSource): boolean {
  return prefix === source.key || (source.copies === "sum" && prefix.startsWith(`${source.key}_`));
}

function lineFieldNames(source: FormSource): string[] {
  return source.lines.flatMap((line) => [line.field, ...line.addends]);
}

function hasTextFields(index: BoundedAcroFormIndex, prefix: string, names: readonly string[]): boolean {
  return names.length > 0 && names.every((name) => index.textFields.has(prefix ? `${prefix}.${name}` : name));
}

function hasStandaloneSignature(index: BoundedAcroFormIndex, source: FormSource): boolean {
  return (
    source.signature.length > 0 &&
    source.signature.every((name) => index.textFields.has(name) || index.checkboxFields.has(name)) &&
    hasTextFields(index, "", lineFieldNames(source))
  );
}

function pipelineMatchesPacked(index: BoundedAcroFormIndex, sources: readonly FormSource[], prefixes: readonly string[]): boolean {
  return prefixes.every((prefix) => {
    const source = sources.find((candidate) => matchesSourcePrefix(prefix, candidate));
    return source !== undefined && hasTextFields(index, prefix, lineFieldNames(source));
  });
}

function probeRegisteredTaxYear(index: BoundedAcroFormIndex): number | undefined {
  const presentFederalPrefixes = [...index.prefixes].filter((prefix) =>
    ALL_FEDERAL_SOURCES.some((source) => matchesSourcePrefix(prefix, source)),
  );
  if (presentFederalPrefixes.length > 0) {
    const matched = REGISTERED_ACROFORM_YEARS.filter((year) =>
      pipelineMatchesPacked(index, acroFormYearPipeline(year).federalFormSources, presentFederalPrefixes),
    );
    return matched.length === 1 ? matched[0] : undefined;
  }
  const standaloneMatched = REGISTERED_ACROFORM_YEARS.map((year) => ({
    year,
    sources: acroFormYearPipeline(year).federalFormSources.filter((source) => hasStandaloneSignature(index, source)),
  })).filter(({ sources }) => sources.length > 0);
  if (standaloneMatched.length === 1) return standaloneMatched[0]?.year;
  const [layoutYear, ...otherLayoutYears] = SUPPORTED_ACROFORM_YEARS;
  if (standaloneMatched.length > 1) {
    const fallback = standaloneMatched.find(({ year }) => year === layoutYear);
    if (fallback?.sources.length !== 1) return undefined;
    const layout = JSON.stringify(fallback.sources);
    if (!standaloneMatched.every(({ sources }) => JSON.stringify(sources) === layout)) return undefined;
  }
  return otherLayoutYears.length === 0 ? layoutYear : undefined;
}

export function resolvePacketTaxYear(title: string, index: BoundedAcroFormIndex, explicitTaxYear?: number): number | undefined {
  if (explicitTaxYear !== undefined) return explicitTaxYear;
  const hiN15Year = HI_N15_TITLE.exec(title)?.[1];
  if (hiN15Year) return Number(hiN15Year);
  const declaredYears = [...title.replace(REVISION_DATE, " ").matchAll(TITLE_YEAR)].map((match) => Number(match[0]));
  if (declaredYears.length > 0) return declaredYears.find((year) => TaxYearSchema.safeParse(year).success);
  return probeRegisteredTaxYear(index);
}
