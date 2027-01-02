import type { PACKET_FORMS } from "../tax/index.js";

export type PacketForm = (typeof PACKET_FORMS)[number];
export type Copies = "main" | "sum";
export type LineSource = { line: string; field: string; addends: readonly string[]; read?: "digits" | "cents"; signField?: string };
export type ResidencyMarker = { companion: string } | { field: string } | { checkbox: string };
export type FormSource = {
  key: string;
  form: PacketForm;
  state?: string;
  copies: Copies;
  lines: readonly LineSource[];
  signature: readonly string[];
  residency?: { partial: boolean; marker: ResidencyMarker };
};

export type Fields = Readonly<Record<string, string>>;
export type LineSpec<T> = readonly [string, keyof T, ...(keyof T)[]];
type SourceOptions = { copies?: Copies; state?: string; signature?: readonly string[]; residency?: FormSource["residency"] };

export function source<T extends Fields>(
  key: string,
  form: PacketForm,
  fields: T,
  lines: ReadonlyArray<LineSpec<T>>,
  options: SourceOptions = {},
): FormSource {
  return {
    key,
    form,
    copies: options.copies ?? "main",
    ...(options.state && { state: options.state }),
    ...(options.residency && { residency: options.residency }),
    lines: lines.map(([line, name, ...more]) => ({ line, field: fields[name], addends: more.map((extra) => fields[extra]) })),
    signature: [...Object.values(fields), ...(options.signature ?? [])],
  };
}

export function state<T extends Fields>(
  code: string,
  key: string,
  fields: T,
  lines: ReadonlyArray<LineSpec<T>>,
  options: Omit<SourceOptions, "state" | "copies"> = {},
): FormSource {
  return source(key, "State", fields, lines, { ...options, state: code });
}

export const fullYearUnless = (marker: ResidencyMarker): FormSource["residency"] => ({ partial: false, marker });
export const partYearWhen = (marker: ResidencyMarker): FormSource["residency"] => ({ partial: true, marker });
