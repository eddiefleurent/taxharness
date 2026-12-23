import type { TaxReturnInputDraft } from "./core/schemas.js";

export type Form8863Input = NonNullable<TaxReturnInputDraft["form8863"]>;
export type Form8863Student = Form8863Input["students"][number];

const MAX_STUDENTS = 20;

const canonicalStudentDetails = (details: Form8863Student["details"]) =>
  details === undefined
    ? null
    : [
        details.name ?? null,
        details.ssn ?? null,
        details.noSecondInstitution ?? null,
        details.institution ?? null,
        details.address ?? null,
        details.ein ?? null,
        details.received1098T ?? null,
        details.prior1098TBox7 ?? null,
        details.fourPriorYears ?? null,
        details.halfTime ?? null,
        details.completedFourYears ?? null,
        details.felony ?? null,
      ];

const studentKey = (student: Form8863Student): string =>
  JSON.stringify([canonicalStudentDetails(student.details), student.creditType, student.qualifiedExpensesCents]);

export function mergeForm8863(
  base: Form8863Input | undefined,
  incoming: Form8863Input | undefined,
  onOverflow?: (message: string) => void,
): Form8863Input | undefined {
  if (!incoming) return base;
  if (!base) return incoming;
  const known = new Set(base.students.map(studentKey));
  const usedIds = new Set(base.students.map((student) => student.id));
  let nextId = base.students.length;
  const added: Form8863Student[] = [];
  for (const student of incoming.students) {
    const key = studentKey(student);
    if (known.has(key)) continue;
    known.add(key);
    let id = student.id;
    while (usedIds.has(id)) {
      id = `1098t-${nextId}`;
      nextId += 1;
    }
    usedIds.add(id);
    added.push(id === student.id ? student : { ...student, id });
  }
  if (added.length === 0) return base;
  if (base.students.length + added.length > MAX_STUDENTS)
    onOverflow?.("Form 8863 allows only 20 students. Additional students were omitted. Review all Form 1098-T records.");
  if (base.students.length >= MAX_STUDENTS) return base;
  return { ...base, students: [...base.students, ...added].slice(0, MAX_STUDENTS) };
}
