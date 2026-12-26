"""Synthetic owner and recipient rows for the non-joint spouse income review; expected values come from non_joint_spouse.py."""

from __future__ import annotations

SPOUSE, PRIMARY, JOINT = {"owner": "spouse"}, {"owner": "primary"}, {"owner": "joint"}
OWNED_GROUPS = (
    "form1099Ints", "form1099Divs", "form1099Necs", "form1099Miscs", "form1099Gs", "form1099Ks", "formW2Gs", "capitalLots",
    "k1s", "scheduleK1s", "form1099SAs", "form1099Qs", "form1098Es", "foreignEarnedIncome",
)
SINGULAR_GROUPS = ("scheduleF", "clergyTax", "form2106")


def _tips(owner="primary", cash=0, reported=0, under20=0, allocated=0):
    return {
        "owner": owner,
        "cashTipsReceivedCents": cash,
        "tipsReportedToEmployerCents": reported,
        "tipsUnder20MonthlyCents": under20,
        "allocatedTipsCents": allocated,
    }


def _case(excluded_w2_count=0, *, undefined=(), **given):
    return {"excludedW2Count": excluded_w2_count, "input": given, "undefined": list(undefined)}


def non_joint_spouse_extra_cases():
    interest = {"form1099Ints": [SPOUSE]}
    return {
        "nonJointSpouse": [
            _case(),
            _case(undefined=["scheduleCBusinesses", "k1s", "scheduleK1s", "foreignEarnedIncome", "foreignAssets"]),
            _case(filingStatus="mfj", w2s=[SPOUSE], **interest),
            _case(filingStatus="mfj", qualifyingSurvivingSpouse=True, **interest),
            _case(filingStatus="mfs", **interest),
            _case(1, w2s=[SPOUSE], **interest),
            _case(2, w2s=[PRIMARY, SPOUSE, SPOUSE]),
            _case(1, w2s=[PRIMARY], **interest),
            _case(w2s=[SPOUSE], **interest),
            _case(scheduleCOwner="primary", scheduleCNetProfitCents=100, **interest),
            _case(scheduleCOwner="spouse", scheduleCNetProfitCents=1, **interest),
            _case(scheduleCOwner="spouse", scheduleCNetProfitCents=-1),
            _case(scheduleCOwner="spouse", **interest),
            _case(spouseScheduleCNetProfitCents=1, **interest),
            _case(spouseScheduleCNetProfitCents=1, undefined=["scheduleCBusinesses"]),
            _case(spouseScheduleCNetProfitCents=1, scheduleCBusinesses=[PRIMARY, PRIMARY]),
            _case(scheduleCBusinesses=[SPOUSE], **interest),
            _case(scheduleCBusinesses=[SPOUSE, PRIMARY, SPOUSE]),
            _case(scheduleCOwner="spouse", form1099Miscs=[{}, PRIMARY, SPOUSE]),
            _case(scheduleCOwner="spouse", form1099Miscs=[{"subjectToSeTax": True}, {"subjectToSeTax": True, "owner": "primary"}]),
            _case(form1099Miscs=[{}, SPOUSE]),
            _case(ssa1099s=[{}, {"recipient": "primary"}, {"recipient": "spouse"}]),
            _case(ssa1099s=[{}]),
            _case(ssa1099s=[{"recipient": "primary"}], **{group: [PRIMARY] for group in OWNED_GROUPS}),
            _case(ssa1099s=[{"recipient": "spouse"}], **{group: [SPOUSE] for group in OWNED_GROUPS}),
            _case(k1s=[SPOUSE], scheduleK1s=[SPOUSE]),
            _case(form4137=_tips("spouse")),
            _case(form4137=_tips("spouse", cash=1)),
            _case(form4137=_tips("spouse", reported=1)),
            _case(form4137=_tips("spouse", under20=1)),
            _case(form4137=_tips("spouse", allocated=1)),
            _case(form4137=_tips("primary", cash=1)),
            _case(form4137={**_tips("spouse", cash=1), "employers": [PRIMARY, SPOUSE]}),
            _case(form4137={**_tips("primary"), "employers": [SPOUSE, SPOUSE]}),
            _case(form4137={**_tips("primary")}),
            _case(form8919={"owner": "spouse", "totalWagesCents": 100, "reasonCode": "G"}),
            _case(form8919={"owner": "spouse", "totalWagesCents": 100}),
            _case(form8919={"owner": "spouse", "reasonCode": "G"}),
            _case(form8919={"owner": "primary", "totalWagesCents": 100, "reasonCode": "G"}),
            _case(form8919={"employers": [], "entries": [PRIMARY, SPOUSE]}),
            _case(form8919={"employers": [PRIMARY], "entries": [SPOUSE]}),
            _case(form8919={"owner": "spouse", "totalWagesCents": 0, "reasonCode": "A", "employers": [SPOUSE]}),
            _case(form8919={}),
            _case(foreignAssets={"assets": [PRIMARY, JOINT]}),
            _case(foreignAssets={"assets": [PRIMARY, SPOUSE, JOINT, SPOUSE]}),
            _case(foreignAssets={}),
            *[_case(**{group: row}) for group in SINGULAR_GROUPS for row in (PRIMARY, SPOUSE, {})],
            _case(form1099Ints=[SPOUSE], scheduleF=SPOUSE, clergyTax=SPOUSE, form2106=SPOUSE),
            *[_case(**{group: rows}) for group in OWNED_GROUPS for rows in ([PRIMARY, SPOUSE], [SPOUSE, SPOUSE], [PRIMARY, PRIMARY, SPOUSE, PRIMARY])],
        ]
    }
