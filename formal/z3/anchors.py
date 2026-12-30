"""Source-code symbol and expression anchors for Z3 tax models."""

from __future__ import annotations

import re
import sys
from bisect import bisect_left
from pathlib import Path

from anchor_definitions import _ordered
from anchor_quality import AnchorDrift, check_anchor_quality, self_test_anchor_quality

_ALNUM = re.compile(r"[A-Za-z0-9]")
_QUOTES = frozenset("'\"`")
_TRAILING_COMMA_NEXT = frozenset(")]}")

FORMAL_DIR = Path(__file__).resolve().parents[1]
ROOT = FORMAL_DIR.parents[0]


def _scan(text: str) -> tuple[list[str], list[int], list[bool]]:
    """Return kept characters, raw offsets, and literal membership flags.

    Whitespace and TS comments outside string/template literals are dropped,
    while whitespace inside single-quoted, double-quoted, and backtick literal
    segments is preserved. Template `${...}` interpolations are scanned as code.
    """
    chars: list[str] = []
    offsets: list[int] = []
    literals: list[bool] = []
    quote: str | None = None
    escaped = False
    template_braces: list[int] = []
    i = 0
    n = len(text)
    while i < n:
        char = text[i]
        if quote is not None:
            if escaped:
                chars.append(char)
                offsets.append(i)
                literals.append(True)
                escaped = False
                i += 1
                continue
            if char == "\\":
                chars.append(char)
                offsets.append(i)
                literals.append(True)
                escaped = True
                i += 1
                continue
            if quote == "`" and char == "$" and i + 1 < n and text[i + 1] == "{":
                chars.append("$")
                offsets.append(i)
                literals.append(False)
                chars.append("{")
                offsets.append(i + 1)
                literals.append(False)
                template_braces.append(1)
                quote = None
                i += 2
                continue
            if char == quote:
                chars.append(char)
                offsets.append(i)
                literals.append(False)
                quote = None
                i += 1
                continue
            chars.append(char)
            offsets.append(i)
            literals.append(True)
            i += 1
            continue
        if char == "/" and i + 1 < n and text[i + 1] == "/":
            i += 2
            while i < n and text[i] != "\n":
                i += 1
            continue
        if char == "/" and i + 1 < n and text[i + 1] == "*":
            i += 2
            while i + 1 < n and not (text[i] == "*" and text[i + 1] == "/"):
                i += 1
            i = i + 2 if i + 1 < n else n
            continue
        if char in _QUOTES:
            quote = char
            chars.append(char)
            offsets.append(i)
            literals.append(False)
            i += 1
            continue
        if char.isspace():
            i += 1
            continue
        if template_braces:
            if char == "{":
                template_braces[-1] += 1
            elif char == "}":
                template_braces[-1] -= 1
                if template_braces[-1] == 0:
                    template_braces.pop()
                    quote = "`"
        chars.append(char)
        offsets.append(i)
        literals.append(False)
        i += 1
    return chars, offsets, literals


def _strip_code_whitespace(text: str) -> str:
    return "".join(_scan(text)[0])


def compact(text: str) -> str:
    return _strip_code_whitespace(text)


def _trailing_comma_indexes(
    chars: list[str], literals: list[bool], *, at_end: bool
) -> set[int]:
    dropped: set[int] = set()
    for index, char in enumerate(chars):
        if char != "," or literals[index]:
            continue
        if index + 1 == len(chars):
            if at_end:
                dropped.add(index)
            continue
        if not literals[index + 1] and chars[index + 1] in _TRAILING_COMMA_NEXT:
            dropped.add(index)
    return dropped


def _strip_trailing_commas(text: str) -> str:
    chars, _, literals = _scan(text)
    dropped = _trailing_comma_indexes(chars, literals, at_end=False)
    if not dropped:
        return "".join(chars)
    return "".join(char for index, char in enumerate(chars) if index not in dropped)


def _compact_offsets(text: str) -> tuple[str, list[int]]:
    chars, offsets, _ = _scan(text)
    return "".join(chars), offsets


def _tolerant_offsets(text: str) -> tuple[str, list[int]]:
    chars, offsets, literals = _scan(text)
    dropped = _trailing_comma_indexes(chars, literals, at_end=True)
    if not dropped:
        return "".join(chars), offsets
    kept_chars: list[str] = []
    kept_offsets: list[int] = []
    for index, (char, offset) in enumerate(zip(chars, offsets)):
        if index in dropped:
            continue
        kept_chars.append(char)
        kept_offsets.append(offset)
    return "".join(kept_chars), kept_offsets


def _find(needle: str, text: str, offsets: list[int], previous: int) -> int | None:
    start = 0 if previous < 0 else bisect_left(offsets, previous + 1)
    at = text.find(needle, start)
    return None if at < 0 else offsets[at]


def check_snippets(ordered: dict[str, list[str]], sources: dict[str, str]) -> None:
    for rel, snippets in ordered.items():
        compact_text, compact_offsets = _compact_offsets(sources[rel])
        tolerant: tuple[str, list[int]] | None = None
        previous = -1
        for snippet in snippets:
            needle = compact(snippet)
            if not _ALNUM.search(needle):
                raise AnchorDrift(f"drift: {rel} has an empty anchor")
            found = _find(needle, compact_text, compact_offsets, previous)
            if found is None:
                tolerant = tolerant or _tolerant_offsets(sources[rel])
                found = _find(_strip_trailing_commas(needle), *tolerant, previous)
            if found is None:
                raise AnchorDrift(f"drift: {rel} is missing `{snippet}`")
            previous = found



def anchors() -> None:
    from common import CheckError, read
    from coverage_ratchet import CoverageRatchetError, check_coverage_ratchet, state_anchors

    ordered = _ordered()
    state_ordered = state_anchors()
    try:
        check_anchor_quality(ordered)
        check_anchor_quality(state_ordered)
        check_snippets(ordered, {rel: read(rel) for rel in ordered})
        check_snippets(state_ordered, {rel: read(rel) for rel in state_ordered})
        check_coverage_ratchet(ordered, state_ordered=state_ordered)
    except (AnchorDrift, CoverageRatchetError) as exc:
        raise CheckError(3, str(exc)) from None
    params = read("src/tax/core/params.ts")
    if params.count("capitalLossDeductionLimitCents: d(3_000)") != 3:
        raise CheckError(3, "drift: expected three $3,000 capital-loss caps")
    if params.count("capitalLossDeductionLimitCents: d(1_500)") != 1:
        raise CheckError(3, "drift: expected one $1,500 MFS capital-loss cap")
    print("anchors: ok")


_PARAMS = "src/tax/core/params.ts"

_SELF_TEST_DRIFT = (
    ("earnedIncomeRate: 0.15,", "earnedIncomeRate: 0.155,"),
    ("payrollAlternativeMinimumChildren: 3,", "payrollAlternativeMinimumChildren: 4,"),
    (
        'includesSpouseWages: filingStatus === "mfj" && !isQualifyingSurvivingSpouse,',
        'includesSpouseWages: filingStatus === "hoh" && !isQualifyingSurvivingSpouse,',
    ),
)

_SELF_TEST_PRESERVED = (
    ("earnedIncomeRate: 0.15,", "earnedIncomeRate:\n      0.15,"),
    ("dependentCredits: DEPENDENT_CREDITS_BY_YEAR[taxYear]", "dependentCredits: DEPENDENT_CREDITS_BY_YEAR[taxYear],"),
    ("childCreditCents: d(2_200),", "childCreditCents: d(2_200,),"),
)

_SYNTHETIC = "const sum=[a,];\nconst zzz=1;\nconst sum=[a,];"
_SYNTHETIC_SNIPPETS = ["zzz = 1;", "sum = [a]"]
_CORE_ENGINE = "src/tax/core-engine.ts"


def _replace_once(text: str, old: str, new: str) -> str:
    if text.count(old) != 1:
        raise AnchorDrift(f"self-test: expected exactly one `{old}`, found {text.count(old)}")
    return text.replace(old, new)


def _synthetic_ordering() -> None:
    rel = "synthetic.ts"
    check_snippets({rel: _SYNTHETIC_SNIPPETS}, {rel: _SYNTHETIC})
    deleted = _replace_once(_SYNTHETIC, "\nconst sum=[a,];", "")
    try:
        check_snippets({rel: _SYNTHETIC_SNIPPETS}, {rel: deleted})
    except AnchorDrift:
        return
    raise AnchorDrift("self-test: a later anchor matched before an earlier one")


def _duplicate_anchor() -> None:
    rel = "synthetic.ts"
    snippets = {rel: ["const x = 1;", "const x = 1;"]}
    check_snippets(snippets, {rel: "const x = 1; const x = 1;"})
    try:
        check_snippets(snippets, {rel: "const x = 1;"})
    except AnchorDrift:
        return
    raise AnchorDrift("self-test: duplicate anchors matched one occurrence")


def _core_engine_deletion_drifts() -> None:
    ordered = {_CORE_ENGINE: _ordered()[_CORE_ENGINE]}
    source = (ROOT / _CORE_ENGINE).read_text()
    start = source.index("const form6251 =")
    end = source.index("const { priorYearAmtCreditUsedCents", start)
    calculation = source[start:end]
    mutated_calculation, count = re.subn(r"(?m)^\s*excessAptcRepaymentCents,\s*$", "", calculation)
    if count != 1:
        raise AnchorDrift(f"self-test: expected one excess APTC repayment in Form 6251 calculation, found {count}")
    mutated = source[:start] + mutated_calculation + source[end:]
    try:
        check_snippets(ordered, {_CORE_ENGINE: mutated})
    except AnchorDrift:
        return
    raise AnchorDrift("self-test: deleting core-engine excessAptcRepaymentCents did not drift")


_LITERAL_WHITESPACE_DRIFT = (
    ('const s = "a b";', 'const s = "ab";'),
    ('const s = "ab";', 'const s = "a b";'),
    ("const s = 'a b';", "const s = 'ab';"),
    ("const s = 'ab';", "const s = 'a b';"),
    ("const s = `a b`;", "const s = `ab`;"),
    ("const s = `ab`;", "const s = `a b`;"),
    ('const s = "a \\" b";', 'const s = "a \\"b";'),
    ('const s = "a \\"b";', 'const s = "a \\" b";'),
    ("const s = 'a \\' b';", "const s = 'a \\'b';"),
    ("const s = 'a \\'b';", "const s = 'a \\' b';"),
    ("const s = `a \\` b`;", "const s = `a \\`b`;"),
    ("const s = `a \\`b`;", "const s = `a \\` b`;"),
    ('const s = ",)";', 'const s = ")";'),
    ('const s = ")";', 'const s = ",)";'),
    ('const s = ",]";', 'const s = "]";'),
    ('const s = ",}";', 'const s = "}";'),
    ('const s = `a ${x === "`" ? 1 : 2} b`;', 'const s = `a ${x === "`" ? 1 : 2}b`;'),
    ('const s = `a ${`b c`}`;', 'const s = `a ${`bc`}`;'),
)

_LITERAL_WHITESPACE_MATCH = (
    ('const s = "a b";', 'const   s =\n  "a b" ;'),
    ("const s = 'a b';", "const   s = 'a b' ;"),
    ("const s = `a b`;", "const   s = `a b` ;"),
    ('const s = "a \\" b";', 'const   s = "a \\" b" ;'),
    ('const s = "a \\\\" + b;', 'const s = "a \\\\"  +\n  b;'),
    ("const s = 'a \\' b';", "const   s = 'a \\' b' ;"),
    ("const s = `a \\` b`;", "const   s = `a \\` b` ;"),
    ('const s = ",)";', 'const   s = ",)" ;'),
    ('const s = ",]";', 'const   s = ",]" ;'),
    ('const s = ",}";', 'const   s = ",}" ;'),
    ("const x = 1;", "// taxpayer's income\nconst   x  =  1 ;"),
    ("const x = 1;", "/* don't break */\nconst   x  =  1 ;"),
    ('const s = `a ${x === "`" ? 1 : 2} b`;', 'const s = `a ${ x  ===  "`"  ?  1 : 2 } b`;'),
    ('const s = `a ${`b c`}`;', 'const s = `a ${ `b c` }`;'),
)


def _literal_whitespace() -> None:
    rel = "synthetic.ts"
    for snippet, source in _LITERAL_WHITESPACE_DRIFT:
        try:
            check_snippets({rel: [snippet]}, {rel: source})
        except AnchorDrift:
            continue
        raise AnchorDrift(f"self-test: literal whitespace `{snippet}` matched `{source}`")
    for snippet, source in _LITERAL_WHITESPACE_MATCH:
        check_snippets({rel: [snippet]}, {rel: source})
    check_snippets({rel: ["const xs = [a,];"]}, {rel: "const xs = [a];"})


_MULTI_ITEM_DELETIONS = (
    (
        "src/tax/form-1116-baskets.ts",
        "const weights = [passive?.allowedCreditCents ?? 0, general.allowedCreditCents] as const;",
    ),
    (
        "src/tax/form-8995a.ts",
        "const strandedSstbCents = sumSafeCents([priorSstb, -sstbAppliedTotal]);",
    ),
    (
        "src/tax/form-8995a.ts",
        'code: "QBI_AGGREGATION_SSTB_REJECTED",',
    ),
    (
        "src/tax/form-8582.ts",
        "const specialAlloc = allocateProportionally(specialAllowanceCents, activeLossWeights, roundRational);",
    ),
)


def _multi_item_deletions_drift() -> None:
    all_ordered = _ordered()
    for rel, target in _MULTI_ITEM_DELETIONS:
        source = (ROOT / rel).read_text()
        check_snippets({rel: all_ordered[rel]}, {rel: source})
        mutated = _replace_once(source, target, "")
        try:
            check_snippets({rel: all_ordered[rel]}, {rel: mutated})
        except AnchorDrift:
            continue
        raise AnchorDrift(f"self-test: deleting `{target}` in {rel} did not drift")


def self_test() -> None:
    ordered = {_PARAMS: _ordered()[_PARAMS]}
    source = (ROOT / _PARAMS).read_text()
    for old, new in _SELF_TEST_DRIFT:
        mutated = _replace_once(source, old, new)
        try:
            check_snippets(ordered, {_PARAMS: mutated})
        except AnchorDrift:
            continue
        raise AnchorDrift(f"self-test: mutation `{old}` -> `{new}` did not drift")
    for old, new in _SELF_TEST_PRESERVED:
        check_snippets(ordered, {_PARAMS: _replace_once(source, old, new)})
    for anchor in ("", "   ", ","):
        try:
            check_snippets({_PARAMS: [anchor]}, {_PARAMS: source})
        except AnchorDrift as exc:
            if "empty anchor" not in str(exc):
                raise
        else:
            raise AnchorDrift(f"self-test: anchor `{anchor}` was accepted")
    _synthetic_ordering()
    _duplicate_anchor()
    _literal_whitespace()
    _core_engine_deletion_drifts()
    _multi_item_deletions_drift()
    from coverage_ratchet import self_test_coverage_ratchet, state_anchors

    all_ordered = _ordered()
    self_test_anchor_quality(all_ordered, state_anchors())
    self_test_coverage_ratchet(all_ordered)
    print("anchors self-test: ok")


if __name__ == "__main__":
    if sys.argv[1:] != ["--self-test"]:
        raise SystemExit("usage: anchors.py --self-test")
    self_test()
