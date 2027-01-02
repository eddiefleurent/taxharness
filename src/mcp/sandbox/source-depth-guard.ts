import { classifyOperator, type OperatorStep, type RegexScanResult, scanRegexCandidate } from "./source-depth-tokens.js";

export const MAX_NATIVE_DEPTH = 128;

export function runSourceDepthScan(
  source: string,
  maxDepth: number,
  scanRegex: (
    source: string,
    start: number,
    baseDepth: number,
    maxDepth: number,
    wordChar: (c: string) => boolean,
    newline: (c: string) => boolean,
    whitespace: (c: string) => boolean,
  ) => RegexScanResult,
  matchOperator: (
    c: string,
    next: string,
    third: string,
    fourth: string,
    expression: boolean,
    lineBreak: boolean,
    fnKind: number,
    labelReady: boolean,
  ) => OperatorStep,
): boolean {
  interface Frame {
    close: string;
    parent: Frame | undefined;
    level: number;
    chain: number;
    unary: number;
    stmts: boolean;
    resume: number;
  }
  let frame: Frame = { close: "", parent: undefined, level: 0, chain: 0, unary: 0, stmts: true, resume: 0 };
  let i = 0;
  let template = false;
  let expression = true;
  let regexOk = true;
  let statement = true;
  let control = false;
  let exprBody = false;
  let declBody = false;
  let fnKind = 0;
  let asyncStmt = false;
  let classDecl = false;
  let property = false;
  let labelReady = false;
  let afterBlock = false;
  let afterSemi = false;
  let lineBreak = false;
  const wordChar = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_" || c === "$" || c > "\x7f";
  const digit = (c: string) => c >= "0" && c <= "9";
  const newline = (c: string) => c === "\n" || c === "\r" || c === "\u2028" || c === "\u2029";
  const whitespace = (c: string) =>
    c === " " ||
    c === "\t" ||
    c === "\f" ||
    c === "\v" ||
    c === "\u00a0" ||
    c === "\u1680" ||
    (c >= "\u2000" && c <= "\u200a") ||
    c === "\u202f" ||
    c === "\u205f" ||
    c === "\u3000" ||
    c === "\ufeff";
  const at = (index: number) => source[index] ?? "";
  const totalDepth = () => frame.level + frame.chain + frame.unary;
  const chargeChain = () => ++frame.chain + frame.level + frame.unary > maxDepth;
  const chargeUnary = () => ++frame.unary + frame.level + frame.chain > maxDepth;
  const open = (close: string, stmts: boolean, resume: number) => {
    frame = { close, parent: frame, level: totalDepth() + 1, chain: 0, unary: 0, stmts, resume };
    return frame.level > maxDepth;
  };
  const clearFlags = () => {
    statement = false;
    control = false;
    exprBody = false;
    declBody = false;
    fnKind = 0;
    asyncStmt = false;
    property = false;
    labelReady = false;
    lineBreak = false;
  };
  const setExpr = (expr: boolean, rx: boolean) => {
    expression = expr;
    regexOk = rx;
    clearFlags();
  };
  const flushDeferred = (word: string) => {
    if (afterBlock) {
      afterBlock = false;
      if (frame.stmts && word !== "else" && word !== "catch" && word !== "finally" && word !== "while") {
        frame.chain = 0;
        frame.unary = 0;
      }
    }
    if (afterSemi) {
      afterSemi = false;
      if (frame.stmts && word !== "else") {
        frame.chain = 0;
        frame.unary = 0;
      }
    }
  };
  while (i < source.length) {
    const c = at(i++);
    const next = at(i);
    if (template) {
      if (c === "\\") i++;
      else if (c === "`") {
        template = false;
        expression = false;
        regexOk = false;
      } else if (c === "$" && next === "{") {
        i++;
        if (open("}", false, 2)) return true;
        template = false;
        setExpr(true, true);
        afterBlock = false;
        afterSemi = false;
      }
      continue;
    }
    if (newline(c)) {
      lineBreak = true;
      continue;
    }
    if (whitespace(c)) continue;
    if (c === "/" && next === "/") {
      while (i < source.length && !newline(at(i))) i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i++;
      while (i < source.length && (at(i) !== "*" || at(i + 1) !== "/")) {
        if (newline(at(i))) lineBreak = true;
        i++;
      }
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      flushDeferred("");
      while (i < source.length) {
        const entry = at(i++);
        if (entry === c) break;
        if (entry === "\\") i++;
      }
      setExpr(false, false);
      continue;
    }
    if (c === "`") {
      flushDeferred("");
      template = true;
      setExpr(false, false);
      continue;
    }
    if (c === "/" && regexOk) {
      flushDeferred("");
      const scanned = scanRegex(source, i, totalDepth(), maxDepth, wordChar, newline, whitespace);
      if (scanned.exceeded) return true;
      if (scanned.closed) {
        i = scanned.nextIndex;
        setExpr(false, false);
      } else {
        frame.unary = 0;
        setExpr(true, true);
      }
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      flushDeferred("");
      if (c === "(" && !expression && !control && fnKind === 0 && chargeUnary()) return true;
      if (c === "[" && !expression && chargeUnary()) return true;
      const isDeclBlock: boolean = c === "{" && frame.stmts && (statement || declBody || classDecl);
      const isBody: boolean = isDeclBlock || (c === "{" && exprBody);
      const close = c === "(" ? ")" : c === "[" ? "]" : "}";
      const resume = c === "(" ? (control ? 1 : fnKind === 2 ? 5 : fnKind === 1 ? 4 : 0) : isDeclBlock ? 3 : 0;
      if (open(close, isBody, resume)) return true;
      if (isDeclBlock) classDecl = false;
      setExpr(true, true);
      statement = isBody;
      continue;
    }
    if (c === frame.close && frame.parent) {
      flushDeferred("");
      const resume = frame.resume;
      frame = frame.parent;
      template = resume === 2;
      const nextExpr = resume === 1 || resume === 3;
      setExpr(nextExpr, nextExpr);
      statement = nextExpr;
      exprBody = (resume === 0 && c === ")") || resume === 4;
      declBody = resume === 5;
      afterBlock = resume === 3;
      afterSemi = false;
      continue;
    }
    if (wordChar(c)) {
      let word = c;
      while (i < source.length && (wordChar(at(i)) || digit(at(i))) && !whitespace(at(i)) && !newline(at(i))) word += at(i++);
      if (property) {
        setExpr(false, false);
        afterBlock = false;
        afterSemi = false;
        continue;
      }
      flushDeferred(word);
      const infixWord = word === "in" || word === "instanceof";
      if (lineBreak && !expression && !infixWord && word !== "else" && frame.stmts) {
        frame.chain = 0;
        frame.unary = 0;
        statement = true;
        classDecl = false;
      }
      if (fnKind > 0) {
        const savedFn = fnKind;
        setExpr(false, false);
        fnKind = savedFn;
        continue;
      }
      const prevStatement = statement;
      if (word === "async") {
        setExpr(false, false);
        asyncStmt = prevStatement;
        labelReady = frame.stmts && prevStatement;
        continue;
      }
      if (word === "function") {
        const nextFnKind = frame.stmts && (prevStatement || asyncStmt) ? 2 : 1;
        setExpr(false, false);
        fnKind = nextFnKind;
        continue;
      }
      if (word === "class") {
        if (frame.stmts && prevStatement) classDecl = true;
        setExpr(false, false);
        continue;
      }
      const isControl = word === "if" || word === "while" || word === "for" || word === "with" || word === "switch" || word === "catch";
      const isStmtWord = word === "else" || word === "do" || word === "try" || word === "finally";
      const isExprWord = word === "return" || word === "throw" || word === "case";
      const isUnaryWord = word === "delete" || word === "void" || word === "typeof" || word === "new";
      if (isControl || isStmtWord) {
        setExpr(true, true);
        control = isControl;
        statement = isStmtWord || word === "catch";
        if (word !== "finally" && chargeChain()) return true;
      } else if (isExprWord) {
        frame.unary = 0;
        setExpr(true, true);
      } else if (isUnaryWord || infixWord) {
        setExpr(true, true);
        if (chargeUnary()) return true;
      } else if (word === "await") {
        setExpr(true, false);
        if (chargeUnary()) return true;
      } else if (word === "yield") {
        setExpr(true, false);
        if (chargeChain()) return true;
      } else {
        setExpr(false, false);
        labelReady =
          frame.stmts &&
          prevStatement &&
          word !== "const" &&
          word !== "let" &&
          word !== "var" &&
          word !== "break" &&
          word !== "continue" &&
          word !== "debugger" &&
          word !== "default";
      }
      continue;
    }
    if (digit(c)) {
      flushDeferred("");
      while (i < source.length && (digit(at(i)) || wordChar(at(i))) && !whitespace(at(i)) && !newline(at(i))) i++;
      setExpr(false, false);
      continue;
    }
    if (c === ";") {
      if (frame.stmts) {
        frame.unary = 0;
        afterSemi = true;
        classDecl = false;
      } else {
        frame.chain = 0;
        frame.unary = 0;
        afterSemi = false;
      }
      afterBlock = false;
      setExpr(true, true);
      statement = frame.stmts;
      continue;
    }
    if (c === ",") {
      flushDeferred("");
      frame.chain = 0;
      frame.unary = 0;
      setExpr(true, true);
      continue;
    }
    flushDeferred("");
    const savedFn = fnKind;
    const step = matchOperator(c, next, at(i + 1), at(i + 2), expression, lineBreak, fnKind, labelReady);
    i += step.skip;
    if (step.charge === 2 && chargeChain()) return true;
    if (step.charge === 1 && chargeUnary()) return true;
    if (step.resetUnary) frame.unary = 0;
    setExpr(step.expr, step.regexOk);
    property = step.property;
    exprBody = step.exprBody;
    statement = step.statement;
    if (step.keepFn) fnKind = savedFn;
  }
  return false;
}

export function sourceExceedsDepth(source: string, maxDepth: number): boolean {
  return runSourceDepthScan(source, maxDepth, scanRegexCandidate, classifyOperator);
}
