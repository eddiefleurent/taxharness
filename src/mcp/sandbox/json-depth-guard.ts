import { ScriptLimitError, STACK_LIMIT_ERROR } from "./sandbox-guards.js";
import { MAX_NATIVE_DEPTH } from "./source-depth-guard.js";

export function jsonForGuest(value: unknown): string | undefined {
  const ancestors: object[] = [];
  return JSON.stringify(value, function (this: unknown, _key, item: unknown) {
    while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
    if (item !== null && typeof item === "object") {
      if (ancestors.length >= MAX_NATIVE_DEPTH) throw new ScriptLimitError(STACK_LIMIT_ERROR);
      ancestors.push(item);
    }
    return item;
  });
}

export function jsonExceedsDepth(text: string, maxDepth: number): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      while (++i < text.length && text[i] !== '"') if (text[i] === "\\") i++;
    } else if (c === "[" || c === "{") {
      if (++depth > maxDepth) return true;
    } else if (c === "]" || c === "}") {
      if (depth === 0) return false;
      depth--;
    }
  }
  return false;
}
