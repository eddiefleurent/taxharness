import {
  form1095ARecordKey,
  hasRetainedForm1095As,
  LEGACY_CORRECTED_1095A_WARNING,
  mergeDraftForm1095AsAndForm8962,
  toPersistedForm1095As,
} from "../../pipeline/dedupe-form1095a.js";
import { deriveForm8962Coverage } from "../../pipeline/dedupe-form1095a-coverage.js";
import { mergeRecordsWithUniqueIds } from "../../pipeline/dedupe-record-merge.js";
import { mergeForm8962 } from "../../pipeline/return-merge.js";
import type { RecordLifecycles } from "../../pipeline/statement-lifecycle.js";
import type { Native1095A } from "../../pipeline/types.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { DocState, Finding } from "./records.js";

interface Form1095AAssemblyResult {
  form8962: TaxReturnInputDraft["form8962"];
  form1095As: TaxReturnInputDraft["form1095As"];
  apply8962: boolean;
  deduplicatedCount: number;
  docDuplicate: boolean[];
}

export function applyForm1095AAssembly(args: {
  draft: TaxReturnInput;
  activeForm1095As: readonly Native1095A[];
  lifecycles: RecordLifecycles;
  educationForm8962: TaxReturnInputDraft["form8962"];
  form8962Populated: boolean;
  hasWorkspace: boolean;
  docStates: DocState[];
  eduContrib: readonly { form1098T: boolean; form1095A: boolean; documentNumber?: number }[];
  form1095AStatusByDoc: Array<"new" | "replay" | "conflict" | null>;
  warningsList: Finding[];
  pushDocFinding: (docIndex: number, finding: Finding) => void;
}): Form1095AAssemblyResult {
  const {
    draft,
    activeForm1095As,
    lifecycles,
    educationForm8962,
    form8962Populated,
    hasWorkspace,
    docStates,
    eduContrib,
    form1095AStatusByDoc,
    warningsList,
    pushDocFinding,
  } = args;

  const docDuplicate = docStates.map(() => false);
  const persistedIncoming = toPersistedForm1095As(activeForm1095As, lifecycles);
  if (persistedIncoming.length === 0) {
    return { form8962: undefined, form1095As: undefined, apply8962: false, deduplicatedCount: 0, docDuplicate };
  }

  const hasPersistedForm1095As = hasRetainedForm1095As(draft.form8962, draft.form1095As);
  const incomingHasCorrected = persistedIncoming.some((record) => record.corrected === true);
  const distinctForm1095AFiles =
    hasWorkspace && docStates.some((state, index) => state.pathDigest !== null && form1095AStatusByDoc[index] === "new");

  const docIndicesByDocNum = new Map<number, number[]>();
  docStates.forEach((_, index) => {
    if (!eduContrib[index]?.form1095A || form1095AStatusByDoc[index] !== "new") return;
    const docNum = eduContrib[index]?.documentNumber;
    if (docNum === undefined) return;
    docIndicesByDocNum.set(docNum, [...(docIndicesByDocNum.get(docNum) ?? []), index]);
  });

  const isDocNumAttributed = (docNum: number | undefined): boolean => {
    if (!hasWorkspace || docNum === undefined) return false;
    const indices = docIndicesByDocNum.get(docNum);
    return Boolean(indices && indices.length > 0 && indices.every((idx) => docStates[idx]?.pathDigest !== null));
  };

  const pushFindingForDocs = (indices: readonly number[], message: string) => {
    for (const index of new Set(indices)) {
      const state = docStates[index];
      if (state && eduContrib[index]?.form1095A && form1095AStatusByDoc[index] === "new") {
        pushDocFinding(index, { code: "education_health_already_populated", message, pathDigest: state.pathDigest });
      }
    }
  };

  const allNew1095ADocIndices = docStates.flatMap((_, index) =>
    eduContrib[index]?.form1095A && form1095AStatusByDoc[index] === "new" ? [index] : [],
  );

  if (form8962Populated && !hasPersistedForm1095As) {
    if (incomingHasCorrected) {
      warningsList.push({ code: "education_health", message: LEGACY_CORRECTED_1095A_WARNING });
      pushFindingForDocs(allNew1095ADocIndices, LEGACY_CORRECTED_1095A_WARNING);
      return { form8962: undefined, form1095As: undefined, apply8962: false, deduplicatedCount: 0, docDuplicate };
    }
    const messages: string[] = [];
    const form8962 = mergeForm8962(draft.form8962, educationForm8962, (message) => messages.push(message), distinctForm1095AFiles);
    const apply8962 = form8962 !== undefined && form8962 !== draft.form8962;
    for (const message of messages) {
      if (apply8962) warningsList.push({ code: "education_health", message });
      else pushFindingForDocs(allNew1095ADocIndices, message);
    }
    return { form8962: apply8962 ? form8962 : undefined, form1095As: undefined, apply8962, deduplicatedCount: 0, docDuplicate };
  }

  const baseForm1095As = hasPersistedForm1095As ? (draft.form1095As ?? []) : [];
  const exactDedup = mergeRecordsWithUniqueIds(baseForm1095As, persistedIncoming, form1095ARecordKey, { fallbackPrefix: "1095a" });
  const survivingSet = new Set<object>(exactDedup.keptIncoming);
  const docNumsWithSurviving = new Set<number>();
  const docNumsWithDuplicate = new Set<number>();
  const acceptedIncoming: typeof persistedIncoming = [];
  const unattributedSurviving: typeof persistedIncoming = [];
  const unattributedDocIndices: number[] = [];

  persistedIncoming.forEach((record, index) => {
    const docNum = activeForm1095As[index]?.documentIndex;
    if (!survivingSet.has(record)) {
      if (docNum !== undefined) docNumsWithDuplicate.add(docNum);
      return;
    }
    if (docNum !== undefined) docNumsWithSurviving.add(docNum);
    const attributed = isDocNumAttributed(docNum);
    if (form8962Populated && !attributed && record.corrected !== true) {
      unattributedSurviving.push(record);
      const indices = docNum !== undefined ? (docIndicesByDocNum.get(docNum) ?? []) : allNew1095ADocIndices;
      unattributedDocIndices.push(...indices);
    } else {
      acceptedIncoming.push(record);
    }
  });

  for (const docNum of docNumsWithDuplicate) {
    if (docNumsWithSurviving.has(docNum)) continue;
    for (const idx of docIndicesByDocNum.get(docNum) ?? []) docDuplicate[idx] = true;
  }

  if (unattributedSurviving.length > 0) {
    const unattributedCoverage = deriveForm8962Coverage(unattributedSurviving, () => undefined);
    const unattributedForm8962 = unattributedCoverage
      ? { familySize: draft.form8962?.familySize ?? 1, ...unattributedCoverage }
      : undefined;
    const messages: string[] = [];
    const testMerged = mergeForm8962(draft.form8962, unattributedForm8962, (message) => messages.push(message), false);
    const allowUnattributed = testMerged !== undefined && testMerged !== draft.form8962;
    if (allowUnattributed) {
      acceptedIncoming.push(...unattributedSurviving);
      for (const message of messages) warningsList.push({ code: "education_health", message });
    } else {
      for (const message of messages) pushFindingForDocs(unattributedDocIndices, message);
    }
  }

  if (acceptedIncoming.length === 0) {
    if (exactDedup.skipped > 0 && unattributedSurviving.length === 0) {
      for (const idx of allNew1095ADocIndices) docDuplicate[idx] = true;
    }
    return { form8962: undefined, form1095As: undefined, apply8962: false, deduplicatedCount: exactDedup.skipped, docDuplicate };
  }

  const merged = mergeDraftForm1095AsAndForm8962({
    baseForm1095As,
    incomingForm1095As: acceptedIncoming,
    baseForm8962: draft.form8962,
    incomingForm8962: educationForm8962,
    distinctFiles: distinctForm1095AFiles,
  });
  for (const warning of merged.warnings) {
    const code = /supersed|corrected|multiple original/i.test(warning.message) ? "statement_lifecycle" : "education_health";
    warningsList.push({ code, message: warning.message });
  }
  const apply8962 = merged.changed && merged.form8962 !== undefined;
  const totalDedup = exactDedup.skipped + merged.skipped;
  if (!merged.changed && totalDedup > 0) {
    for (const idx of allNew1095ADocIndices) docDuplicate[idx] = true;
  }
  return {
    form8962: apply8962 ? merged.form8962 : undefined,
    form1095As: merged.changed ? merged.form1095As : undefined,
    apply8962,
    deduplicatedCount: totalDedup,
    docDuplicate,
  };
}
