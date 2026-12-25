"""Quality guard ensuring anchored modules pin behavioral logic rather than signatures or imports."""

from __future__ import annotations

import re

_ALNUM_RE = re.compile(r"[A-Za-z0-9]")
_IMPORT_RE = re.compile(r"^import(?:\s|[{*\"'])")
_REEXPORT_RE = re.compile(r"^export\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][\w$]*)?|\{[^}]*\})\s+from\b", re.DOTALL)
_FUNC_PREFIX_RE = re.compile(
    r"^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\b(?:\s*\*\s*(?:[A-Za-z_$][\w$]*)?|\s+[A-Za-z_$][\w$]*)?"
)
_FUNC_EXPR_START_RE = re.compile(r"^(?:async\s+)?function\b")
_VAR_DECL_PREFIX_RE = re.compile(r"^(?:export\s+)?(?:const|let|var)\b")
_TYPE_OR_AMBIENT_RE = re.compile(r"^(?:export\s+(?:default\s+)?)?(?:declare|type|interface)\s+[A-Za-z_$][\w$]*")
_CONTROL_OPEN_RE = re.compile(r"^(?:else\s+)?(?:if|for|while|switch)\s*\(.+\)\s*\{$", re.DOTALL)
_BARE_CONTROL_RE = re.compile(r"^(?:return|break|continue|debugger|throw|yield)\s*;?$")
_EMPTY_BLOCK_RE = re.compile(r"^\{\s*(?:;\s*)*\}\s*;?$")
_ARROW_HEADER_RE = re.compile(r"=>\s*(?:\{(?:\s*;)*\s*\}?\s*;?)?$")
_DANGLING_ASSIGNMENT_RE = re.compile(r"(?:(?:<<|>>>?)=|(?:^|[^=!<>])=)$")
_DANGLING_COMPARISON_RE = re.compile(r"(?:===?|!==?|<=|>=)$")
_DANGLING_ARITH_RE = re.compile(r"(?:(?<!\+)\+|(?<!-)-|\*{1,2}|/|%|(?<!&)&(?!&)|(?<!\|)\|(?!\|)|\^)$")
_CASE_LABEL_RE = re.compile(r"^(?:case\b.+|default)\s*:$", re.DOTALL)
_DECL_OR_RETURN_START_RE = re.compile(r"^(?:(?:export\s+)?(?:const|let|var)|return)\b")
_BARE_OPERAND_RE = re.compile(r"^[!~+-]*\s*(?:[A-Za-z_$][\w$]*|\d[\d_]*n?)$")
_BARE_ARITH_OPERAND_RE = re.compile(r"^[!~+-]*\s*(?:[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*|\d[\d_]*n?)$")
_RETURN_TYPE_BRACE_PREV = frozenset(":|&?,(")
_OPEN_TO_CLOSE = {"(": ")", "[": "]", "{": "}", "<": ">"}

_HARD_REJECT_REASONS: dict[str, str] = {
    "vacuous_stub": "pins a vacuous or empty anchor without behavioral logic",
    "import": "pins an import-only or re-export anchor",
    "dangling_assignment": "pins a dangling assignment anchor without a right-hand expression",
    "arrow_header": "pins an arrow-function header anchor without a body",
    "bare_declaration": "pins a bare declaration or type-only anchor without behavioral logic",
    "dangling_operator": "pins a dangling operator anchor without a right-hand operand",
}


class AnchorDrift(Exception):
    pass


def _step_literal_or_template(
    text: str, i: int, quote: str | None, escaped: bool, template_braces: list[int]
) -> tuple[bool, int, str | None, bool]:
    ch, n = text[i], len(text)
    if quote is not None:
        if escaped:
            return True, i + 1, quote, False
        if ch == "\\":
            return True, i + 1, quote, True
        if quote == "`" and ch == "$" and i + 1 < n and text[i + 1] == "{":
            template_braces.append(1)
            return True, i + 2, None, False
        return True, i + 1, (None if ch == quote else quote), False
    if ch in "'\"`":
        return True, i + 1, ch, False
    if template_braces:
        if ch == "{":
            template_braces[-1] += 1
        elif ch == "}":
            template_braces[-1] -= 1
            if template_braces[-1] == 0:
                template_braces.pop()
                return True, i + 1, "`", False
    return False, i, quote, escaped


def _strip_comments_and_whitespace(snippet: str) -> str:
    """Strip JS/TS comments outside string/template literals and trim outer whitespace."""
    out: list[str] = []
    quote: str | None = None
    escaped = False
    template_braces: list[int] = []
    i, n = 0, len(snippet)
    while i < n:
        ch = snippet[i]
        if quote is None and ch == "/" and i + 1 < n and snippet[i + 1] == "/":
            i += 2
            while i < n and snippet[i] != "\n":
                i += 1
            continue
        if quote is None and ch == "/" and i + 1 < n and snippet[i + 1] == "*":
            i += 2
            while i + 1 < n and not (snippet[i] == "*" and snippet[i + 1] == "/"):
                i += 1
            i = i + 2 if i + 1 < n else n
            out.append(" ")
            continue
        handled, next_i, quote, escaped = _step_literal_or_template(snippet, i, quote, escaped, template_braces)
        if handled:
            out.append(snippet[i:next_i])
            i = next_i
            continue
        out.append(ch)
        i += 1
    return "".join(out).strip()


def _consume_balanced(text: str, start: int, open_ch: str, close_ch: str) -> int | None:
    depth, quote, escaped, template_braces = 0, None, False, []
    i, n = start, len(text)
    while i < n:
        handled, next_i, quote, escaped = _step_literal_or_template(text, i, quote, escaped, template_braces)
        if handled:
            i = next_i
            continue
        ch = text[i]
        if open_ch == "<" and ch == "=" and i + 1 < n and text[i + 1] == ">":
            i += 2
            continue
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return None


def _find_top_level_assignment_eq(text: str, start: int = 0) -> int | None:
    quote: str | None = None
    escaped, template_braces, after_generic = False, [], False
    i, n = start, len(text)
    while i < n:
        handled, next_i, quote, escaped = _step_literal_or_template(text, i, quote, escaped, template_braces)
        if handled:
            i, after_generic = next_i, False
            continue
        ch = text[i]
        if ch in _OPEN_TO_CLOSE:
            nxt = _consume_balanced(text, i, ch, _OPEN_TO_CLOSE[ch])
            if nxt is None:
                return None
            i, after_generic = nxt, (ch == "<")
            continue
        if ch == "=":
            prev_ch = text[i - 1] if i > 0 else ""
            next_ch = text[i + 1] if i + 1 < n else ""
            if next_ch not in (">", "=") and (after_generic or prev_ch not in ("=", "!", "<", ">")):
                return i
            if next_ch == ">":
                i, after_generic = i + 2, False
                continue
        i, after_generic = i + 1, False
    return None


def _skip_ws(text: str, i: int) -> int:
    n = len(text)
    while i < n and text[i].isspace():
        i += 1
    return i


def _classify_function_header(snippet: str) -> str | None:
    """Return 'function_header' or 'vacuous_stub' for bodyless function declarations, else None."""
    m = _FUNC_PREFIX_RE.match(snippet)
    if not m:
        return None
    n, i = len(snippet), _skip_ws(snippet, m.end())
    if i == n:
        return "function_header"
    if snippet[i] == "<":
        nxt = _consume_balanced(snippet, i, "<", ">")
        if nxt is None:
            return "function_header"
        i = _skip_ws(snippet, nxt)
    if i == n:
        return "function_header"
    if snippet[i] != "(":
        return None
    nxt = _consume_balanced(snippet, i, "(", ")")
    if nxt is None:
        return "function_header"
    i = _skip_ws(snippet, nxt)
    if i == n:
        return "function_header"
    if snippet[i] != ":":
        rest = snippet[i:]
        if rest in (";", "{"):
            return "function_header"
        return "vacuous_stub" if _EMPTY_BLOCK_RE.match(rest) else None
    return _classify_function_return_type(snippet, i + 1)


def _classify_function_return_type(snippet: str, i: int) -> str | None:
    n, last_non_ws = len(snippet), ":"
    while i < n:
        ch = snippet[i]
        if ch.isspace():
            i += 1
        elif ch in "([<":
            nxt = _consume_balanced(snippet, i, ch, _OPEN_TO_CLOSE[ch])
            if nxt is None:
                return "function_header"
            i, last_non_ws = nxt, _OPEN_TO_CLOSE[ch]
        elif ch == "{":
            after = snippet[i + 1 :].strip()
            if after == "":
                return "function_header"
            if _EMPTY_BLOCK_RE.match(snippet[i:]):
                return "function_header" if last_non_ws in _RETURN_TYPE_BRACE_PREV else "vacuous_stub"
            end_brace = _consume_balanced(snippet, i, "{", "}")
            if end_brace is None:
                return "function_header" if last_non_ws in _RETURN_TYPE_BRACE_PREV else None
            if last_non_ws in _RETURN_TYPE_BRACE_PREV:
                i, last_non_ws = end_brace, "}"
                continue
            return None
        else:
            last_non_ws, i = ch, i + 1
    return "function_header"


def _classify_assigned_function_expr(snippet: str) -> str | None:
    eq_idx = _find_top_level_assignment_eq(snippet)
    if eq_idx is None:
        return None
    rhs = snippet[eq_idx + 1 :].strip()
    return _classify_function_header(rhs) if _FUNC_EXPR_START_RE.match(rhs) else None


def _is_dangling_assignment(snippet: str) -> bool:
    if _DANGLING_ASSIGNMENT_RE.search(snippet):
        return True
    m = _VAR_DECL_PREFIX_RE.match(snippet)
    return bool(m and snippet.endswith(">=") and _find_top_level_assignment_eq(snippet[:-1], m.end()) is None)


def _is_bare_declaration(snippet: str) -> bool:
    if _TYPE_OR_AMBIENT_RE.match(snippet):
        return True
    m = _VAR_DECL_PREFIX_RE.match(snippet)
    return bool(m and _find_top_level_assignment_eq(snippet, m.end()) is None)


def _classify_dangling_operator(snippet: str) -> str | None:
    if _DANGLING_COMPARISON_RE.search(snippet) or snippet.endswith(("?", "?.")):
        return "dangling_operator"
    if snippet.endswith(":") and not _CASE_LABEL_RE.match(snippet):
        return "dangling_operator"
    if snippet.endswith(("&&", "||")):
        before = snippet[:-2].strip()
        if not before or _DECL_OR_RETURN_START_RE.match(before) or _find_top_level_assignment_eq(before) is not None or _BARE_OPERAND_RE.match(before):
            return "dangling_operator"
        return "trailing_operator"
    if _DANGLING_ARITH_RE.search(snippet):
        before = snippet[: -(2 if snippet.endswith("**") else 1)].strip()
        if not before or _DECL_OR_RETURN_START_RE.match(before) or _find_top_level_assignment_eq(before) is not None or _BARE_ARITH_OPERAND_RE.match(before):
            return "dangling_operator"
        return "trailing_operator"
    return None


def _unclosed_container_opening(snippet: str) -> bool:
    if _CONTROL_OPEN_RE.match(snippet) or not snippet or snippet[-1] not in "([{":
        return False
    opens, closes = 0, 0
    quote: str | None = None
    escaped, template_braces = False, []
    i, n = 0, len(snippet)
    while i < n:
        handled, next_i, quote, escaped = _step_literal_or_template(snippet, i, quote, escaped, template_braces)
        if handled:
            i = next_i
            continue
        if snippet[i] in "([{":
            opens += 1
        elif snippet[i] in ")]}":
            closes += 1
        i += 1
    return opens > closes


def classify_anchor_snippet(snippet: str) -> str:
    """Classify an anchor snippet as behavioral or a specific weak/rejected category."""
    stripped = _strip_comments_and_whitespace(snippet)
    if not stripped or not _ALNUM_RE.search(stripped) or _BARE_CONTROL_RE.match(stripped):
        return "vacuous_stub"
    if _IMPORT_RE.match(stripped) or _REEXPORT_RE.match(stripped):
        return "import"
    func_cat = _classify_function_header(stripped) or _classify_assigned_function_expr(stripped)
    if func_cat is not None:
        return func_cat
    if _ARROW_HEADER_RE.search(stripped):
        return "arrow_header"
    if _is_dangling_assignment(stripped):
        return "dangling_assignment"
    if _is_bare_declaration(stripped):
        return "bare_declaration"
    op_cat = _classify_dangling_operator(stripped)
    if op_cat is not None:
        return op_cat
    if _unclosed_container_opening(stripped):
        return "unclosed_container"
    return "behavioral"


def check_anchor_quality(ordered: dict[str, list[str]]) -> None:
    """Reject import-only, vacuous, bare-declaration, dangling, arrow-header, and weak-only anchor sets."""
    for rel, snippets in ordered.items():
        if not snippets:
            raise AnchorDrift(f"quality: {rel} has no anchors")
        categories = [classify_anchor_snippet(snippet) for snippet in snippets]
        for category, reason in _HARD_REJECT_REASONS.items():
            if category in categories:
                raise AnchorDrift(f"quality: {rel} {reason}")
        if all(category != "behavioral" for category in categories):
            joined = ", ".join(sorted(set(categories)))
            raise AnchorDrift(f"quality: {rel} only pins weak anchors ({joined})")


def self_test_anchor_quality(ordered: dict[str, list[str]], state_ordered: dict[str, list[str]]) -> None:
    check_anchor_quality(ordered)
    check_anchor_quality(state_ordered)
    b = "const totalDepreciationCents = sumSafeCents([section179AllowedCents, bonusDepreciationCents, macrsDepreciationCents]);"
    bad_cases = (
        ("empty", []), ("comment-only", ["// just a comment"]), ("empty-block", ["{}"]),
        ("bare-return", ["return;"]), ("bare-break", ["break;"]),
        ("empty-fn", ["export function foo(x: number): void {}"]),
        ("empty-fn-comment", ["const f = function () { /* stub */ };"]),
        ("empty-fn-expr", ["const foo = function (cb: (x: number) => number): { a: number } {};"]),
        ("import-only", ['import { sumSafeCents } from "./core/money.js";']),
        ("import-comment-glue", ['import/*c*/sumSafeCents from "./core/money.js";']),
        ("reexport", ['export { sumSafeCents } from "./core/money.js";']),
        ("reexport-ns", ['export * as ns from "./money.js";']),
        ("mixed-import", ['import { sumSafeCents } from "./core/money.js";', b]),
        ("sig-only", ["export function calculatePublicSafety402l(", "export function evaluateClergyTax(input: ClergyTaxInput): void {"]),
        ("multiline-sig", ["export function evaluate(\n  input: TaxInput,\n): {\n  total: number;\n}"]),
        ("generic-sig", ["export function mapItems<T extends Record<string, number>>(cb: (x: T) => T): T"]),
        ("unclosed-only", ["const totalExcludedReceiptsCents = sumSafeCents([", "export const SHORT_TERM_LINE_BOXES = ["]),
        ("dangling-const", ["const section179ReducedDollarLimitCents ="]), ("dangling-let", ["let remainingCents ="]),
        ("dangling-shift", ["mask <<="]), ("dangling-generic-eq", ["export const table: Record<string, number>="]),
        ("dangling-comment", ["const section179ReducedDollarLimitCents = // trailing comment"]),
        ("mixed-dangling", ["const section179ReducedDollarLimitCents =", b]),
        ("bare-const", ["const totalCents;"]), ("bare-let", ["let remainingCents: number;"]),
        ("bare-fn-type", ["export let formatter: (cents: number) => string;"]),
        ("type-only", ["export type TaxResult = { totalCents: number };"]),
        ("arrow-only", ["const scheduleALine = (cents: number): number =>"]),
        ("arrow-brace", ["const scheduleALine = (cents: number): number => {"]),
        ("arrow-empty", ["const scheduleALine = (cents: number): void => {}"]),
        ("arrow-generic", ["export const identity = <T extends Record<string, number>>(x: T): T =>"]),
        ("arrow-generic-brace", ["export const identity = <T>(x: T): T => {"]),
        ("arrow-multiline", ["export const fn = (\n  a: number,\n  b: string,\n): {\n  total: number;\n} =>"]),
        ("arrow-bare", ["(x) =>"]), ("arrow-comment", ["export const form1099GDedupKey = (f: Form1099G): string => /* body */"]),
        ("mixed-arrow", ["const scheduleALine = (cents: number): number =>", b]),
        ("mixed-arrow-brace", ["const scheduleALine = (cents: number): number => {", b]),
        ("dangling-q", ["const x = flag ?"]), ("dangling-colon", ["flag ? a :"]), ("dangling-nullish", ["const x = a ??"]),
        ("dangling-cmp", ["a ==="]), ("dangling-decl-and", ["const ok = a &&"]), ("dangling-decl-arith", ["const sum = a +"]),
        ("dangling-bare-arith", ["foo +"]), ("dangling-expr-arith-only", ["a + b *"]),
        ("dangling-bare-or", ["flag ||"]), ("trailing-logic-only", ['lot.source === "crypto" &&']),
    )
    for label, snippets in bad_cases:
        try:
            check_anchor_quality({"synthetic.ts": snippets})
        except AnchorDrift as exc:
            if "quality:" not in str(exc):
                raise
        else:
            raise AnchorDrift(f"self-test: weak anchor set `{label}` was accepted")
    good_cases = (
        ["const cap = Math.min(remaining[owner], premiumsCents, baseTaxableCents);"],
        ["export const Box12EntrySchema = z.object({ code: z.string(), amountCents: NonNegativeCentsSchema });"],
        ["if (!travel.awayFromTaxHome || !travel.primarilyBusiness) {"],
        ["a == b", "a === b", "a != b", "a !== b", "a <= b", "a >= b"],
        ["(x) => x + 1", "const scheduleALine = (cents: number): number => applyRationalRate(cents, num, den);"],
        ["const apply = (x: number): number => { return x + 1; };"],
        ["export function compute(x: number): { total: number } { return { total: x }; }"],
        ["export const table: Record<string, number>= buildTable();"],
        ['type: "schedule-c",', "const x = functionCall(a, b);"],
        ['case "halfUp":', 'const url = "https://example.com";'],
        ["export function evaluateStatutoryExclusions(", "const totalExcludedReceiptsCents = sumSafeCents([\n  a,\n  b,\n]);"],
        ['lot.source === "crypto" &&', b],
    )
    for snippets in good_cases:
        check_anchor_quality({"synthetic.ts": snippets})


if __name__ == "__main__":
    import sys
    from anchor_definitions import _ordered
    from coverage_ratchet import state_anchors

    if sys.argv[1:] == ["--self-test"]:
        self_test_anchor_quality(_ordered(), state_anchors())
        print("anchor quality self-test: ok")
    elif not sys.argv[1:]:
        check_anchor_quality(_ordered())
        check_anchor_quality(state_anchors())
        print("anchor quality: ok")
    else:
        raise SystemExit("usage: anchor_quality.py [--self-test]")
