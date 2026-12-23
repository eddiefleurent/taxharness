import { useId } from "react";
import { useFieldHelp } from "../shared/FieldHelp.js";

export function describedByIds(invalid: boolean, errorId: string, helpOpen: boolean, helpId: string): string | undefined {
  const ids = [invalid ? errorId : null, helpOpen ? helpId : null].filter(Boolean);
  return ids.length > 0 ? ids.join(" ") : undefined;
}

export function useFieldA11y(help?: string, id?: string) {
  const baseId = useId();
  const errorId = `${baseId}-error`;
  const helpId = `${baseId}-help`;
  const inputId = id ?? `${baseId}-input`;
  const labelId = `${baseId}-label`;
  return { errorId, helpId, inputId, labelId, fieldHelp: useFieldHelp(helpId, Boolean(help)) };
}
