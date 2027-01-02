"""Broker scope, subtotal and integer rounding witnesses for synthetic normalized pages."""

from datetime import date

from z3 import And, Bool, If, Ints, IntVal, Not, is_true, simplify

from broker_statement_cases import cases as cases
from common import expect_counterexample, prove
from sale_intervals_sync import KEYS, feasible


def balances(p, b, w, g, d=0):
    return p + w - d == b + g


def continuation_account(deferred, candidates, account):
    return If(And(deferred, candidates == 1), account, 0)


def proof():
    deferred = Bool("deferred")
    n, account = Ints("distinct_accounts account")
    inherited = continuation_account(deferred, n, account)
    prove("only a unique continuation account resolves headerless sales", [
        n >= 0, account > 0, (inherited != 0) != And(deferred, n > 0, n < 2),
    ])
    expect_counterexample("discarding non-deferred summaries loses the sole account", [
        deferred, n == 1, account > 0, inherited != continuation_account(deferred, 0, account),
    ])
    p, b, w, d, g, delta = Ints("proceeds basis wash discount gain delta")
    prove("broker gain uniquely balances proceeds plus disallowance minus market discount", [balances(p, b, w, g, d), g != p - b + w - d])
    expect_counterexample("ignoring wash disallowance", [p >= 0, b >= 0, balances(p, b, w, g, 0), w > 0, g != p - b])
    expect_counterexample("ignoring accrued market discount", [p >= 0, b >= 0, balances(p, b, 0, g, d), d > 0, g != p - b])
    prove("rounded zero residual requires intersection", [delta >= p, delta <= b, delta >= w, delta <= g, Not(And(p <= g, w <= b))])


def category(r):
    box = r.get("form8949Box")
    if box:
        n = ord(box) - 65
        return ["short" if n % 6 < 3 else "long", n % 3 == 0, n % 3 != 2, "crypto" if n >= 6 else "1099-b", box]
    return [r["term"], r.get("covered"), r.get("reportedOn1099B"), r.get("source"), None]


def dated(d):
    if d.get("dateAcquired") == "inherited":
        return "long"
    try:
        a, b = (date.fromisoformat(d[k]) for k in ("dateAcquired", "dateSold"))
        return "long" if b > a.replace(year=a.year + 1) else "short"
    except (KeyError, ValueError):
        return "unknown"


def gain_terms(r):
    terms = [(r.get(k), sign, True, k == KEYS[2]) for k, sign in zip(KEYS, (1, -1, 1)) if k in r]
    if "marketDiscountCents" in r:
        terms.append((r["marketDiscountCents"], -1, True, True))
    return terms


def expected(c):
    if "kind" in c:
        return multiple(c)
    pages = {p["pageIndex"]: p["page"] for p in c["pages"]}
    s = pages.get(0, {}).get("form1099BSummaries", [{}])[0]
    d = pages.get(1, {}).get("capitalLots", [{}])[0]
    if s.get("voided"):
        s = {}
    if d.get("voided"):
        d = {}
    sales, reasons, confirmed, verified, rounded = [], {}, [], [], []
    rounded_rows = 0

    def warn(i, msg):
        reasons.setdefault(str(i), set()).add(msg)

    def keep(i, r, cat):
        if "proceedsCents" not in r:
            warn(i, "missing sale proceeds")
        sales.append([i, "detail" if i else "summary", r.get("accountLast4", "").upper(), *cat, r.get("corrected")])

    for i, r in enumerate((s, d)):
        if r and "form8949Box" in r:
            t, cov, _, source, _ = category(r)
            if r["term"] not in ("unknown", t) or r.get("covered", cov) != cov:
                warn(i, "reported term or coverage conflicts with Form 8949 box")
            if r.get("source", source) != source:
                warn(i, "reported source conflicts with Form 8949 box")
    a = category(s) if s else []
    b = category(d) if d else []
    if d and b[0] == "unknown":
        b[0] = dated(d)
    same = bool(
        s
        and d
        and (not a[3] or a[3] == b[3])
        and (not s.get("accountLast4") or not d.get("accountLast4") or d.get("accountLast4", s["accountLast4"]) == s["accountLast4"])
    )
    overlap = same and all(x in (None, "unknown") or y in (None, "unknown") or x == y for x, y in zip(a, b))
    exact = all(s.get(k) == d.get(k) for k in KEYS)
    if overlap and (a[4] or s.get("accountLast4")) and exact and (not s.get("accountLast4") or d.get("accountLast4") or c.get("inherit")):
        if c.get("inherit") and s.get("accountLast4"):
            d = dict(d, accountLast4=s["accountLast4"])
        if a[4]:
            b = a.copy()
    if d:
        if not b[4] and b[1] is not True and b[2] is not False and None in b[1:3]:
            warn(1, "unresolved Form 8949 category")
        keep(1, d, b)
    if s:
        issues, soft = set(), set()
        whole = s.get("wholeDollar", False)
        count = s.get("rowCount")
        amounts = any(k in s for k in KEYS)
        if count is not None and (count != int(overlap) or (count == 0 and any(s.get(k) for k in KEYS))):
            issues.add("row count")
        for k in KEYS if amounts else ():
            if k not in s and k != KEYS[2]:
                continue
            v = d.get(k, 0) if overlap else 0
            if overlap and k not in d and k != KEYS[2]:
                issues.add(k[:-5])
            elif s.get(k, 0) != v:
                ok = overlap and whole and k in s and feasible([(s[k], 1, True, False), (v, -1, True, False)])
                (soft if ok else issues).add(k[:-5])
        if overlap and amounts and "proceedsCents" not in s and "proceedsCents" not in d:
            issues.add("missing sale proceeds")
        gain = s.get("gainLossCents")
        if gain is not None:
            balanced = (
                "proceedsCents" in s
                and "basisCents" in s
                and is_true(
                    simplify(
                        balances(
                            IntVal(s["proceedsCents"]),
                            s["basisCents"],
                            s.get("washSaleCents", 0),
                            gain,
                            s.get("marketDiscountCents", 0),
                        )
                    )
                )
            )
            ref = d if overlap else s
            terms = [(d["gainLossCents"], 1, True, False)] if overlap and "gainLossCents" in d else gain_terms(ref)
            possible = (
                whole
                and gain % 100 == 0
                and ("gainLossCents" in d and overlap or all(k in ref for k in KEYS[:2]))
                and feasible([*terms, (gain, -1, True, False)])
            )
            if not balanced or (whole and overlap and not possible):
                (soft if possible else issues).add("gain/loss")
        if overlap and whole and "gainLossCents" in d and all(k in d for k in KEYS[:2]):
            terms = [*gain_terms(d), (d["gainLossCents"], -1, True, False)]
            if sum(v * sign for v, sign, _, _ in terms) and feasible(terms):
                rounded_rows = 1
        ambiguous = same and not overlap and exact
        if ambiguous:
            issues.add("Form 8949 category")
        if rounded_rows or (soft and (not issues or (not overlap and not count))):
            rounded.append(0)
        if overlap and not issues:
            confirmed.append(0)
            if (
                not soft
                and all(k in s and k in d for k in KEYS[:2])
                and a[0] == b[0] != "unknown"
                and dated(d) in ("unknown", b[0])
                and (a[1] is None or a[1] == b[1])
                and s.get("accountLast4") in (None, d.get("accountLast4"))
            ):
                verified.append(1)
        if overlap or ambiguous or count or issues & {"gain/loss", "row count"}:
            for issue in issues:
                warn(0, issue)
                if overlap or ambiguous:
                    warn(1, issue)
        if amounts and not overlap and not ambiguous:
            if not a[4] and a[1] is None and a[2] is not False:
                warn(0, "unresolved Form 8949 category")
            keep(0, s, a)
    return dict(
        identities=[[] for _ in sales],
        sales=sales,
        verified=[i for i in verified if str(i) not in reasons],
        conflicts=sorted(map(int, reasons)),
        confirmed=confirmed,
        rounded=rounded,
        roundedRows=rounded_rows,
        reasons={i: sorted(v) for i, v in reasons.items()},
    )


def multiple(c):
    pages = c["pages"]
    result = dict(sales=[], verified=[], conflicts=[], confirmed=[], rounded=[], roundedRows=0, reasons={})
    if c["kind"] == "continuation":
        summary = pages[0]["page"]["form1099BSummaries"][0]
        details = pages[1]["page"]["capitalLots"]
        accounts = {s["accountLast4"].upper() for p in pages if p["pageIndex"] not in c["deferred"]
                    for s in p["page"].get("form1099BSummaries", []) if s["payerOrEmployerName"] == details[0]["payerOrEmployerName"]}
        labels = ["", *sorted(accounts)]
        index = simplify(continuation_account(1 in c["deferred"], len(accounts), 1)).as_long()
        result["sales"] = [[1, "detail", labels[index], "short", True, None, "1099-b", None, None] for _ in details]
        conserved = len(details) == summary["rowCount"] and all(sum(d[k] for d in details) == summary[k] for k in KEYS[:2])
        if conserved:
            result["confirmed"] = [0]
            if labels[index] == summary["accountLast4"].upper():
                result["verified"] = [1]
    elif c["kind"] == "separate":
        result["sales"] = [[1, "detail", "", "short", True, None, "1099-b", None, None]]
        result["confirmed"] = [0]
        result["conflicts"] = [0, 1]
        result["reasons"] = {str(i): ["Form 8949 category", "basis", "proceeds"] for i in range(2)}
    elif c["kind"] == "rounded":
        result["sales"] = [[1, "summary", "1234", "short", None, None, None, None, None]]
        if pages[0]["page"]["form1099BSummaries"][0]["basisCents"] == 100:
            result["confirmed"] = result["rounded"] = [0]
            result["reasons"] = {"1": ["unresolved Form 8949 category"]}
            result["conflicts"] = [1]
        else:
            result["reasons"] = {"0": ["broker subtotal basis"], "1": ["broker subtotal basis", "unresolved Form 8949 category"]}
            result["conflicts"] = [0, 1]
    elif c["kind"] == "payer":
        result["conflicts"] = [0, 1, 2]
        result["reasons"] = {
            "0": ["ambiguous broker payer for a statement continuation", "unresolved Form 8949 category"],
            "1": ["ambiguous broker payer for a statement continuation", "unresolved Form 8949 category"],
            "2": ["ambiguous broker payer for a statement continuation"],
        }
        result["sales"] = [[i, "summary", "", "short", None, None, None, None, None] for i in (0, 1)]
    elif c["kind"] == "shared":
        result["sales"] = [[1, "detail", "", "unknown", None, None, "1099-b", None, None]]
        if c["field"] == "source":
            result["confirmed"] = [0]
            result["conflicts"] = [0, 1]
            result["reasons"] = {"0": ["unresolved Form 8949 category"], "1": ["unresolved Form 8949 category"]}
            result["sales"].append([0, "summary", "", "short", None, None, "crypto", None, None])
        else:
            result["conflicts"] = [0, 1]
            result["reasons"] = {str(i): ["ambiguous broker bucket"] for i in range(2)}
    elif c["kind"] == "order":
        result["sales"] = [[i, "detail", "", "short", True, None, "1099-b", None, None] for i in range(3)]
    elif c["kind"] == "header":
        page = pages[0]["page"]
        h, d = page["form1099BSummaries"][0], page["capitalLots"][0]
        local = h.get("accountLast4") if not h.get("voided") and h.get("payerOrEmployerName", "Test") == "Test" else None
        account = d["accountLast4"] or local or ""
        result["sales"] = [[1, "detail", account.upper(), "short", True, None, "1099-b", None, None]]
        if local and local != account and c["deferred"]:
            result["conflicts"] = [1]
    elif c["kind"] == "multi_account":
        result["sales"] = [
            [1, "detail", "1234", "short", True, True, "1099-b", "A", None],
            [2, "detail", "5678", "long", True, True, "1099-b", "D", None],
        ]
        result["confirmed"] = [0]
        if c["mismatch"]:
            result["verified"] = [1]
            result["conflicts"] = [0, 2]
            result["reasons"] = {"0": ["proceeds"], "2": ["proceeds"]}
        else:
            result["verified"] = [1, 2]
    else:
        parent, child = [p["page"]["form1099BSummaries"][0] for p in pages[:2]]
        detail = len(pages) == 3
        result["sales"] = [
            [
                2 if detail else 1,
                "detail" if detail else "summary",
                "1234",
                "short",
                True if detail else None,
                None,
                "1099-b" if detail else None,
                None,
                None,
            ]
        ]
        reasons = {}
        if parent["proceedsCents"] != child["proceedsCents"]:
            for i in range(len(pages)):
                reasons[i] = ["broker subtotal proceeds"]
        else:
            result["confirmed"].append(0)
        if "rowCount" in parent and (parent["rowCount"] != 1 or not (detail or "rowCount" in child)):
            for i in [0, 2] if detail else [0]:
                reasons.setdefault(i, []).append("row count")
        if not detail and parent.get("rowCount"):
            reasons.setdefault(0, [])
        if detail and parent.get("rowCount", 1) == 1 and not result["confirmed"]:
            result["confirmed"].append(0)
        if not detail:
            reasons.setdefault(1, []).append("unresolved Form 8949 category")
        if not detail and "rowCount" in child:
            reasons.setdefault(1, []).extend(["basis", "proceeds", "row count"])
        if detail:
            result["confirmed"].append(1)
            if 2 not in reasons:
                result["verified"] = [2]
        result["reasons"] = {str(i): sorted(v) for i, v in reasons.items()}
        result["conflicts"] = sorted(reasons)
    result["identities"] = [[] for _ in result["sales"]]
    return result
