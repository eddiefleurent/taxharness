import type { IngestPipelineResult, RecordSources } from "../../pipeline/types.js";

export interface ReturnImportSources {
  fileIntake?: IngestPipelineResult["fileIntake"];
  files: readonly File[];
  records?: RecordSources;
  unreadDocs?: Readonly<Record<string, number>>;
}

export type ReturnImportWarnings = IngestPipelineResult["importWarnings"];
