"""Certified Form 1116 resolution evaluators for src/tax/form-1116-{baskets,extended,warnings}.ts."""

from __future__ import annotations

from z3 import And, BoolVal, IntVal, Not, Or, Sum

from common import _alloc_prop_exact_z3, _line_nonneg, _max0, _min2, concrete_values
from foreign_tax_vintages_sync import amt_carryover_expected
from form_1116 import FORM_1116_OUTPUT_KEYS, form_1116_model
from form_1116_resolution_cases import BRACKET_24_TOP, DIRECT_CAP, LTCG_TOPS, form_1116_resolution_sync_cases  # noqa: F401
from form_1116_resolution_model import (
    CARRYOVER_CATEGORIES, CATEGORIES, adjustment_review_model, category_review_model, combined_cap_model, election_model,
    general_carryback_model, line16_expected, line16_loss_model, section911_branch_expected, section_911_branch_model,
    vintage_ledger_model,
)

INPUT_PREFIX = {"passive": "foreignPassive", "general": "foreignGeneral", "foreignBranch": "foreignBranch", "section951a": "foreignSection951a"}
PRIOR_FIELD = {
    "passive": "priorForeignTaxCreditCarryforwardCents", "general": "priorForeignGeneralTaxCreditCarryforwardCents",
    "foreignBranch": "priorForeignBranchTaxCreditCarryforwardCents",
}
LEDGER_BASKET = {"passive": "passive", "general": "general", "foreignBranch": "foreign_branch"}
GAIN_FIELD = {
    "passive": "foreignQualifiedDividendsAndLtcgCents", "general": "foreignGeneralQdcgCents",
    "foreignBranch": "foreignBranchQdcgCents", "section951a": "foreignSection951aQdcgCents",
}


class Resolution:
    """One replay case: Z3 decides every gate and amount; Python only carries which optional facts were supplied."""

    def __init__(self, case: dict) -> None:
        self.case, self.mode, self.year = case, case["mode"], case["year"]
        self.input, self.ctx = case["input"], case["ctx"]
        self.line18 = _max0(IntVal(self.ctx["taxableIncomeBeforeFloorCents"]) + self.ctx.get("seniorDeductionCents", 0))
        self.gross = IntVal(self.ctx.get("worldwideGrossIncomeCents", self.ctx["totalIncomeCents"]))
        self.tax = IntVal(self.ctx["incomeTaxCents"])
        self.paid_raw = IntVal(self.ctx["foreignTaxPaidCents"])
        self.gain = IntVal(self.ctx.get("netCapitalGainCents", 0))
        self.top24 = case.get("top24Cents", BRACKET_24_TOP[case["status"]])
        self.warnings: list[list] = []
        self.prior = {name: self._prior(name) for name in CARRYOVER_CATEGORIES}
        self.incomes = {name: self.input.get(f"{INPUT_PREFIX[name]}IncomeCents") for name in CATEGORIES}
        self.paid = {name: self._line(self.input.get(f"{INPUT_PREFIX[name]}TaxPaidCents", 0)) for name in CATEGORIES[1:]}
        self.s911_split = self._section911_split()
        if self.s911_split is not None and self.s911_split["branchTaxPaidCents"] is not None:
            self.paid["foreignBranch"] = IntVal(self.s911_split["branchTaxPaidCents"])

    def _section911_split(self) -> dict | None:
        f2555, people = self.input.get("form2555"), self.input.get("foreignEarnedIncome")
        branch_raw = self.incomes["foreignBranch"]
        if not f2555 or not people or not branch_raw:
            return None
        inc_spouse = self.case.get("withoutParams", False) or self.case["status"] == "mfj"
        included = [p for p in people if inc_spouse or p.get("owner", "primary") == "primary"]
        wages = Sum([IntVal(0), *(self._line(p.get("foreignEarnedWagesCents", 0)) for p in included)])
        se = Sum([IntVal(0), *(self._line(p.get("foreignSelfEmploymentIncomeCents", 0)) for p in included)])
        tax_earned = Sum([IntVal(0), *(self._line(p.get("foreignTaxOnEarnedIncomeCents", 0)) for p in included)])
        b_gross = self._line(branch_raw)
        g_gross = self._line(self.incomes["general"]) if self.incomes["general"] is not None else IntVal(0)
        g_room = _max0(g_gross - wages)
        (g_se, b_se), _ = _alloc_prop_exact_z3(_min2(se, g_room + b_gross), [g_room, b_gross], self.mode)
        if not self._holds(b_se > 0):
            return None
        alloc = section_911_branch_model({
            "genGross": g_gross, "genExp": IntVal(self.input.get("foreignGeneralExpensesCents", 0)),
            "genTax": IntVal(self.input.get("foreignGeneralTaxPaidCents", 0)),
            "branchGross": b_gross, "branchExp": IntVal(self.input.get("foreignBranchExpensesCents", 0)),
            "branchTax": self.paid["foreignBranch"], "feie": IntVal(f2555.get("foreignEarnedIncomeExclusionCents", 0)),
            "housingExcl": IntVal(f2555.get("foreignHousingExclusionCents", 0)),
            "housingDed": IntVal(f2555.get("foreignHousingDeductionCents", 0)),
            "disallowedDed": IntVal(f2555.get("disallowedDeductionsCents", 0)),
            "genEarned": wages + g_se, "branchEarned": b_se, "genSe": g_se, "branchSe": b_se, "taxOnEarned": tax_earned,
        }, self.mode)
        branch_only = self.incomes["general"] is None and self.input.get("foreignGeneralTaxPaidCents", 0) == 0
        return {
            "generalIncome": concrete_values(alloc["generalIncome"]) if self.incomes["general"] is not None else None,
            "branchIncome": concrete_values(alloc["branchIncome"]),
            "branchTaxPaidCents": concrete_values({"t": alloc["branchCreditableTaxCents"]})["t"] if branch_only else None,
        }

    def _line(self, cents: int):
        return _line_nonneg(IntVal(cents), self.mode)

    def _holds(self, gate) -> bool:
        return concrete_values({"gate": gate})["gate"]

    def _vintages(self, name: str) -> list[tuple] | None:
        listed = self.input.get("foreignTaxCreditVintages")
        rows = [row for row in listed or [] if row["basket"] == LEDGER_BASKET[name]]
        if listed is None or (not rows and self.input.get(PRIOR_FIELD[name], 0) > 0):
            return None
        return [(row["taxYear"], self._line(row["amountCents"])) for row in sorted(rows, key=lambda row: row["taxYear"])]

    def _prior(self, name: str) -> dict:
        vintages = self._vintages(name)
        if vintages is None:
            scalar = self.input.get(PRIOR_FIELD[name], 0)
            if name == "passive":
                scalar = self.ctx.get("priorCarryforwardCents", 0)
            return {"vintages": None, "amount": self._line(scalar), "expired": IntVal(0)}
        ledger = vintage_ledger_model(IntVal(self.year), vintages, IntVal(0), IntVal(0))
        return {"vintages": vintages, "amount": ledger["prior"], "expired": ledger["expired"]}

    def _gain_facts(self, name: str) -> dict | None:
        foreign = self.input.get(GAIN_FIELD[name], None if name == "passive" else 0)
        if foreign is None or not self._holds(self.gain > 0):
            return None
        status = self.case["status"]
        every = Sum([IntVal(self.input.get(field, 0)) for field in GAIN_FIELD.values()])
        ordinary = _max0(self.line18 - self.gain)
        exception = And(ordinary <= self.top24, _line_nonneg(every, self.mode) < 2_000_000)
        return {
            "foreignQdcg": IntVal(foreign), "worldwideNcg": self.gain, "exception": exception,
            "l1": IntVal(LTCG_TOPS[status][0]), "l2": IntVal(LTCG_TOPS[status][1]),
        }

    def basket(self, name: str) -> dict:
        supplied = self.ctx.get("generalIncome") if name == "general" else None
        if self.s911_split is not None and name == "general" and self.s911_split["generalIncome"] is not None:
            supplied = self.s911_split["generalIncome"]
        elif self.s911_split is not None and name == "foreignBranch":
            supplied = self.s911_split["branchIncome"]
        income = supplied["foreignIncomeCents"] if supplied else self.incomes[name] or 0
        expenses = 0 if name == "section951a" else self.input.get(f"{INPUT_PREFIX[name]}ExpensesCents", 0)
        gross_foreign = None
        if supplied:
            expenses, gross_foreign = supplied.get("relatedExpensesCents", 0), IntVal(supplied.get("grossForeignIncomeCents", 0))
        row = form_1116_model(
            self.paid_raw if name == "passive" else self.paid[name], IntVal(income), self.line18, self.tax, self.mode,
            prior_carryforward=self.prior[name]["amount"] if name in self.prior else IntVal(0),
            worldwide_gross=self.gross, deduction=IntVal(self.ctx["deductionCents"]), related_expenses=IntVal(expenses),
            home_mortgage_interest=IntVal(self.ctx.get("itemizedInterest", {}).get("mortgageInterestCents", 0)),
            gross_foreign=gross_foreign, qdcg=self._gain_facts(name),
        )
        values = concrete_values({key: row[key] for key in FORM_1116_OUTPUT_KEYS})
        return values if name != "section951a" else values | {"carryforwardOutCents": 0}

    def settle(self, name: str, basket: dict | None) -> None:
        vintages = self.prior[name]["vintages"]
        if basket is None or vintages is None:
            return
        row = vintage_ledger_model(IntVal(self.year), vintages, IntVal(basket["allowedCreditCents"]), IntVal(basket["foreignTaxPaidCents"]))
        totals = concrete_values({key: row[key] for key in ("expired", "applied", "excess")})
        left = [[origin, concrete_values({"cents": cents})["cents"]] for (origin, _), cents in zip(vintages, row["remaining"], strict=True)]
        left.append([self.year, totals["excess"]])
        basket["ledger"] = [totals["expired"], totals["applied"], totals["excess"], [entry for entry in left if entry[1] > 0]]
        if totals["expired"] > 0:
            self.warnings.append(["FTC_FORM_1116_EXPIRED", [totals["expired"]], LEDGER_BASKET[name]])

    def passive_review(self, basket: dict) -> None:
        if basket["carryforwardOutCents"] > 0:
            kept = "vintages" if "ledger" in basket else "aggregate"
            self.warnings.append(["FTC_FORM_1116_CARRYFORWARD", [basket["carryforwardOutCents"]], kept])
        review = adjustment_review_model({
            "line18": self.line18, "gain": self.gain, "lots": IntVal(self.case.get("lots", 0)),
            "k1Gain": IntVal(self.input.get("k1LongTermCapitalGainCents", 0)), "section1231": IntVal(self.input.get("form4797Section1231GainCents", 0)),
            "foreignIncome": IntVal(basket["foreignPassiveIncomeCents"]), "top24": IntVal(self.top24),
            "taxPaid": IntVal(basket["foreignTaxPaidCents"]), "confirmed": BoolVal(self.input.get("scheduleDRateGainConfirmed") is True),
            "knowsBracket": BoolVal(not self.case.get("withoutParams", False)),
            "hasForeignGain": BoolVal(GAIN_FIELD["passive"] in self.input),
        })
        if self._holds(review):
            self.warnings.append(["FTC_FORM_1116_QDCG_ADJUSTMENT", [], ""])

    def amt_row(self, name: str, basket: dict, total_gross: int) -> dict:
        paid = self.paid_raw if name == "passive" else self.paid[name]
        gain = self._gain_facts(name)
        return {
            **{key: basket[key] for key in ("priorCarryforwardCents", "relatedExpensesCents", "grossForeignIncomeCents")},
            "foreignIncomeCents": basket["foreignPassiveIncomeCents"],
            "totalGrossForeignIncomeCents": total_gross,
            **({"worldwideTotalAssetsCents": self.input["worldwideTotalAssetsCents"]} if "worldwideTotalAssetsCents" in self.input else {}),
            **({"foreignAssetsCents": self.input[f"{INPUT_PREFIX[name]}AssetsCents"]} if f"{INPUT_PREFIX[name]}AssetsCents" in self.input else {}),
            **concrete_values({"foreignTaxPaidCents": paid, "worldwideGrossIncomeCents": self.gross, "gainCents": gain["foreignQdcg"] if gain else -1}),
        }

    def result(self, baskets: dict, totals: dict, summary: dict | None, amt: dict | None) -> dict:
        return {**concrete_values(totals), "baskets": baskets, "summary": summary, "amt": amt, "warnings": self.warnings}

    def passive_only(self) -> dict:
        basket = self.basket("passive")
        self.settle("passive", basket)
        self.passive_review(basket)
        cap = DIRECT_CAP[self.case["status"]]
        choice = election_model(self.paid_raw, self.tax, IntVal(cap), IntVal(basket["priorCarryforwardCents"]), IntVal(basket["allowedCreditCents"]))
        values = concrete_values(choice)
        if values["better"]:
            cents = [basket["allowedCreditCents"], basket["carryforwardOutCents"], cap, values["direct"], values["forfeited"]]
            self.warnings.append(["FTC_904J_ELECTION_AVAILABLE", cents, ""])
        credit = basket["allowedCreditCents"]
        totals = {
            "allowedCents": credit, "regularCreditCents": credit, "amtDirectCreditCents": 0, "carryforwardOutCents": basket["carryforwardOutCents"],
            "requiresForm1116Review": self.incomes["passive"] is None,
        }
        return self.result({"passive": basket}, totals, None, {"passive": self.amt_row("passive", basket, basket["grossForeignIncomeCents"])})

    def direct(self) -> dict:
        cap = IntVal(DIRECT_CAP[self.case["status"]])
        ledger = self.prior["passive"]
        prior = ledger["amount"] if ledger["vintages"] is not None else IntVal(self.input.get(PRIOR_FIELD["passive"], 0))
        blocked, review = prior > 0, Or(prior > 0, self.paid_raw > cap)
        credit = _min2(self.paid_raw, cap)
        row = election_model(self.paid_raw, self.tax, cap, prior, IntVal(0))
        flags = concrete_values({"blocked": blocked, "review": review, "forfeited": row["forfeited"], "direct": row["direct"]})
        allowed = IntVal(0) if flags["blocked"] else credit
        baskets = {}
        for name in ("passive", "general"):
            if self._holds(self.prior[name]["expired"] > 0):
                zero = form_1116_model(IntVal(0), IntVal(0), self.line18, self.tax, self.mode, related_expenses=IntVal(0))
                baskets[name] = concrete_values({key: zero[key] for key in FORM_1116_OUTPUT_KEYS})
        if not flags["review"] and flags["forfeited"] > 0:
            self.warnings.append(["FTC_904J_CARRYOVER_FORFEITED", [flags["direct"], flags["forfeited"]], ""])
        for name, basket in baskets.items():
            self.settle(name, basket)
        totals = {
            "allowedCents": allowed, "regularCreditCents": _min2(allowed, self.tax),
            "amtDirectCreditCents": IntVal(0) if flags["review"] else credit, "carryforwardOutCents": 0, "requiresForm1116Review": flags["review"],
        }
        return self.result(baskets, totals, None, None)

    def general_carryback(self, basket: dict) -> None:
        evidence = self.input.get("foreignGeneralCarryback")
        if not evidence or not evidence["eligible"] or self.incomes["general"] is None or evidence["priorTaxYear"] + 1 != self.year:
            return
        row = general_carryback_model(
            IntVal(basket["foreignTaxPaidCents"]), IntVal(basket["limitationCents"]), IntVal(basket["carryforwardOutCents"]),
            IntVal(evidence["priorExcessLimitationCents"]), self.mode,
        )
        basket["generalCarryback"] = {"priorTaxYear": evidence["priorTaxYear"], **concrete_values(row)}

    def combined(self, present: dict) -> dict:
        baskets = {name: self.basket(name) for name in CATEGORIES if present[name]}
        if self.case.get("line16Accounts") is not None:
            l16_in = [
                {
                    "adjusted": IntVal(baskets[n]["adjustedForeignPassiveIncomeCents"]),
                    "expenses": IntVal(baskets[n]["relatedExpensesCents"]),
                    "deduction": IntVal(baskets[n]["allocatedDeductionCents"]),
                    "line4a": IntVal(baskets[n]["line4aInterestCents"]),
                    "line4b": IntVal(baskets[n]["line4bInterestCents"]),
                    "wti": IntVal(baskets[n]["adjustedWorldwideTaxableIncomeCents"]),
                    "regTax": IntVal(baskets[n]["regularTaxCents"]),
                    "paid": IntVal(baskets[n]["foreignTaxPaidCents"]),
                    "prior": IntVal(baskets[n]["priorCarryforwardCents"]),
                } if n in baskets else None
                for n in CATEGORIES
            ]
            l16 = line16_loss_model(l16_in, self.mode, self.case["line16Accounts"])
            for idx, name in enumerate(CATEGORIES):
                if name in baskets:
                    baskets[name] |= concrete_values(l16["updated"][idx])
        amounts = {key: [IntVal(baskets[name][key] if name in baskets else 0) for name in CATEGORIES] for key in ("allowedCreditCents", "carryforwardOutCents")}
        capped = combined_cap_model(amounts["allowedCreditCents"], amounts["carryforwardOutCents"], self.tax, self.mode)
        cap = concrete_values({"regularTaxCapCents": capped["cap"], "regularTaxCapAppliedCents": capped["applied"]})
        for index, name in enumerate(CATEGORIES):
            if name in baskets:
                baskets[name] |= concrete_values({"allowedCreditCents": capped["allowed"][index], "carryforwardOutCents": capped["carry"][index]})
        if cap["regularTaxCapAppliedCents"] == 0 and "general" in baskets:
            self.general_carryback(baskets["general"])
        for name in CARRYOVER_CATEGORIES:
            self.settle(name, baskets.get(name))
        if "passive" in baskets:
            self.passive_review(baskets["passive"])
        self.carryover_notices(baskets)
        if cap["regularTaxCapAppliedCents"] > 0:
            self.warnings.append(["FTC_FORM_1116_REGULAR_TAX_CAP", [cap["regularTaxCapAppliedCents"]], ""])
        allowed = Sum(capped["allowed"])
        totals = {
            "allowedCents": allowed, "regularCreditCents": allowed, "amtDirectCreditCents": 0,
            "carryforwardOutCents": Sum(capped["carry"]), "requiresForm1116Review": False,
        }
        credit = {name: baskets[name]["allowedCreditCents"] if name in baskets else None for name in CATEGORIES}
        summary = cap | {"credits": [credit["passive"] or 0, credit["general"] or 0, credit["foreignBranch"], credit["section951a"]]}
        gross = {name: max(0, income or 0) for name, income in self.incomes.items()}
        if self.s911_split is not None and self.s911_split["generalIncome"] is not None:
            g_in = self.s911_split["generalIncome"]
            gross["general"] = max(0, g_in["foreignIncomeCents"], g_in.get("grossForeignIncomeCents", 0))
        elif supplied := self.ctx.get("generalIncome"):
            gross["general"] = max(0, supplied["foreignIncomeCents"], supplied.get("grossForeignIncomeCents", 0))
        if self.s911_split is not None:
            b_in = self.s911_split["branchIncome"]
            gross["foreignBranch"] = max(0, b_in["foreignIncomeCents"], b_in.get("grossForeignIncomeCents", 0))
        total_gross = concrete_values({"total": self._line(sum(gross.values()))})["total"]
        return self.result(baskets, totals, summary, {name: self.amt_row(name, basket, total_gross) for name, basket in baskets.items()})

    def carryover_notices(self, baskets: dict) -> None:
        general, branch, minimum = (baskets.get(name) for name in CATEGORIES[1:])
        if general and general["carryforwardOutCents"] > 0:
            back = general.get("generalCarryback")
            cents = [general["carryforwardOutCents"]]
            if back:
                kept = concrete_values({"kept": IntVal(back["currentYearCarryforwardCents"]) + back["priorCarryforwardRemainingCents"]})["kept"]
                cents = [back["carrybackCents"], kept]
            self.warnings.append(["FTC_FORM_1116_GENERAL_CARRYFORWARD", cents, ""])
        if branch and branch["carryforwardOutCents"] > 0:
            self.warnings.append(["FTC_FORM_1116_BRANCH_CARRYFORWARD", [branch["carryforwardOutCents"]], ""])
        if minimum:
            unused = concrete_values({"cents": IntVal(minimum["foreignTaxPaidCents"]) - minimum["allowedCreditCents"]})["cents"]
            if unused > 0:
                self.warnings.append(["FTC_FORM_1116_SECTION_951A_NO_CARRYOVER", [unused], ""])

    def resolve(self) -> dict:
        given = {name: BoolVal(self.incomes[name] is not None) for name in CATEGORIES}
        history = {name: Or(row["amount"] > 0, row["expired"] > 0) for name, row in self.prior.items()}
        listed = BoolVal(self.prior["passive"]["vintages"] is not None)
        passive_history = And(listed, history["passive"])
        activity = {name: Or(given[name], self.paid[name] > 0) for name in CATEGORIES[1:]}
        rarer = Or(activity["foreignBranch"], history["foreignBranch"], activity["section951a"])
        general_live = Or(activity["general"], self.prior["general"]["amount"] > 0)
        expired_only = And(
            Not(rarer), Not(general_live), Not(given["passive"]), Not(And(listed, self.prior["passive"]["amount"] > 0)),
            Or(self.prior["passive"]["expired"] > 0, self.prior["general"]["expired"] > 0),
        )
        has_general = And(Or(general_live, self.prior["general"]["expired"] > 0), Not(expired_only))
        income = IntVal(self.incomes["passive"] or 0)
        wants_form = Or(passive_history, And(given["passive"], Or(income > 0, self.paid_raw > DIRECT_CAP[self.case["status"]])))
        route = concrete_values({
            "passive": Or(passive_history, given["passive"], self.paid_raw > 0, IntVal(self.ctx.get("priorCarryforwardCents", 0)) > 0),
            "general": has_general, "foreignBranch": Or(activity["foreignBranch"], history["foreignBranch"]), "section951a": activity["section951a"],
            "combined": Or(rarer, has_general), "form": And(wants_form, Not(expired_only)),
        })
        if route["combined"]:
            result = self.combined(route)
            if self._holds(rarer) and not self.input.get("foreignGeneralCarryback") and self.case.get("line16Accounts") is None:
                return {**result, "directExtended": result}
            return result
        return self.passive_only() if route["form"] else self.direct()


def _part_one(case: dict) -> dict:
    keys = ("income", "expenses", "deduction", "adjusted", "paid", "prior")
    given = [case["baskets"].get(name) for name in CATEGORIES]
    rows = [{**{key: IntVal((basket or {}).get(key, 0)) for key in keys}, "present": BoolVal(basket is not None)} for basket in given]
    for row, basket in zip(rows, given, strict=True):
        row["deduction"] += (basket or {}).get("line4a", 0) + (basket or {}).get("line4b", 0)
    review = category_review_model(rows)
    entered = case["input"]

    def unexpensed(prefix: str):
        return And(IntVal(entered.get(f"{prefix}IncomeCents", 0)) > 0, BoolVal(f"{prefix}ExpensesCents" not in entered))

    _mortgage, investment = case.get("interest", (0, 0))
    itemized = BoolVal("interest" in case)
    total_gross_foreign = sum((basket or {}).get("income", 0) for basket in given)
    active_keys = [name for name, basket in zip(CATEGORIES, given, strict=True) if basket is not None]
    missing_assets = entered.get("worldwideTotalAssetsCents", 0) <= 0 or any(
        f"{INPUT_PREFIX[name]}AssetsCents" not in entered for name in active_keys
    )
    flags = concrete_values({
        "interest": And(review["active"], itemized, IntVal(investment) > 0, IntVal(total_gross_foreign) > 500_000, BoolVal(missing_assets)),
        "lumpSum": And(review["active"], itemized, BoolVal(not case.get("scheduleA", False)), IntVal(entered.get("itemizedDeductionsCents", 0)) > 0),
        "line2": And(review["active"], Or(unexpensed("foreignGeneral"), unexpensed("foreignBranch")), IntVal(case["businessDeductions"]) > 0),
        "active": review["active"], **{f"loss{i}": loss for i, loss in enumerate(review["losses"])},
    })
    names = ("passive", "general", "foreign branch", "section 951A")
    losses = [name for i, name in enumerate(names) if flags[f"loss{i}"] and flags["active"]]
    sources = case["netOnly"] if flags["active"] else []
    return {"interest": flags["interest"], "lumpSum": flags["lumpSum"], "line2": flags["line2"], "netOnly": ", ".join(sources) or None, "losses": ", ".join(losses) or None}


def _untaxed(case: dict) -> dict:
    """Categories entered without any foreign tax still reach the AMT Form 1116, with zero tax."""
    total_gross = sum(case["incomes"])
    amt = {
        name: {
            "foreignTaxPaidCents": 0, "priorCarryforwardCents": 0, "foreignIncomeCents": income, "relatedExpensesCents": 0,
            "grossForeignIncomeCents": income, "worldwideGrossIncomeCents": case["gross"],
            "totalGrossForeignIncomeCents": total_gross, "gainCents": -1,
        }
        for name, income in zip(CATEGORIES[1:], case["incomes"], strict=True)
    }
    extra = {}
    if "amtCarryover" in case:
        settled = amt_carryover_expected({"year": case["year"], "mode": case["mode"], "inputs": case["amtCarryover"]})
        extra = {"amtCarryforwardOutCents": settled["amtCarryforwardOutCents"], "amtWarnings": settled["warnings"]}
    return {"allowedCents": 0, "carryforwardOutCents": 0, "amt": amt, **extra}


def form_1116_resolution_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "untaxed":
        return _untaxed(case)
    if kind == "partOne":
        return _part_one(case)
    if kind == "line16":
        return line16_expected(case)
    if kind == "section911Branch":
        return section911_branch_expected(case)
    if kind == "amtCarryover":
        return amt_carryover_expected(case)
    return Resolution(case).resolve()
