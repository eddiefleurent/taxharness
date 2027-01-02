import { existsSync } from "node:fs";
import { join } from "node:path";
import { caSchXFieldsForYear } from "../../src/export/amendments/state-amendment-ca-il-maps.js";
import { MN_M1X_FIELDS } from "../../src/export/amendments/state-amendment-resident-maps.js";
import { caScheduleSFieldsForYear } from "../../src/export/states/ca-schedule-s-field-map.js";
import { NY_IT112R_FIELDS } from "../../src/export/states/ny-it112r-field-map.js";
import { loadFormManifest, manifestPathForYear } from "../dev/form-manifest.js";

const schedules = {
  ca_540_s: caScheduleSFieldsForYear(2026),
  ny_it112r: NY_IT112R_FIELDS,
  ca_schx: caSchXFieldsForYear(2026),
  mn_m1x: MN_M1X_FIELDS,
};

export const mappedScheduleFields2026: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  Object.entries(schedules).map(([key, fields]) => [`2026/${key}`, new Set(Object.values(fields))]),
);

export function discoverSchedules2026(root: string) {
  if (!existsSync(manifestPathForYear(2026, root))) return [];
  const requireAll = process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1";
  if (!requireAll && !existsSync(join(root, "assets", "forms", "2026"))) return [];
  const manifest = loadFormManifest(2026, root);
  return Object.keys(schedules).flatMap((key) => {
    const file = manifest.downloads[key]?.file;
    if (!file) return [];
    const path = join(root, "assets", "forms", "2026", file);
    if (!requireAll && !existsSync(path)) return [];
    return [{ key: `2026/${key}`, path, scope: "state" as const }];
  });
}
