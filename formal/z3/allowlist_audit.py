"""Static allowlist audit preventing computational tax calculators from entering NON_COMPUTATIONAL_ALLOWLIST."""

from __future__ import annotations

import re
from functools import lru_cache
from pathlib import Path

from coverage_ratchet_tasks import merge_shared

_REGEX_PREFIX_KEYWORDS = frozenset({
    "await", "case", "default", "delete", "do", "else", "in", "instanceof",
    "new", "of", "return", "throw", "typeof", "void", "yield",
})

_INDICATOR_PATTERNS: dict[str, re.Pattern[str]] = {
    "BigInt": re.compile(r"\bBigInt\b"),
    "sumSafeCents": re.compile(r"\bsumSafeCents\b"),
    "Math.abs": re.compile(r"\bMath\.abs\b"),
    "Math.trunc": re.compile(r"\bMath\.trunc\b"),
    "Math.max": re.compile(r"\bMath\.max\b"),
    "Math.min": re.compile(r"\bMath\.min\b"),
    "Math.floor": re.compile(r"\bMath\.floor\b"),
    "Math.round": re.compile(r"\bMath\.round\b"),
    "Math.ceil": re.compile(r"\bMath\.ceil\b"),
    "applyRate": re.compile(r"\bapply(?:Rational)?Rate\b"),
    "rateToRational": re.compile(r"\brateToRational\b"),
    "roundRational": re.compile(r"\broundRational\b"),
    "roundToWholeDollarsCents": re.compile(r"\broundToWholeDollarsCents\b"),
    "roundRationalToWholeDollarsCents": re.compile(r"\broundRationalToWholeDollarsCents\b"),
    "roundRationalHalfUpToCents": re.compile(r"\broundRationalHalfUpToCents\b"),
    "allocateProportionally": re.compile(r"\ballocateProportionally(?:Exact)?\b"),
    "allocateWholeDollarsCents": re.compile(r"\ballocateWholeDollarsCents\b"),
    "mulRateHalfUp": re.compile(r"\bmulRateHalfUp\b"),
    "fixed_point_loop": re.compile(
        r"\b(?:while\s*\(|converge(?:d|nce)?|maxIter|MAX_ITER|fixedPoint|bisect(?:ion)?|tolerance)\b",
        re.IGNORECASE,
    ),
}

# Explicit category-level indicator rules for legitimate non-computational subsystems
# (provenance formatters, Zod schemas, warning/readiness/review/quick-check/second-opinion helpers).
_CATEGORY_RULES: tuple[tuple[str, re.Pattern[str], frozenset[str]], ...] = (
    (
        "provenance",
        re.compile(r"^src/tax/provenance/"),
        frozenset({"sumSafeCents", "Math.abs", "Math.max", "Math.min", "applyRate"}),
    ),
    (
        "schema",
        re.compile(r"^src/tax/core/schemas(?:-[a-z0-9-]+)?\.ts$"),
        frozenset({"BigInt", "sumSafeCents", "Math.max", "Math.min"}),
    ),
    (
        "warning_readiness_review",
        re.compile(
            r"^src/tax/(?:"
            r".*(?:-warnings|-readiness|-review|scope-fences)\.ts"
            r"|quick-check(?:-[a-z0-9-]+)?\.ts"
            r"|second-opinion(?:-[a-z0-9-]+)?\.ts"
            r"|receipts\.ts"
            r"|invariants\.ts"
            r"|cross-check-1040\.ts"
            r"|form-1099-misc-guards\.ts"
            r"|form-1116-guards\.ts"
            r"|guards\.ts"
            r"|prior-return-summary\.ts"
            r"|states/warnings\.ts"
            r")$"
        ),
        frozenset({"BigInt", "sumSafeCents", "Math.abs", "Math.max", "Math.min"}),
    ),
)

# Narrow, explicitly audited structural exceptions for orchestrators, engine plumbing,
# parameter helpers, and text formatters that contain bounded arithmetic indicators.
# Every entry must exist in NON_COMPUTATIONAL_ALLOWLIST and is limited to its declared indicators.
STRUCTURAL_ALLOWLIST_EXCEPTIONS: dict[str, frozenset[str]] = {
    "src/tax/business-investor-breaks.ts": frozenset({"Math.max", "sumSafeCents"}),
    "src/tax/carryover-ledger.ts": frozenset({"Math.max", "Math.min", "sumSafeCents"}),
    "src/tax/carryover-ledger-entries.ts": frozenset({"sumSafeCents"}),
    "src/tax/carryover-vintage-merge.ts": frozenset({"sumSafeCents"}),
    "src/tax/carryover-pass-through.ts": frozenset({"Math.min"}),
    "src/tax/core/box14-ny.ts": frozenset({"sumSafeCents"}),
    "src/tax/core/capital-lot-withholding.ts": frozenset({"sumSafeCents"}),
    "src/tax/core/form-1040-lines.ts": frozenset({"sumSafeCents"}),
    "src/tax/core/form-8962-params.ts": frozenset({"Math.floor", "Math.max"}),
    "src/tax/core/health-giving-params.ts": frozenset({"Math.max", "Math.min", "sumSafeCents"}),
    "src/tax/core/info-return-totals.ts": frozenset({"sumSafeCents"}),
    "src/tax/core/param-indexing.ts": frozenset({"Math.max"}),
    "src/tax/core/w2-box12-evidence.ts": frozenset({"sumSafeCents"}),
    "src/tax/core/w2-local-withholding.ts": frozenset({"Math.min", "sumSafeCents"}),
    "src/tax/engine.ts": frozenset({"mulRateHalfUp", "roundToWholeDollarsCents", "sumSafeCents"}),
    "src/tax/federal-adjusted-income.ts": frozenset({"sumSafeCents"}),
    "src/tax/federal-state-context.ts": frozenset({"Math.max", "sumSafeCents"}),
    "src/tax/filed-1040-text.ts": frozenset({"BigInt", "Math.max", "fixed_point_loop", "sumSafeCents"}),
    "src/tax/form-1040-balance.ts": frozenset({"Math.max", "roundToWholeDollarsCents", "sumSafeCents"}),
    "src/tax/form-8962-merge.ts": frozenset({"Math.max", "Math.min", "sumSafeCents"}),
    "src/tax/holding-period.ts": frozenset({"Math.floor"}),
    "src/tax/household-credits.ts": frozenset({"Math.max", "sumSafeCents"}),
    "src/tax/investment-income.ts": frozenset({"Math.min", "sumSafeCents"}),
    "src/tax/investor-workflows.ts": frozenset({"sumSafeCents"}),
    "src/tax/pass-through-basis.ts": frozenset({"Math.max"}),
    "src/tax/pass-through-transfer-lines.ts": frozenset({"sumSafeCents"}),
    "src/tax/qbi-inputs.ts": frozenset({"sumSafeCents"}),
    "src/tax/quick-check-eligibility.ts": frozenset({"Math.max", "rateToRational", "sumSafeCents"}),
    "src/tax/quick-check.ts": frozenset({"Math.max", "mulRateHalfUp", "rateToRational", "roundRationalHalfUpToCents", "sumSafeCents"}),
    "src/tax/schedule-a-seed.ts": frozenset({"sumSafeCents"}),
    "src/tax/second-opinion-lines.ts": frozenset({"Math.max", "roundToWholeDollarsCents", "sumSafeCents"}),
    "src/tax/states/client.ts": frozenset({"sumSafeCents"}),
    "src/tax/states/tier-zero.ts": frozenset({"Math.max", "sumSafeCents"}),
    "src/tax/supporting-forms.ts": frozenset({"sumSafeCents"}),
}


def strip_ts_comments_and_strings(text: str) -> str:
    """Replace TypeScript comments and string/template/regex literals with spaces while preserving code tokens."""
    out: list[str] = []
    i = 0
    n = len(text)
    quote: str | None = None
    escaped = False
    template_braces: list[int] = []
    expect_expression = True

    def blank(ch: str) -> str:
        return "\n" if ch == "\n" else " "

    while i < n:
        ch = text[i]
        if quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif quote == "`" and ch == "$" and i + 1 < n and text[i + 1] == "{":
                template_braces.append(1)
                quote = None
                out.append("  ")
                i += 2
                expect_expression = True
                continue
            elif ch == quote:
                quote = None
                expect_expression = False
            out.append(blank(ch))
            i += 1
            continue
        if ch.isspace():
            out.append(ch)
            i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                if text[i] == "\n":
                    out.append("\n")
                i += 1
            i = i + 2 if i + 1 < n else n
            out.append(" ")
            continue
        if ch in ("'", '"', "`"):
            quote = ch
            escaped = False
            out.append(" ")
            i += 1
            continue
        if ch == "/" and expect_expression:
            j = i + 1
            in_class = False
            regex_escaped = False
            closed = False
            while j < n:
                rc = text[j]
                if rc == "\n":
                    break
                if regex_escaped:
                    regex_escaped = False
                elif rc == "\\":
                    regex_escaped = True
                elif rc == "[":
                    in_class = True
                elif rc == "]" and in_class:
                    in_class = False
                elif rc == "/" and not in_class:
                    closed = True
                    j += 1
                    break
                j += 1
            if closed:
                while j < n and text[j].isalpha():
                    j += 1
                out.append(" " * (j - i))
                i = j
                expect_expression = False
                continue
        if template_braces:
            if ch == "{":
                template_braces[-1] += 1
                out.append(ch)
                i += 1
                expect_expression = True
                continue
            if ch == "}":
                template_braces[-1] -= 1
                if template_braces[-1] == 0:
                    template_braces.pop()
                    quote = "`"
                    escaped = False
                    out.append(" ")
                    i += 1
                    expect_expression = False
                    continue
        if ch.isalpha() or ch in "_$":
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in "_$"):
                j += 1
            word = text[i:j]
            out.append(word)
            expect_expression = word in _REGEX_PREFIX_KEYWORDS
            i = j
            continue
        if ch.isdigit():
            j = i + 1
            while j < n and (text[j].isalnum() or text[j] in "._"):
                j += 1
            out.append(text[i:j])
            i = j
            expect_expression = False
            continue
        if ch in "+-" and i + 1 < n and text[i + 1] == ch:
            out.append(text[i : i + 2])
            i += 2
            continue
        if ch == "/":
            out.append(ch)
            i += 1
            expect_expression = True
            continue
        if ch in ")]}":
            out.append(ch)
            i += 1
            expect_expression = False
            continue
        if ch in "([{":
            out.append(ch)
            i += 1
            expect_expression = True
            continue
        if ch == ".":
            out.append(ch)
            i += 1
            expect_expression = False
            continue
        if ch in "=*%&|^!~<>?:,;@":
            out.append(ch)
            i += 1
            expect_expression = True
            continue
        out.append(ch)
        i += 1
        expect_expression = False
    return "".join(out)


@lru_cache(maxsize=None)
def scan_computational_indicators(source: str) -> frozenset[str]:
    """Return all tax arithmetic and convergence-loop indicators present in TypeScript code."""
    code = strip_ts_comments_and_strings(source)
    return frozenset(name for name, pattern in _INDICATOR_PATTERNS.items() if pattern.search(code))


def classify_allowlist_entry(
    rel: str,
    exceptions: dict[str, frozenset[str]] = STRUCTURAL_ALLOWLIST_EXCEPTIONS,
) -> tuple[str, frozenset[str]]:
    """Return (classification, permitted_indicators) for a NON_COMPUTATIONAL_ALLOWLIST path."""
    if rel in exceptions:
        return "structural_exception", exceptions[rel]
    for category, pattern, allowed in _CATEGORY_RULES:
        if pattern.match(rel):
            return category, allowed
    return "unclassified", frozenset()


def audit_non_computational_allowlist(
    allowlist: frozenset[str],
    *,
    root: Path,
    sources: dict[str, str] | None = None,
    exceptions: dict[str, frozenset[str]] = STRUCTURAL_ALLOWLIST_EXCEPTIONS,
    indicator_cache: dict[Path, frozenset[str]] | None = None,
) -> list[str]:
    """Audit every NON_COMPUTATIONAL_ALLOWLIST file for unauthorized tax arithmetic indicators."""
    problems: list[str] = []
    stale_exceptions = sorted(rel for rel in exceptions if rel not in allowlist)
    if stale_exceptions:
        problems.append(
            "stale structural allowlist exception(s) not in NON_COMPUTATIONAL_ALLOWLIST: "
            + ", ".join(stale_exceptions)
        )

    for rel in sorted(allowlist):
        if sources is not None and rel in sources:
            found = scan_computational_indicators(sources[rel])
        else:
            path = root / rel
            if not path.is_file():
                continue
            found = None if indicator_cache is None else indicator_cache.get(path)
            if found is None:
                found = scan_computational_indicators(path.read_text())
                if indicator_cache is not None:
                    indicator_cache[path] = found
        if not found:
            if rel in exceptions:
                problems.append(
                    f"redundant structural allowlist exception {rel}: no arithmetic indicators found"
                )
            continue
        classification, permitted = classify_allowlist_entry(rel, exceptions)
        disallowed = sorted(found - permitted)
        if disallowed:
            problems.append(
                f"computational file in NON_COMPUTATIONAL_ALLOWLIST ({classification}): "
                f"{rel} contains {', '.join(disallowed)} (add Z3 anchors instead of allowlisting)"
            )
    return problems


def self_test_allowlist_audit(
    check_fn,
    expect_failure_fn,
    ordered: dict[str, list[str]],
    files: list[str],
    allowlist: frozenset[str],
    state_files: list[str] | None = None,
    state_allowlist: frozenset[str] | None = None,
    shared: dict[str, object] | None = None,
) -> None:
    """Verify the static allowlist audit rejects computational fixtures and allows legitimate helpers."""
    comp_fixture = "src/tax/dummy-computational-fixture.ts"
    for label, snippet in (
        ("allowlist-bigint", "export const f = (x: number) => Number(BigInt(x) * 2n);"),
        ("allowlist-sum-safe-cents", "export const f = (a: number, b: number) => sumSafeCents([a, b]);"),
        ("allowlist-math-trunc", "export const f = (x: number) => Math.trunc(x / 2);"),
        ("allowlist-math-trunc-after-regex", "export const f = (line: string, x: number) => line.replace(/'/g, ''), Math.trunc(x);"),
        ("allowlist-math-max-min", "export const f = (a: number, b: number) => Math.max(0, Math.min(a, b));"),
        ("allowlist-math-round", "export const f = (x: number) => Math.round(x * 100);"),
        ("allowlist-math-ceil", "export const f = (x: number) => Math.ceil(x / 100);"),
        ("allowlist-math-abs", "export const f = (x: number) => Math.abs(x);"),
        ("allowlist-rate-to-rational", "export const f = (r: number) => rateToRational(r);"),
        ("allowlist-round-whole-dollars", "export const f = (x: number) => roundToWholeDollarsCents(x);"),
        ("allowlist-round-rational-whole-dollars", "export const f = (n: bigint, d: bigint) => roundRationalToWholeDollarsCents(n, d);"),
        ("allowlist-round-rational-half-up", "export const f = (n: bigint, d: bigint) => roundRationalHalfUpToCents(n, d);"),
        ("allowlist-allocate-proportionally", "export const f = (t: number, w: number[]) => allocateProportionally(t, w, r);"),
        ("allowlist-allocate-proportionally-exact", "export const f = (t: number, w: number[]) => allocateProportionallyExact(t, w, r);"),
        ("allowlist-allocate-whole-dollars", "export const f = (t: number, w: number[]) => allocateWholeDollarsCents(t, w);"),
        ("allowlist-mul-rate-half-up", "export const f = (x: number) => mulRateHalfUp(x, 1, 2);"),
        ("allowlist-fixed-point", "export function solve(x: number) { while (x > 0) x -= 1; return x; }"),
    ):
        expect_failure_fn(label, comp_fixture, ordered, **merge_shared(shared, files=[*files, comp_fixture], allowlist=allowlist | {comp_fixture}, allowlist_sources={comp_fixture: snippet}))
    # Legitimate schema, provenance, and warning helpers pass without false positives.
    legit_fixtures = {
        "src/tax/core/schemas-synthetic.ts": "export const s = (a: number) => Math.max(0, sumSafeCents([a]));",
        "src/tax/provenance/line-provenance-synthetic.ts": "export const p = (a: number) => Math.abs(sumSafeCents([a]));",
        "src/tax/synthetic-warnings.ts": 'export const w = (a: number) => ({ msg: "Math.trunc while(x)", n: Math.abs(Math.min(a, 1)) });',
    }
    check_fn(ordered, **merge_shared(shared, files=[*files, *legit_fixtures.keys()], allowlist=allowlist | frozenset(legit_fixtures.keys()), allowlist_sources=legit_fixtures))
    # Category rules still reject unauthorized indicators (e.g. Math.trunc in a schema file).
    expect_failure_fn("schema-disallowed-indicator", "src/tax/core/schemas-synthetic.ts", ordered, **merge_shared(shared, files=[*files, "src/tax/core/schemas-synthetic.ts"], allowlist=allowlist | {"src/tax/core/schemas-synthetic.ts"}, allowlist_sources={"src/tax/core/schemas-synthetic.ts": "export const bad = (x: number) => Math.trunc(x);"}))
    expect_failure_fn("stale-structural-exception", "src/tax/nonexistent-exception.ts", ordered, **merge_shared(shared, allowlist_exceptions={**STRUCTURAL_ALLOWLIST_EXCEPTIONS, "src/tax/nonexistent-exception.ts": frozenset({"BigInt"})}))
    if state_files is not None and state_allowlist is not None:
        state_fixture = "src/tax/states/dummy-computational-state.ts"
        for label, snippet in (
            ("state-allowlist-sum-safe-cents", "export const f = (a: number, b: number) => sumSafeCents([a, b]);"),
            ("state-allowlist-math-max", "export const f = (a: number) => Math.max(0, a);"),
        ):
            expect_failure_fn(label, state_fixture, ordered, **merge_shared(shared, state_files=[*state_files, state_fixture], state_allowlist=state_allowlist | {state_fixture}, allowlist_sources={state_fixture: snippet}))
        state_warn = "src/tax/states/synthetic-warnings.ts"
        check_fn(ordered, **merge_shared(shared, state_files=[*state_files, state_warn], state_allowlist=state_allowlist | {state_warn}, allowlist_sources={state_warn: "export const w = (a: number) => sumSafeCents([a]);"}))
        expect_failure_fn("state-warn-disallowed-indicator", state_warn, ordered, **merge_shared(shared, state_files=[*state_files, state_warn], state_allowlist=state_allowlist | {state_warn}, allowlist_sources={state_warn: "export const w = (x: number) => Math.trunc(x);"}))

