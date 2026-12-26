import type { TaxReturnInputDraft } from "./core/schemas.js";

export type Form8863Input = NonNullable<TaxReturnInputDraft["form8863"]>;
export type Form8863Student = Form8863Input["students"][number];

interface Form8863MergeStats {
  added: number;
  skipped: number;
}

interface Form8863MergeResult extends Form8863MergeStats {
  form8863: Form8863Input | undefined;
}

const MAX_STUDENTS = 20;

const OVERFLOW_WARNING = "Form 8863 allows only 20 students. Additional students were omitted. Review all Form 1098-T records.";

const CONFLICT_WARNING =
  "Skipped a conflicting Form 1098-T record for an existing Form 8863 student with different expenses, credit type, or institution. Review and reconcile corrected or multi-school Form 1098-T amounts before filing.";

const DUPLICATE_WARNING =
  "Kept multiple Form 8863 students with no SSN because their name, institution, expenses, and credit type all match. Confirm whether these are separate students or remove the duplicate before filing.";

const MIXED_IDENTITY_WARNING =
  "Kept two Form 8863 students with the same name because only one shows an SSN. If they are the same student, combine their Form 1098-T amounts into one record before filing.";

type Form8863ConflictHandler = (message: string, incoming: Form8863Student) => void;

const normalizedSsn = (ssn: string | undefined): string => (ssn ?? "").replace(/\D/g, "");

const normalizedText = (value: string | undefined): string => (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();

const unnamedStudentDetails = (details: Form8863Student["details"]) => [
  details?.noSecondInstitution,
  normalizedText(details?.institution),
  details?.address,
  details?.ein,
  details?.received1098T,
  details?.prior1098TBox7,
  details?.fourPriorYears,
  details?.halfTime,
  details?.completedFourYears,
  details?.felony,
];

const studentKey = (student: Form8863Student): string => {
  const ssn = normalizedSsn(student.details?.ssn);
  if (ssn.length > 0) return JSON.stringify(["ssn", ssn]);
  const name = normalizedText(student.details?.name);
  if (name.length > 0) return JSON.stringify(["name", name]);
  return JSON.stringify([unnamedStudentDetails(student.details), student.creditType, student.qualifiedExpensesCents]);
};

const studentsConflict = (existing: Form8863Student, incoming: Form8863Student): boolean =>
  existing.qualifiedExpensesCents !== incoming.qualifiedExpensesCents ||
  existing.creditType !== incoming.creditType ||
  normalizedText(existing.details?.institution) !== normalizedText(incoming.details?.institution);

const showsSsn = (student: Form8863Student): boolean => normalizedSsn(student.details?.ssn).length > 0;

const onlyOneShowsSsn = (known: Iterable<Form8863Student>, incoming: Form8863Student): boolean => {
  const name = normalizedText(incoming.details?.name);
  if (name.length === 0) return false;
  for (const other of known) {
    if (normalizedText(other.details?.name) === name && showsSsn(other) !== showsSsn(incoming)) return true;
  }
  return false;
};

const notifyConflict = (existing: Form8863Student, incoming: Form8863Student, onConflict?: Form8863ConflictHandler): void => {
  if (studentsConflict(existing, incoming)) onConflict?.(CONFLICT_WARNING, incoming);
};

const emitStats = (
  onStats: ((stats: Form8863MergeStats) => void) | undefined,
  baseLength: number,
  mergedLength: number,
  skipped: number,
): void => {
  onStats?.({ added: mergedLength - baseLength, skipped });
};

const dedupeInitial = (
  incoming: Form8863Input,
  onOverflow?: (message: string) => void,
  onConflict?: Form8863ConflictHandler,
  onStats?: (stats: Form8863MergeStats) => void,
): Form8863Input => {
  const known = new Map<string, Form8863Student>();
  const kept: Form8863Student[] = [];
  let skipped = 0;
  for (const student of incoming.students) {
    const key = studentKey(student);
    const existing = known.get(key);
    if (existing) {
      if (!showsSsn(student) && !studentsConflict(existing, student)) {
        kept.push(student);
        onConflict?.(DUPLICATE_WARNING, student);
        continue;
      }
      skipped += 1;
      notifyConflict(existing, student, onConflict);
      continue;
    }
    if (onlyOneShowsSsn(known.values(), student)) onConflict?.(MIXED_IDENTITY_WARNING, student);
    known.set(key, student);
    kept.push(student);
  }
  const overflowed = kept.length > MAX_STUDENTS;
  if (overflowed) onOverflow?.(OVERFLOW_WARNING);
  const finalStudents = overflowed ? kept.slice(0, MAX_STUDENTS) : kept;
  onStats?.({ added: finalStudents.length, skipped });
  return skipped === 0 && !overflowed ? incoming : { ...incoming, students: finalStudents };
};

export function mergeForm8863(
  base: Form8863Input | undefined,
  incoming: Form8863Input | undefined,
  onOverflow?: (message: string) => void,
  onConflict?: Form8863ConflictHandler,
  onStats?: (stats: Form8863MergeStats) => void,
): Form8863Input | undefined {
  if (!incoming) return base;
  if (!base) return dedupeInitial(incoming, onOverflow, onConflict, onStats);
  const known = new Map(base.students.map((student) => [studentKey(student), student]));
  const usedIds = new Set(base.students.map((student) => student.id));
  let nextId = base.students.length;
  const added: Form8863Student[] = [];
  const skipped: string[] = [];
  for (const student of incoming.students) {
    const key = studentKey(student);
    const existing = known.get(key);
    if (existing) {
      skipped.push(key);
      notifyConflict(existing, student, onConflict);
      continue;
    }
    if (onlyOneShowsSsn(known.values(), student)) onConflict?.(MIXED_IDENTITY_WARNING, student);
    known.set(key, student);
    let id = student.id;
    while (usedIds.has(id)) {
      id = `1098t-${nextId}`;
      nextId += 1;
    }
    usedIds.add(id);
    added.push(id === student.id ? student : { ...student, id });
  }
  if (added.length === 0) {
    emitStats(onStats, base.students.length, base.students.length, skipped.length);
    return base;
  }
  if (base.students.length + added.length > MAX_STUDENTS) onOverflow?.(OVERFLOW_WARNING);
  if (base.students.length >= MAX_STUDENTS) {
    emitStats(onStats, base.students.length, base.students.length, skipped.length);
    return base;
  }
  const mergedStudents = [...base.students, ...added].slice(0, MAX_STUDENTS);
  emitStats(onStats, base.students.length, mergedStudents.length, skipped.length);
  return { ...base, students: mergedStudents };
}

export function mergeForm8863WithStats(
  base: Form8863Input | undefined,
  incoming: Form8863Input | undefined,
  onOverflow?: (message: string) => void,
  onConflict?: Form8863ConflictHandler,
): Form8863MergeResult {
  let stats: Form8863MergeStats = { added: 0, skipped: 0 };
  const form8863 = mergeForm8863(base, incoming, onOverflow, onConflict, (next) => {
    stats = next;
  });
  return { form8863, added: stats.added, skipped: stats.skipped };
}
