from __future__ import annotations


def _case(name, *, excluded_w2_count=0, categories=None, target=None, **input_overrides):
    return {
        "name": name,
        "excludedW2Count": excluded_w2_count,
        "input": input_overrides,
        "expected": None if categories is None else {"categories": categories, "target": target},
    }


def non_joint_spouse_extra_cases():
    spouse_int = [{"owner": "spouse", "box1InterestCents": 100}]
    return {
        "nonJointSpouse": [
            _case(
                "mfj-with-spouse-form-is-clean",
                filingStatus="mfj",
                w2s=[{"owner": "spouse"}],
                form1099Ints=spouse_int,
            ),
            _case(
                "w2-index-zero-and-count",
                excluded_w2_count=1,
                w2s=[{"owner": "spouse"}],
                form1099Ints=spouse_int,
                categories=[["W-2", 1], ["Form 1099-INT", 1]],
                target={"group": "w2s", "index": 0, "field": "owner"},
            ),
            _case(
                "no-w2-excluded-zero",
                form1099Ints=spouse_int,
                categories=[["Form 1099-INT", 1]],
                target={"group": "form1099Ints", "index": 0, "field": "owner"},
            ),
            _case(
                "primary-w2-keeps-technical-target",
                excluded_w2_count=1,
                w2s=[{"owner": "primary"}],
                form1099Ints=spouse_int,
                categories=[["W-2", 1], ["Form 1099-INT", 1]],
                target={"section": "review-section-tech"},
            ),
            _case(
                "primary-schedule-c-does-not-trigger",
                scheduleCOwner="primary",
                scheduleCNetProfitCents=100,
                form1099Ints=spouse_int,
                categories=[["Form 1099-INT", 1]],
                target={"group": "form1099Ints", "index": 0, "field": "owner"},
            ),
            _case(
                "spouse-owner-one-cent-net-profit-triggers",
                scheduleCOwner="spouse",
                scheduleCNetProfitCents=1,
                form1099Ints=spouse_int,
                categories=[["Schedule C", 1], ["Form 1099-INT", 1]],
                target={"section": "review-section-tech"},
            ),
            _case(
                "spouse-scalar-one-cent-profit-triggers",
                spouseScheduleCNetProfitCents=1,
                form1099Ints=spouse_int,
                categories=[["Schedule C", 1], ["Form 1099-INT", 1]],
                target={"section": "review-section-tech"},
            ),
            _case(
                "spouse-business-triggers",
                scheduleCBusinesses=[{"owner": "spouse"}],
                form1099Ints=spouse_int,
                categories=[["Schedule C", 1], ["Form 1099-INT", 1]],
                target={"section": "review-section-tech"},
            ),
            _case(
                "primary-business-count-uses-minimum-one",
                spouseScheduleCNetProfitCents=1,
                scheduleCBusinesses=[{"owner": "primary"}, {"owner": "primary"}],
                categories=[["Schedule C", 1]],
                target={"section": "review-section-tech"},
            ),
            _case(
                "primary-forms-are-not-spouse-income",
                form1099Ints=spouse_int,
                form1099Divs=[{"owner": "primary"}],
                form1099Necs=[{"owner": "primary"}],
                form1099Miscs=[{"owner": "primary"}],
                form1099Gs=[{"owner": "primary"}],
                form1099Ks=[{"owner": "primary"}],
                formW2Gs=[{"owner": "primary"}],
                ssa1099s=[{"recipient": "primary"}],
                capitalLots=[{"owner": "primary"}],
                k1s=[{"owner": "primary"}],
                scheduleK1s=[{"owner": "primary"}],
                categories=[["Form 1099-INT", 1]],
                target={"group": "form1099Ints", "index": 0, "field": "owner"},
            ),
            _case(
                "spouse-k1-and-schedule-k1-trigger",
                k1s=[{"owner": "spouse"}],
                scheduleK1s=[{"owner": "spouse"}],
                categories=[["Schedule K-1", 2]],
                target={"section": "review-section-tech"},
            ),
            _case("empty-input-is-clean"),
        ]
    }
