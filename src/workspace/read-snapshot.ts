import { lstatSync } from "node:fs";
import { join } from "node:path";
import { WorkspaceBusyError, withFileLockIf } from "./lock.js";

function fileVersion(path: string): string | undefined {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.mtimeNs}` : undefined;
}

function readStableSnapshot<T>(dir: string, files: readonly string[], pending: () => boolean, read: () => T): T {
  const paths = files.map((file) => join(dir, file));
  const versions = paths.map(fileVersion);
  if (pending()) throw new WorkspaceBusyError("Workspace is busy.");
  const value = read();
  if (pending() || paths.some((path, index) => fileVersion(path) !== versions[index])) {
    throw new WorkspaceBusyError("Workspace is busy.");
  }
  return value;
}

export function withSnapshotRecovery<T>(
  dir: string,
  lockFile: string,
  files: readonly string[],
  pending: () => boolean,
  recoverAndRead: () => T,
  read: () => T,
): T {
  return withFileLockIf(
    join(dir, lockFile),
    pending,
    recoverAndRead,
    files.length ? () => readStableSnapshot(dir, files, pending, read) : read,
  );
}
