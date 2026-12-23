import { FEDERAL_FORM_SOURCES } from "./acroform-packet-federal-sources.js";
import type { FormSource } from "./acroform-packet-source-kit.js";
import { RESIDENCY_FORM_SOURCES } from "./states/acroform-packet-residency-sources.js";
import { STATE_FORM_SOURCES } from "./states/acroform-packet-state-sources.js";

export { FEDERAL_FORM_SOURCES } from "./acroform-packet-federal-sources.js";
export type { Copies, FormSource, LineSource, PacketForm } from "./acroform-packet-source-kit.js";
export { RESIDENCY_MARKERS, STATE_FORM_SOURCES } from "./states/acroform-packet-state-sources.js";

export const FORM_SOURCES: readonly FormSource[] = [...FEDERAL_FORM_SOURCES, ...STATE_FORM_SOURCES, ...RESIDENCY_FORM_SOURCES];
