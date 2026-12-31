#!/usr/bin/env python3
"""Batch ordered-anchor check for TS-side mutants (used by formal/mutation/).

Reads a JSON list of {"id", "rel", "text"} on stdin, where `text` is the full
mutated source of `rel`. Anchor groups: the ordered table (`_ordered`) and the
federal gap sweep snippets; each group is checked against the mutated file.
Prints a JSON object mapping each mutant id to the drift message, or null when
the mutated source still satisfies every ordered anchor.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from anchor_definitions import _ordered  # noqa: E402
from anchors import ROOT, AnchorDrift, check_snippets  # noqa: E402
from federal_gaps_snippets import _snippets as federal_gaps_snippets  # noqa: E402


def _drift(groups: list[dict[str, list[str]]], rel: str, text: str) -> str | None:
    for group in groups:
        if rel not in group:
            continue
        try:
            check_snippets({rel: group[rel]}, {rel: text})
        except AnchorDrift as exc:
            return str(exc)
    return None


def main() -> int:
    mutants = json.loads(sys.stdin.read())
    groups = [_ordered(), federal_gaps_snippets()]
    for group in groups:
        check_snippets(group, {rel: (ROOT / rel).read_text() for rel in group})
    verdicts = {mutant["id"]: _drift(groups, mutant["rel"], mutant["text"]) for mutant in mutants}
    print(json.dumps(verdicts))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
