import {
  form1095ARecordKey,
  LEGACY_CORRECTED_1095A_WARNING,
  mergeDraftForm1095AsAndForm8962,
  toPersistedForm1095As,
} from "../../pipeline/dedupe-form1095a.js";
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
  eduContrib: readonly { form1098T: boolean; form1095A: boolean }[];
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

  const hasPersistedForm1095As = form8962Populated && (draft.form1095As?.length ?? 0) > 0;
  const incomingHasCorrected = persistedIncoming.some((record) => record.corrected === true);
  const distinctForm1095AFiles =
    hasWorkspace && docStates.some((state, index) => state.pathDigest !== null && form1095AStatusByDoc[index] === "new");
  const hasUnattributed =
    !hasWorkspace || docStates.some((state, index) => Boolean(eduContrib[index]?.form1095A) && state.pathDigest === null);

  const markNewDocsDuplicate = () => {
    docStates.forEach((_, index) => {
      if (eduContrib[index]?.form1095A && form1095AStatusByDoc[index] === "new") docDuplicate[index] = true;
    });
  };

  const pushNewDocFinding = (message: string) => {
    docStates.forEach((state, index) => {
      if (eduContrib[index]?.form1095A && form1095AStatusByDoc[index] === "new") {
        pushDocFinding(index, { code: "education_health_already_populated", message, pathDigest: state.pathDigest });
      }
    });
  };

  if (form8962Populated && !hasPersistedForm1095As) {
    if (incomingHasCorrected) {
      warningsList.push({ code: "education_health", message: LEGACY_CORRECTED_1095A_WARNING });
      pushNewDocFinding(LEGACY_CORRECTED_1095A_WARNING);
      return { form8962: undefined, form1095As: undefined, apply8962: false, deduplicatedCount: 0, docDuplicate };
    }
    const messages: string[] = [];
    const form8962 = mergeForm8962(draft.form8962, educationForm8962, (message) => messages.push(message), distinctForm1095AFiles);
    const apply8962 = form8962 !== undefined && form8962 !== draft.form8962;
    for (const message of messages) {
      if (apply8962) warningsList.push({ code: "education_health", message });
      else pushNewDocFinding(message);
    }
    return { form8962: apply8962 ? form8962 : undefined, form1095As: undefined, apply8962, deduplicatedCount: 0, docDuplicate };
  }

  if (form8962Populated && hasUnattributed && !incomingHasCorrected) {
    const exactDedup = mergeRecordsWithUniqueIds(draft.form1095As ?? [], persistedIncoming, form1095ARecordKey, {
      fallbackPrefix: "1095a",
    });
    if (exactDedup.added === 0) {
      markNewDocsDuplicate();
      return { form8962: undefined, form1095As: undefined, apply8962: false, deduplicatedCount: exactDedup.skipped, docDuplicate };
    }
    const messages: string[] = [];
    const form8962 = mergeForm8962(draft.form8962, educationForm8962, (message) => messages.push(message), false);
    const apply8962 = form8962 !== undefined && form8962 !== draft.form8962;
    for (const message of messages) {
      if (apply8962) warningsList.push({ code: "education_health", message });
      else pushNewDocFinding(message);
    }
    return {
      form8962: apply8962 ? form8962 : undefined,
      form1095As: apply8962 ? exactDedup.records : undefined,
      apply8962,
      deduplicatedCount: exactDedup.skipped,
      docDuplicate,
    };
  }

  const baseForm1095As = form8962Populated ? (draft.form1095As ?? []) : [];
  const merged = mergeDraftForm1095AsAndForm8962({
    baseForm1095As,
    incomingForm1095As: persistedIncoming,
    baseForm8962: draft.form8962,
    incomingForm8962: educationForm8962,
    distinctFiles: distinctForm1095AFiles,
  });
  for (const warning of merged.warnings) {
    const code = /supersed|corrected|multiple original/i.test(warning.message) ? "statement_lifecycle" : "education_health";
    warningsList.push({ code, message: warning.message });
  }
  const apply8962 = merged.changed && merged.form8962 !== undefined;
  if (!merged.changed && merged.skipped > 0) markNewDocsDuplicate();
  return {
    form8962: apply8962 ? merged.form8962 : undefined,
    form1095As: merged.changed ? merged.form1095As : undefined,
    apply8962,
    deduplicatedCount: merged.skipped,
    docDuplicate,
  };
}
