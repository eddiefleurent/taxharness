"""Pure retry policy for the Z3 tax proof pool.

This module intentionally has no solver imports so it can be exercised on any
Python (and by the TypeScript property test through ``--decide``) without the
z3-solver wheel installed.

The policy separates "cannot decide because the machine was busy" (a solver
timeout or unknown) from "the law is false" (a counterexample) so that
contention never turns a passing proof into a failing check.
"""

from __future__ import annotations

import json
import sys

TIMEOUT_MARKER = "solver timeout or unknown"
STATUSES = ("pass", "counterexample", "timeout", "error")
OUTCOMES = ("pass", "retry", "fail")


def classify(exc_code: int | None, message: str | None) -> str:
    """Map a proof task outcome to a retry status.

    ``exc_code`` is ``None`` when the task passed. ``CheckError`` uses code 1
    for proof failures/timeouts and code 2 for a mutant that did not break the
    law; drift and other tooling failures still reach the retry policy as
    non-timeout errors.
    """
    if exc_code is None:
        return "pass"
    text = message or ""
    if TIMEOUT_MARKER in text:
        return "timeout"
    if exc_code == 2 or "FAIL proof" in text or "FAIL mutant" in text:
        return "counterexample"
    return "error"


def decide(attempts: list[dict], allow_retry: bool = False) -> dict:
    """Decide what to do after one or two attempts of the same task.

    ``attempts`` is ordered: the first-attempt result, then optionally the
    isolated retry result. Each entry has ``status`` (from ``classify``) and a
    ``duration_ms`` that callers keep for the human-readable retry line.
    When ``allow_retry`` is False (the default), a solver timeout fails
    immediately with zero retries.
    """
    if not attempts:
        raise ValueError("decide() needs at least one attempt")
    first = attempts[0]
    status = first["status"]
    if status not in STATUSES:
        raise ValueError(f"unknown attempt status {status!r}")

    if status == "pass":
        return {"outcome": "pass", "retry": False, "reason": "first-attempt-passed"}
    if status != "timeout":
        return {"outcome": "fail", "retry": False, "reason": status}
    if not allow_retry:
        return {"outcome": "fail", "retry": False, "reason": "timeout-no-retry"}
    if len(attempts) == 1:
        return {"outcome": "retry", "retry": True, "reason": "timeout-first-attempt"}

    second = attempts[1]
    if second["status"] == "pass":
        return {"outcome": "pass", "retry": True, "reason": "retry-passed"}
    if second["status"] == "timeout":
        return {"outcome": "fail", "retry": True, "reason": "timeout-after-retry"}
    return {"outcome": "fail", "retry": True, "reason": second["status"]}


def _main(argv: list[str]) -> int:
    payload = json.load(sys.stdin)
    requests = payload["cases"] if isinstance(payload, dict) else payload
    if "--classify" in argv:
        answers = [
            {"status": classify(case.get("code"), case.get("message"))}
            for case in requests
        ]
    elif "--decide" in argv:
        answers = [
            decide(
                case["attempts"] if isinstance(case, dict) else case,
                allow_retry=bool(case.get("allow_retry", False)) if isinstance(case, dict) else False,
            )
            for case in requests
        ]
    else:
        print(__doc__, file=sys.stderr)
        return 2
    json.dump(answers, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
