import { extractPdfPagesLocal } from "../../dev/pdf-local.js";

export interface PriorReturnFacts {
  taxpayerBlind?: boolean;
  spouseBlind?: boolean;
  dependentRelationships: (string | undefined)[];
  dependentRelationshipsBySsn?: Record<string, string | undefined>;
  priorYearItemized?: boolean;
}

const RELATIONSHIPS = [
  "half brother",
  "half sister",
  "foster child",
  "stepchild",
  "stepson",
  "stepdaughter",
  "stepbrother",
  "stepsister",
  "grandchild",
  "grandson",
  "granddaughter",
  "grandparent",
  "daughter",
  "nephew",
  "niece",
  "brother",
  "sister",
  "parent",
  "mother",
  "father",
  "cousin",
  "uncle",
  "aunt",
  "spouse",
  "child",
  "son",
  "other",
] as const;

function blindInSegment(segment: string): boolean {
  return /(?:^|\s)[Xx☑✓]\s+(?:Are|Is)\s+blind\b/i.test(segment);
}

export function parsePriorReturnFacts(text: string): PriorReturnFacts {
  const lines = text.split(/\r?\n/);
  let taxpayerBlind: boolean | undefined;
  let spouseBlind: boolean | undefined;
  for (const [index, line] of lines.entries()) {
    if (!/Age\/Blindness/i.test(line)) continue;
    const spouseIndex = line.search(/\bSpouse:/i);
    const nextLine = spouseIndex < 0 ? (lines[index + 1] ?? "") : "";
    const nextSpouseIndex = spouseIndex < 0 ? nextLine.search(/\bSpouse:/i) : -1;
    const youSegment = spouseIndex >= 0 ? line.slice(0, spouseIndex) : line;
    const spouseSegment = spouseIndex >= 0 ? line.slice(spouseIndex) : nextSpouseIndex >= 0 ? nextLine.slice(nextSpouseIndex) : "";
    taxpayerBlind = blindInSegment(youSegment);
    spouseBlind = spouseSegment ? blindInSegment(spouseSegment) : undefined;
    break;
  }
  const dependentRelationships: (string | undefined)[] = [];
  const dependentRelationshipsBySsn: Record<string, string | undefined> = {};
  const headerIndex = lines.findIndex((line) => /Dependents\s*\(see instructions\)/i.test(line));
  if (headerIndex >= 0) {
    for (let i = headerIndex + 1; i < lines.length; i++) {
      const line = lines[i] ?? "";
      if (/^\s*Income\b/.test(line)) break;
      const ssn = /\d{3}-\d{2}-\d{4}/.exec(line);
      if (!ssn) continue;
      const tail = line
        .slice(ssn.index + ssn[0].length)
        .trim()
        .toLowerCase()
        .replace(/[.\s]+$/g, "");
      const normalizedTail = tail.replace(/-/g, " ").replace(/\s+/g, " ");
      const compactTail = tail.replace(/-/g, "");
      const relationship = RELATIONSHIPS.find(
        (candidate) =>
          normalizedTail === candidate ||
          normalizedTail.startsWith(`${candidate} `) ||
          compactTail === candidate ||
          compactTail.startsWith(`${candidate} `),
      );
      dependentRelationships.push(relationship);
      dependentRelationshipsBySsn[ssn[0].replace(/-/g, "")] = relationship;
    }
    const ssnCounts = new Map<string, number>();
    for (const line of lines.slice(headerIndex + 1)) {
      if (/^\s*Income\b/.test(line)) break;
      const ssn = /\d{3}-\d{2}-\d{4}/.exec(line);
      if (ssn) ssnCounts.set(ssn[0].replace(/-/g, ""), (ssnCounts.get(ssn[0].replace(/-/g, "")) ?? 0) + 1);
    }
    for (const [ssnDigits, count] of ssnCounts) if (count > 1) delete dependentRelationshipsBySsn[ssnDigits];
  }
  const scheduleATotal = /Total itemized deductions\s*\|?\s*\$?\s*([\d,]+(?:\.\d{2})?)/i.exec(text);
  const priorYearItemized = scheduleATotal !== null && Number(scheduleATotal[1]?.replace(/,/g, "")) > 0 ? true : undefined;
  return {
    ...(taxpayerBlind === undefined ? {} : { taxpayerBlind }),
    ...(spouseBlind === undefined ? {} : { spouseBlind }),
    dependentRelationships,
    dependentRelationshipsBySsn,
    ...(priorYearItemized === undefined ? {} : { priorYearItemized }),
  };
}

export async function priorReturnFactsFromPdf(bytes: Uint8Array): Promise<PriorReturnFacts> {
  const pages = await extractPdfPagesLocal(bytes);
  return parsePriorReturnFacts(pages.join("\n"));
}
