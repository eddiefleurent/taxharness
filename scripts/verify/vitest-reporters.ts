export interface ReporterTerminal {
  isTTY: boolean;
  term: string | undefined;
}

export function resolveReporters<T>(defaults: readonly T[], terminal: ReporterTerminal): (T | "dot")[] {
  const interactive = terminal.isTTY && terminal.term !== "dumb";
  return defaults.map((reporter) => (reporter === "default" && !interactive ? "dot" : reporter));
}
