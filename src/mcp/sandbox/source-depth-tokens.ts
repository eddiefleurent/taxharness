export interface RegexScanResult {
  exceeded: boolean;
  closed: boolean;
  nextIndex: number;
}

export interface OperatorStep {
  skip: number;
  charge: number;
  resetUnary: boolean;
  expr: boolean;
  regexOk: boolean;
  property: boolean;
  exprBody: boolean;
  statement: boolean;
  keepFn: boolean;
}

export function scanRegexCandidate(
  source: string,
  start: number,
  baseDepth: number,
  maxDepth: number,
  wordChar: (c: string) => boolean,
  newline: (c: string) => boolean,
  whitespace: (c: string) => boolean,
): RegexScanResult {
  const at = (index: number) => source[index] ?? "";
  let inClass = false;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let peak = 0;
  let cursor = start;
  let closed = false;
  while (cursor < source.length && !newline(at(cursor))) {
    const entry = at(cursor++);
    if (entry === "\\") {
      if (cursor < source.length && !newline(at(cursor))) cursor++;
      continue;
    }
    if (entry === "(") {
      if (++paren > peak) peak = paren;
    } else if (entry === ")") {
      if (paren > 0) paren--;
    } else if (entry === "[") {
      if (++bracket > peak) peak = bracket;
      inClass = true;
    } else if (entry === "]") {
      if (bracket > 0) bracket--;
      inClass = false;
    } else if (entry === "{") {
      if (++brace > peak) peak = brace;
    } else if (entry === "}") {
      if (brace > 0) brace--;
    } else if (!inClass && entry === "/") {
      closed = true;
      break;
    }
    if (baseDepth + peak > maxDepth) return { exceeded: true, closed: false, nextIndex: start };
  }
  if (!closed) return { exceeded: false, closed: false, nextIndex: start };
  if (baseDepth + peak > maxDepth) return { exceeded: true, closed: false, nextIndex: start };
  let nextIndex = cursor;
  while (nextIndex < source.length && wordChar(at(nextIndex)) && !whitespace(at(nextIndex)) && !newline(at(nextIndex))) {
    nextIndex++;
  }
  return { exceeded: false, closed: true, nextIndex };
}

export function classifyOperator(
  c: string,
  next: string,
  third: string,
  fourth: string,
  expression: boolean,
  lineBreak: boolean,
  fnKind: number,
  labelReady: boolean,
): OperatorStep {
  const digit = (ch: string) => ch >= "0" && ch <= "9";
  const make = (
    skip: number,
    charge: number,
    resetUnary: boolean,
    expr: boolean,
    regexOk: boolean,
    property: boolean,
    exprBody: boolean,
    statement: boolean,
    keepFn: boolean,
  ): OperatorStep => ({ skip, charge, resetUnary, expr, regexOk, property, exprBody, statement, keepFn });
  const op2 = c + next;
  const op3 = op2 + third;
  if (op3 === "...") return make(2, 0, false, true, true, false, false, false, false);
  if (c === ".") return make(0, 0, false, false, false, !digit(next), false, false, false);
  if (op2 === "?." && !digit(third)) return make(1, 0, false, false, false, true, false, false, false);
  if (op2 === "=>") return make(1, 2, true, true, true, false, true, false, false);
  if (c === "*" && fnKind > 0) return make(0, 0, false, false, false, false, false, false, true);
  if (op3 === ">>>" && fourth === "=") return make(3, 2, true, true, true, false, false, false, false);
  if (third === "=" && (op2 === "<<" || op2 === ">>" || op2 === "**" || op2 === "&&" || op2 === "||" || op2 === "??")) {
    return make(2, 2, true, true, true, false, false, false, false);
  }
  if (op3 === "===" || op3 === "!==" || op3 === ">>>") return make(2, 0, true, true, true, false, false, false, false);
  if (
    op2 === "==" ||
    op2 === "!=" ||
    op2 === "<=" ||
    op2 === ">=" ||
    op2 === "<<" ||
    op2 === ">>" ||
    op2 === "&&" ||
    op2 === "||" ||
    op2 === "??"
  ) {
    return make(1, 0, true, true, true, false, false, false, false);
  }
  if (op2 === "**") return make(1, 1, false, true, true, false, false, false, false);
  if (next === "=" && (c === "+" || c === "-" || c === "*" || c === "/" || c === "%" || c === "&" || c === "^" || c === "|")) {
    return make(1, 2, true, true, true, false, false, false, false);
  }
  if (op2 === "++" || op2 === "--") {
    const isPrefix = expression || lineBreak;
    return make(1, isPrefix ? 1 : 0, false, isPrefix, isPrefix, false, false, false, false);
  }
  if (c === "=" || c === "?") return make(0, 2, true, true, true, false, false, false, false);
  if (c === ":") return make(0, labelReady ? 2 : 0, true, true, true, false, false, labelReady, false);
  if (c === "!" || c === "~") return make(0, 1, false, true, true, false, false, false, false);
  if (c === "+" || c === "-") return make(0, expression ? 1 : 0, !expression, true, true, false, false, false, false);
  if (c === "*" || c === "/" || c === "%" || c === "<" || c === ">" || c === "&" || c === "^" || c === "|") {
    return make(0, 0, true, true, true, false, false, false, false);
  }
  return make(0, 0, false, false, false, false, false, false, false);
}
