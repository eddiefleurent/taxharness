import type { TaxYear } from "../core/schemas.js";
import { documentLabels } from "./inventory.js";
import type { planInterview } from "./plan.js";

export const resultLabels = {
  matched: "Issuer match",
  missing: "Missing",
  review: "Check manually",
  waiting: "Waiting",
  excluded: "Not expected",
};

export function interviewChecklist(year: TaxYear, plan: ReturnType<typeof planInterview>, answers: Parameters<typeof planInterview>[1]) {
  const lines = [
    `TaxHarness · ${year} document checklist`,
    "Personal notes only. No return has been submitted by TaxHarness.",
    "Document numbers follow the order in your tracker. Check each original and any corrections.",
    "",
    ...plan.documents.map(({ index, form, result }) => `${index + 1}. ${documentLabels[form]} — ${resultLabels[result]}`),
  ];
  const pending = plan.questions.filter((q) => !q.options.includes(answers?.[q.id] ?? ""));
  const tasks = [...plan.missing, ...plan.review, ...pending.map((q) => q.label)];
  if (tasks.length) lines.push("", "Still to check", ...tasks.map((task) => `[ ] ${task}`));
  lines.push(
    "",
    "[ ] Compare all statements and the final figures with the filing provider.",
    "[ ] Keep your federal and state acknowledgments separately. Check with the provider before resubmitting.",
  );
  return lines.join("\n");
}
