import type { FilingStateCode } from "../tax/core/index.js";
import { CALCULATED_STATES, STATE_NAMES } from "../tax/states/registry.js";

export type StateAmendmentFilingMode = "dedicated_form" | "amended_checkbox" | "worksheet_only";

interface StateAmendmentRule {
  code: FilingStateCode;
  stateName: string;
  filingMode: StateAmendmentFilingMode;
  formNumber: string;
  nonresidentFormNumber?: string;
  federalChangeWindowDays: number | null;
  federalChangeWindowNote: string;
  requiredAttachments: readonly string[];
  nonresidentRequiredAttachments?: readonly string[];
}

type StateAmendmentRuleEntry = Omit<StateAmendmentRule, "code" | "stateName">;
type StateAmendmentRuleExtras = Partial<
  Pick<StateAmendmentRuleEntry, "nonresidentFormNumber" | "nonresidentRequiredAttachments" | "federalChangeWindowNote">
>;

const STD_FED = "Copy of federal Form 1040-X and changed federal schedules.";
const STD_W2 = "Corrected state copies of Form W-2/W-2c or Form 1099 showing changed income or state tax withheld.";
const STD_EXPLAIN = "Written explanation of each changed line and supporting statements.";
const STD_3: readonly string[] = [STD_FED, STD_W2, STD_EXPLAIN];
const with3 = (first: string): readonly string[] => [first, STD_FED, STD_W2, STD_EXPLAIN];
const with2 = (first: string): readonly string[] => [first, STD_FED, STD_W2];

const mtAmendmentAttachment = (taxYear?: number): string => {
  const [paidLine, overpaymentLine] = (taxYear ?? 2025) >= 2026 ? ["19", "21"] : ["18", "20"];
  return `Form 2 with Amended box checked, Lines ${paidLine} and ${overpaymentLine}, and Schedule V completed.`;
};

const neAmendmentAttachment = (taxYear?: number): string => {
  const lineRange = (taxYear ?? 2025) >= 2026 ? "53-56" : "52-55";
  return `Form 1040N with Amended box checked, Lines ${lineRange}, and page 3 explanation.`;
};

function rule(
  filingMode: StateAmendmentFilingMode,
  formNumber: string,
  federalChangeWindowDays: number | null,
  requiredAttachments: readonly string[],
  extra?: StateAmendmentRuleExtras,
): StateAmendmentRuleEntry {
  const federalChangeWindowNote =
    extra?.federalChangeWindowNote ?? `Report federal changes within ${federalChangeWindowDays ?? 0} days of final IRS determination.`;
  return {
    filingMode,
    formNumber,
    ...(extra?.nonresidentFormNumber ? { nonresidentFormNumber: extra.nonresidentFormNumber } : {}),
    federalChangeWindowDays,
    federalChangeWindowNote,
    requiredAttachments,
    ...(extra?.nonresidentRequiredAttachments ? { nonresidentRequiredAttachments: extra.nonresidentRequiredAttachments } : {}),
  };
}

const RULES: Partial<Record<FilingStateCode, StateAmendmentRuleEntry>> = {
  AL: rule("amended_checkbox", "AL Form 40 (Amended)", null, with3("Form 40 with Amended box checked and Lines 24, 28, and 29."), {
    nonresidentFormNumber: "AL Form 40NR (Amended)",
    federalChangeWindowNote: "Report federal changes promptly; refund claims generally within 3 years of filing or 2 years of payment.",
    nonresidentRequiredAttachments: with3("Form 40NR with Amended box checked and corrected figures."),
  }),
  AR: rule("amended_checkbox", "AR Form AR1000F (Amended)", 180, with3("Form AR1000F with Amended box checked and Lines 42, 45, and 46."), {
    nonresidentFormNumber: "AR Form AR1000NR (Amended)",
    federalChangeWindowNote: "Report federal IRS adjustments within 180 days of final determination.",
    nonresidentRequiredAttachments: with3("Form AR1000NR with Amended box checked and corrected figures."),
  }),
  AZ: rule("dedicated_form", "AZ Form 140X", 90, STD_3),
  CA: rule(
    "dedicated_form",
    "CA Form 540 (Amended) + Schedule X",
    180,
    [
      "Completed California Schedule X (California Explanation of Amended Return Changes).",
      "Corrected California Form 540 (or 540NR) with the AMENDED box checked.",
      STD_FED,
      STD_W2,
    ],
    {
      nonresidentFormNumber: "CA Form 540NR (Amended) + Schedule X",
      federalChangeWindowNote: "Report federal IRS changes within 6 months (180 days) of final federal determination.",
      nonresidentRequiredAttachments: [
        "Completed California Schedule X (California Explanation of Amended Return Changes).",
        "Corrected California Form 540NR with the AMENDED box checked.",
        STD_FED,
        STD_W2,
      ],
    },
  ),
  CO: rule("dedicated_form", "CO Form DR 0104X", 30, [
    STD_FED,
    STD_W2,
    "Changed Colorado schedules (e.g., DR 0104AD, DR 0104CR, DR 0104PN).",
  ]),
  CT: rule("worksheet_only", "CT Form CT-1040X", 90, STD_3),
  DC: rule("amended_checkbox", "DC Form D-40 (Amended)", 90, with3("Form D-40 (Amended) with Lines 34-36."), {
    nonresidentFormNumber: "DC Form D-40B (Amended)",
    nonresidentRequiredAttachments: with3("Form D-40B (Amended) with Amended return oval filled and corrected figures."),
  }),
  DE: rule("amended_checkbox", "DE Form PIT-RES (Amended)", 90, with3("Form PIT-RES (Amended) with Page 4 Lines 48-62."), {
    nonresidentFormNumber: "DE Form PIT-NON (Amended)",
    nonresidentRequiredAttachments: with3("Form PIT-NON (Amended) with Amended return box checked and corrected figures."),
  }),
  GA: rule("dedicated_form", "GA Form 500X", 180, STD_3),
  HI: rule(
    "amended_checkbox",
    "HI Form N-11 (Amended) + Schedule AMD",
    90,
    with2("Completed Hawaii Schedule AMD (Explanation of Changes on Amended Return)."),
    { nonresidentFormNumber: "HI Form N-15 (Amended) + Schedule AMD" },
  ),
  IA: rule(
    "dedicated_form",
    "IA Form IA 1040 (Amended) + Schedule IA 102",
    180,
    with2("Completed Schedule IA 102 (Amended Return Schedule)."),
  ),
  ID: rule("amended_checkbox", "ID Form 40 (Amended)", 120, with3("Form 40 with Amended box checked, reason code, and Lines 58-61."), {
    nonresidentFormNumber: "ID Form 43 (Amended)",
    nonresidentRequiredAttachments: with3("Form 43 with Amended box checked, reason code, and corrected figures."),
  }),
  IL: rule("dedicated_form", "IL Form IL-1040-X", 120, [
    "Completed Illinois Form IL-1040-X with Step 11 explanation.",
    "Schedule IL-WIT if Illinois withholding changed.",
    STD_FED,
    STD_W2,
  ]),
  IN: rule(
    "amended_checkbox",
    "IN Form IT-40 (Amended)",
    180,
    [STD_FED, STD_W2, "Changed Indiana schedules (including Schedule 5 and Schedule 7) and written explanation."],
    {
      nonresidentFormNumber: "IN Form IT-40PNR (Amended)",
      nonresidentRequiredAttachments: with3(
        "Form IT-40PNR with Amended box checked and changed Indiana schedules (including Schedule A, Schedule F, and Schedule H).",
      ),
    },
  ),
  KS: rule("amended_checkbox", "KS Form K-40 (Amended)", 180, STD_3),
  KY: rule(
    "amended_checkbox",
    "KY Form 740 (Amended)",
    180,
    [STD_FED, STD_W2, "Explanation of changes and any amended Kentucky schedules."],
    { nonresidentFormNumber: "KY Form 740-NP (Amended)" },
  ),
  LA: rule("amended_checkbox", "LA Form IT-540 (Amended)", 60, with3("Form IT-540 with Amended box checked and corrected figures."), {
    nonresidentFormNumber: "LA Form IT-540B (Amended)",
    nonresidentRequiredAttachments: with3("Form IT-540B with Amended box checked and corrected figures."),
  }),
  MA: rule(
    "amended_checkbox",
    "MA Form 1 (Amended)",
    365,
    with3("Form 1 with the Amended return oval filled and Lines 36 and 42 completed."),
    {
      nonresidentFormNumber: "MA Form 1-NR/PY (Amended)",
      federalChangeWindowNote: "Report federal changes within 1 year (365 days) of final IRS determination.",
      nonresidentRequiredAttachments: with3("Form 1-NR/PY with the Amended return oval filled and corrected figures."),
    },
  ),
  MD: rule("dedicated_form", "MD Form 502X", 90, with2("Completed Maryland Form 502X with the Part III explanation of changes."), {
    nonresidentFormNumber: "MD Form 505X",
    nonresidentRequiredAttachments: with2("Completed Maryland Form 505X with the explanation of changes."),
  }),
  ME: rule(
    "amended_checkbox",
    "ME Form 1040ME (Amended)",
    180,
    with3("Completed Form 1040ME with the Amended box checked and Line 26 prior overpayment entered."),
  ),
  MI: rule("amended_checkbox", "MI Form MI-1040 (Amended) + Schedule AMD", 120, with2("Completed Michigan Schedule AMD.")),
  MN: rule("dedicated_form", "MN Form M1X", 180, [STD_FED, STD_W2, "Changed Minnesota schedules (e.g., M1M, M1NR)."]),
  MO: rule(
    "amended_checkbox",
    "MO Form MO-1040 (Amended)",
    90,
    with3("Completed Form MO-1040 with the Amended box checked and Lines 46-48 completed."),
  ),
  MS: rule(
    "amended_checkbox",
    "MS Form 80-105 (Amended)",
    60,
    with2("Completed Form 80-105 with the Amended box checked, Line 27 prior payments, and page-2 explanation."),
    {
      nonresidentFormNumber: "MS Form 80-205 (Amended)",
      nonresidentRequiredAttachments: with2(
        "Completed Form 80-205 with the Amended box checked, prior payments, and explanation of changes.",
      ),
    },
  ),
  MT: rule(
    "amended_checkbox",
    "MT Form 2 (Amended)",
    180,
    with3("Form 2 with Amended box checked, Lines 18 and 20, and Schedule V completed."),
  ),
  NC: rule(
    "dedicated_form",
    "NC Form D-400 (Amended) + Schedule AM",
    180,
    [
      "Completed North Carolina Form D-400 Schedule AM.",
      "Corrected Form D-400 with the Amended Return circle filled and Lines 22 and 24 completed.",
      STD_FED,
      STD_W2,
    ],
    { federalChangeWindowNote: "Report federal changes within 6 months (180 days) of final IRS determination." },
  ),
  ND: rule("amended_checkbox", "ND Form ND-1 (Amended)", 90, with3("Form ND-1 with Amended: General box checked and corrected figures.")),
  NE: rule(
    "amended_checkbox",
    "NE Form 1040N (Amended)",
    60,
    with2("Form 1040N with Amended box checked, Lines 52-55, and page 3 explanation."),
  ),
  NJ: rule(
    "dedicated_form",
    "NJ Form NJ-1040X",
    90,
    with3("Completed New Jersey Form NJ-1040X with both As Originally Reported and Amended columns."),
    {
      nonresidentFormNumber: "NJ Form NJ-1040NR (Amended)",
      nonresidentRequiredAttachments: with3("Completed New Jersey Form NJ-1040NR marked AMENDED across the top with corrected figures."),
    },
  ),
  NM: rule("worksheet_only", "NM Form PIT-X", 180, STD_3),
  NY: rule(
    "dedicated_form",
    "NY Form IT-201-X",
    90,
    with2("Completed New York Form IT-201-X (or IT-203-X for part-year/nonresidents) with Part 6 explanation."),
    {
      nonresidentFormNumber: "NY Form IT-203-X",
      nonresidentRequiredAttachments: with2("Completed New York Form IT-203-X with Part 6 explanation."),
    },
  ),
  OH: rule(
    "amended_checkbox",
    "OH Form IT 1040 (Amended) + Schedule IT RE",
    90,
    with2("Completed Ohio Schedule IT RE (Reason and Explanation of Corrections)."),
  ),
  OK: rule(
    "amended_checkbox",
    "OK Form 511 (Amended)",
    365,
    with3("Completed Form 511 with the Amended box checked and Lines 30-33 completed."),
    {
      nonresidentFormNumber: "OK Form 511-NR (Amended)",
      federalChangeWindowNote: "Report federal changes within 1 year (365 days) of final IRS determination.",
      nonresidentRequiredAttachments: with3("Completed Form 511-NR with the Amended box checked and corrected figures."),
    },
  ),
  OR: rule("amended_checkbox", "OR Form OR-40 (Amended)", 90, STD_3, { nonresidentFormNumber: "OR Form OR-40-P / OR-40-N (Amended)" }),
  PA: rule("dedicated_form", "PA Form PA-40 (Amended) + Schedule PA-40X", 30, [
    "Completed Schedule PA-40X.",
    "Form PA-40 with the Amended Return oval filled.",
    STD_FED,
    STD_W2,
  ]),
  RI: rule("amended_checkbox", "RI Form RI-1040 (Amended)", 90, with2("Form RI-1040 (Amended) Lines 14f-14i + Explanation supplement."), {
    nonresidentFormNumber: "RI Form RI-1040NR (Amended)",
    nonresidentRequiredAttachments: with2("Form RI-1040NR with Amended box checked and explanation supplement."),
  }),
  SC: rule("worksheet_only", "SC Form SC1040 (Amended) + Schedule AMD", 180, with2("Completed South Carolina Schedule AMD.")),
  UT: rule("amended_checkbox", "UT Form TC-40 (Amended)", 90, with3("Form TC-40 with Amended code entered and Lines 29 and 35.")),
  VA: rule(
    "amended_checkbox",
    "VA Form 760 (Amended)",
    365,
    with3("Form 760 with the Amended Return oval filled and reason code entered."),
    {
      nonresidentFormNumber: "VA Form 760PY / 763 (Amended)",
      federalChangeWindowNote: "Report federal changes within 1 year (365 days) of final IRS determination.",
      nonresidentRequiredAttachments: with3(
        "Form 760PY (part-year) or Form 763 (nonresident) with the Amended Return oval filled and reason code entered.",
      ),
    },
  ),
  VT: rule("amended_checkbox", "VT Form IN-111 (Amended)", 60, with3("Form IN-111 (Amended) with Page 2 amended box.")),
  WI: rule(
    "dedicated_form",
    "WI Form 1 (Amended) + Schedule AR",
    180,
    with2("Completed Wisconsin Schedule AR (Explanation of Amended Return)."),
    { nonresidentFormNumber: "WI Form 1NPR (Amended) + Schedule AR" },
  ),
  WV: rule("worksheet_only", "WV Form IT-140 (Amended)", 90, STD_3),
};

export const STATE_AMENDMENT_REGISTRY: readonly StateAmendmentRule[] = CALCULATED_STATES.flatMap((code) => {
  const entry = RULES[code];
  return entry ? [{ code, stateName: STATE_NAMES[code], ...entry }] : [];
});

const RULE_MAP = new Map<string, StateAmendmentRule>(STATE_AMENDMENT_REGISTRY.map((entry) => [entry.code, entry]));

export function stateAmendmentRuleFor(code: string): StateAmendmentRule | undefined {
  return RULE_MAP.get(code.toUpperCase());
}

export function stateAmendmentFormName(code: string, residency: "full_year" | "part_year" | "nonresident" = "full_year"): string {
  const entry = stateAmendmentRuleFor(code);
  if (!entry) return `${code.toUpperCase()} Amended Return Worksheet`;
  if (residency !== "full_year" && entry.nonresidentFormNumber) return entry.nonresidentFormNumber;
  return entry.formNumber;
}

export function stateAmendmentAttachmentsFor(
  code: string,
  residency: "full_year" | "part_year" | "nonresident" = "full_year",
  taxYear?: number,
): readonly string[] {
  const upper = code.toUpperCase();
  if (upper === "MT") return with3(mtAmendmentAttachment(taxYear));
  if (upper === "NE") return with2(neAmendmentAttachment(taxYear));
  const entry = stateAmendmentRuleFor(code);
  if (!entry) return [];
  if (residency !== "full_year" && entry.nonresidentRequiredAttachments) return entry.nonresidentRequiredAttachments;
  return entry.requiredAttachments;
}
