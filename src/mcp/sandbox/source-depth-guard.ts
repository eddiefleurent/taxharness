export const MAX_NATIVE_DEPTH = 128;

export function sourceExceedsDepth(source: string, maxDepth: number): boolean {
  interface Frame {
    close: string;
    parent?: Frame;
    level: number;
    cost: number;
    resume: number;
  }
  let frame: Frame = { close: "", level: 0, cost: 0, resume: 0 };
  let i = 0;
  let template = false;
  let expression = true;
  let statement = true;
  let control = false;
  let block = false;
  let property = false;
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
  const open = (close: string, resume: number) => {
    frame = { close, parent: frame, level: frame.level + frame.cost + 1, cost: 0, resume };
    return frame.level > maxDepth;
  };
  while (i < source.length) {
    const c = at(i++);
    const next = at(i);
    if (template) {
      if (c === "\\") i++;
      else if (c === "`") {
        template = false;
        expression = false;
      } else if (c === "$" && next === "{") {
        i++;
        if (open("}", 2)) return true;
        template = false;
        expression = true;
        statement = false;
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
      while (i < source.length) {
        const entry = at(i++);
        if (entry === c) break;
        if (entry === "\\") i++;
      }
      expression = false;
    } else if (c === "`") {
      template = true;
      expression = false;
    } else if (c === "/" && expression) {
      let inClass = false;
      let depth = 0;
      let cursor = i;
      let peak = 0;
      while (cursor < source.length && !newline(at(cursor))) {
        const entry = at(cursor++);
        if (entry === "\\") cursor++;
        else if (entry === "[") inClass = true;
        else if (entry === "]") inClass = false;
        else if (!inClass && entry === "/") {
          if (peak > maxDepth) return true;
          i = cursor;
          while (i < source.length && wordChar(at(i)) && !whitespace(at(i)) && !newline(at(i))) i++;
          expression = false;
          break;
        } else if (!inClass && entry === "(") {
          if (++depth > peak) peak = depth;
        } else if (!inClass && entry === ")") depth--;
      }
      if (i < cursor && ++frame.cost + frame.level > maxDepth) return true;
    } else if (c === "(" || c === "[" || c === "{") {
      const isBlock: boolean = c === "{" && (statement || block);
      if (!expression && c !== "{" && ++frame.cost + frame.level > maxDepth) return true;
      if (open(c === "(" ? ")" : c === "[" ? "]" : "}", c === "(" && control ? 1 : isBlock ? 3 : c === "(" ? 4 : 0)) return true;
      expression = true;
      statement = isBlock;
      control = false;
      block = false;
      property = false;
      lineBreak = false;
      continue;
    } else if (c === frame.close && frame.parent) {
      const resume = frame.resume;
      frame = frame.parent;
      template = resume === 2;
      expression = resume === 1 || resume === 3;
      statement = expression;
      control = false;
      block = resume === 4;
      property = false;
      lineBreak = false;
      continue;
    } else if (wordChar(c)) {
      let word = c;
      while (i < source.length && (wordChar(at(i)) || digit(at(i))) && !whitespace(at(i)) && !newline(at(i))) word += at(i++);
      if (property) {
        property = false;
        expression = false;
        statement = false;
        lineBreak = false;
        continue;
      }
      const infixWord = word === "in" || word === "of" || word === "instanceof";
      if (lineBreak && !expression && !infixWord && word !== "else" && (frame.close === "" || frame.resume === 3)) {
        frame.cost = 0;
      }
      control = word === "if" || word === "while" || word === "for" || word === "with" || word === "switch" || word === "catch";
      statement = word === "else" || word === "do" || word === "try" || word === "finally";
      expression =
        statement ||
        control ||
        word === "return" ||
        word === "throw" ||
        word === "case" ||
        word === "delete" ||
        word === "void" ||
        word === "typeof" ||
        word === "new" ||
        word === "await" ||
        word === "yield" ||
        infixWord;
      if ((control || expression) && ++frame.cost + frame.level > maxDepth) return true;
      block = false;
      lineBreak = false;
      continue;
    } else if (digit(c)) {
      while (i < source.length && (digit(at(i)) || wordChar(at(i))) && !whitespace(at(i)) && !newline(at(i))) i++;
      expression = false;
    } else if (c === ";" || c === ",") {
      frame.cost = 0;
      expression = true;
      statement = c === ";";
      control = false;
      block = false;
      property = false;
      lineBreak = false;
      continue;
    } else {
      if (++frame.cost + frame.level > maxDepth) return true;
      block = c === "=" && next === ">";
      if (block) i++;
      const spread = c === "." && next === "." && at(i + 1) === ".";
      if (spread) i += 2;
      if ((c === "+" || c === "-") && next === c) i++;
      else expression = c !== "." || spread;
      property = c === "." && !spread;
      statement = false;
      control = false;
      lineBreak = false;
      continue;
    }
    statement = false;
    control = false;
    block = false;
    property = false;
    lineBreak = false;
  }
  return false;
}
