"""Synthetic owner and recipient rows for the non-joint spouse income review; expected values come from non_joint_spouse.py."""

from __future__ import annotations

SPOUSE, PRIMARY = {"owner": "spouse"}, {"owner": "primary"}
OWNED_GROUPS = (
    "form1099Ints", "form1099Divs", "form1099Necs", "form1099Miscs", "form1099Gs", "form1099Ks", "formW2Gs", "capitalLots", "k1s", "scheduleK1s",
)


def _case(excluded_w2_count=0, *, undefined=(), **given):
    return {"excludedW2Count": excluded_w2_count, "input": given, "undefined": list(undefined)}


def non_joint_spouse_extra_cases():
    interest = {"form1099Ints": [SPOUSE]}
    return {
        "nonJointSpouse": [
            _case(),
            _case(undefined=["scheduleCBusinesses", "k1s", "scheduleK1s"]),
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
            *[_case(**{group: rows}) for group in OWNED_GROUPS for rows in ([PRIMARY, SPOUSE], [SPOUSE, SPOUSE], [PRIMARY, PRIMARY, SPOUSE, PRIMARY])],
        ]
    }
