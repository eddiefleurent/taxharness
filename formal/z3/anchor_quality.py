"""Quality guard ensuring anchored modules pin behavioral logic rather than signatures or imports."""

from __future__ import annotations

import re

_IMPORT_RE = re.compile(r"^import(?:\s|[{*\"'])")
_FUNC_HEADER_RE = re.compile(
    r"^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+[A-Za-z_$][\w$]*"
    r"\s*(?:<[^>{}]*>)?\s*\([^)]*\)?(?:\s*:\s*[^{]+)?\s*\{?$"
)
_CONTROL_OPEN_RE = re.compile(r"^(?:else\s+)?(?:if|for|while|switch)\s*\(.+\)\s*\{$", re.DOTALL)
_DANGLING_ASSIGNMENT_RE = re.compile(r"(?:^|[^=!<>])=$")


class AnchorDrift(Exception):
    pass


def _strip_comments_and_whitespace(snippet: str) -> str:
    """Strip JS/TS comments outside string/template literals and trim outer whitespace."""
    out: list[str] = []
    quote: str | None = None
    escaped = False
    i = 0
    n = len(snippet)
    while i < n:
        ch = snippet[i]
        if quote is not None:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            i += 1
            continue
        if ch in "'\"`":
            quote = ch
            out.append(ch)
            i += 1
            continue
        if ch == "/" and i + 1 < n and snippet[i + 1] == "/":
            i += 2
            while i < n and snippet[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and snippet[i + 1] == "*":
            i += 2
            while i + 1 < n and not (snippet[i] == "*" and snippet[i + 1] == "/"):
                i += 1
            i = i + 2 if i + 1 < n else n
            continue
        out.append(ch)
        i += 1
    return "".join(out).strip()


def _unclosed_container_opening(snippet: str) -> bool:
    if _CONTROL_OPEN_RE.match(snippet):
        return False
    if not snippet or snippet[-1] not in "([{":
        return False
    opens = 0
    closes = 0
    quote: str | None = None
    escaped = False
    for ch in snippet:
        if quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch in "'\"`":
            quote = ch
        elif ch in "([{":
            opens += 1
        elif ch in ")]}":
            closes += 1
    return opens > closes


def classify_anchor_snippet(snippet: str) -> str:
    """Return 'import', 'function_header', 'unclosed_container', 'dangling_assignment', 'arrow_header', or 'behavioral'."""
    stripped = _strip_comments_and_whitespace(snippet)
    if _IMPORT_RE.match(stripped):
        return "import"
    if _FUNC_HEADER_RE.match(stripped):
        return "function_header"
    if _unclosed_container_opening(stripped):
        return "unclosed_container"
    if stripped.endswith("=>"):
        return "arrow_header"
    if _DANGLING_ASSIGNMENT_RE.search(stripped):
        return "dangling_assignment"
    return "behavioral"


def check_anchor_quality(ordered: dict[str, list[str]]) -> None:
    """Reject import-only, dangling-assignment, arrow-header, and weak-only anchor sets."""
    for rel, snippets in ordered.items():
        if not snippets:
            raise AnchorDrift(f"quality: {rel} has no anchors")
        categories = [classify_anchor_snippet(snippet) for snippet in snippets]
        if "import" in categories:
            raise AnchorDrift(f"quality: {rel} pins an import-only anchor")
        if "dangling_assignment" in categories:
            raise AnchorDrift(f"quality: {rel} pins a dangling assignment anchor without a right-hand expression")
        if "arrow_header" in categories:
            raise AnchorDrift(f"quality: {rel} pins an arrow-function header anchor without a body")
        if all(category != "behavioral" for category in categories):
            joined = ", ".join(sorted(set(categories)))
            raise AnchorDrift(f"quality: {rel} only pins weak anchors ({joined})")


def self_test_anchor_quality(ordered: dict[str, list[str]], state_ordered: dict[str, list[str]]) -> None:
    check_anchor_quality(ordered)
    check_anchor_quality(state_ordered)
    bad_cases = (
        ("empty", []),
        ("import-only", ['import { sumSafeCents } from "./core/money.js";']),
        (
            "mixed-with-import",
            [
                'import { sumSafeCents } from "./core/money.js";',
                "const total = sumSafeCents([a, b]);",
            ],
        ),
        (
            "signature-only",
            [
                "export function calculatePublicSafety402l(",
                "export function evaluateClergyTax(input: ClergyTaxInput): void {",
            ],
        ),
        (
            "unclosed-container-only",
            [
                "const totalExcludedReceiptsCents = sumSafeCents([",
                "export const SHORT_TERM_LINE_BOXES = [",
            ],
        ),
        (
            "signature-and-container-only",
            [
                "export function evaluateStatutoryExclusions(",
                "const totalExcludedReceiptsCents = sumSafeCents([",
            ],
        ),
        (
            "dangling-assignment-only",
            [
                "const section179ReducedDollarLimitCents =",
            ],
        ),
        (
            "dangling-assignment-with-comment",
            [
                "const section179ReducedDollarLimitCents = // trailing comment",
            ],
        ),
        (
            "mixed-with-dangling-assignment",
            [
                "const section179ReducedDollarLimitCents =",
                "const totalDepreciationCents = sumSafeCents([section179AllowedCents, bonusDepreciationCents, macrsDepreciationCents]);",
            ],
        ),
        (
            "arrow-header-only",
            [
                "const scheduleALine = (cents: number): number =>",
            ],
        ),
        (
            "arrow-header-with-comment",
            [
                "export const form1099GDedupKey = (f: Form1099G): string => /* body */",
            ],
        ),
        (
            "mixed-with-arrow-header",
            [
                "const scheduleALine = (cents: number): number =>",
                "const totalDepreciationCents = sumSafeCents([section179AllowedCents, bonusDepreciationCents, macrsDepreciationCents]);",
            ],
        ),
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
        ["a == b"],
        ["a === b"],
        ["a != b"],
        ["a !== b"],
        ["a <= b"],
        ["a >= b"],
        ["a =="],
        ["a ==="],
        ["a !="],
        ["a !=="],
        ["a <="],
        ["a >="],
        ["(x) => x + 1"],
        ["const scheduleALine = (cents: number): number => applyRationalRate(cents, num, den);"],
        [
            "export function evaluateStatutoryExclusions(",
            "const totalExcludedReceiptsCents = sumSafeCents([\n  a,\n  b,\n]);",
        ],
    )
    for snippets in good_cases:
        check_anchor_quality({"synthetic.ts": snippets})
