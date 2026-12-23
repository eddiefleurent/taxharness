"""Dispatcher for reconciler Z3 proofs and Bun sync evaluators."""

from __future__ import annotations

from crypto_1099da_lots import crypto_1099da_lots_expected, prove_crypto_1099da_lots
from disability_retirement import disability_retirement_expected, prove_disability_retirement
from equity_comp_reconciler import equity_comp_reconciler_expected, prove_equity_comp_reconciler
from form_6198 import form_6198_expected, prove_form_6198
from form_7203 import form_7203_expected, prove_form_7203
from form_8801 import form_8801_expected, prove_form_8801
from k1_qbi import k1_qbi_expected, prove_k1_qbi
from k1_self_employment import k1_self_employment_expected, prove_k1_self_employment
from pass_through_gains import pass_through_gains_expected, prove_pass_through_gains
from section_904j import prove_section_904j, section_904j_expected
from form_2555 import form_2555_expected, prove_form_2555
from foreign_assets import foreign_assets_expected, prove_foreign_assets
from schedule_k1 import prove_schedule_k1, schedule_k1_expected
from form_8582_depreciation import form_8582_depreciation_expected, prove_form_8582_depreciation
from form_8863_merge import form_8863_merge_expected, prove_form_8863_merge
from form_8949_allocation import form_8949_allocation_expected, prove_form_8949_allocation
from pipeline_crossfoot import pipeline_crossfoot_expected, prove_pipeline_crossfoot
from pipeline_dedupe import pipeline_dedupe_expected, prove_pipeline_dedupe
from pipeline_dedupe_lots import pipeline_dedupe_lots_expected, prove_pipeline_dedupe_lots
from prior_packet_rollover import prior_packet_rollover_expected, prove_prior_packet_rollover
from wash_sale_chains import prove_wash_sale_chains, wash_sale_chains_expected
from wash_sale_rollover import prove_wash_sale_rollover, wash_sale_rollover_expected

RECONCILER_PROOFS = {
    "wash_sale_chains": prove_wash_sale_chains,
    "crypto_1099da_lots": prove_crypto_1099da_lots,
    "equity_comp_reconciler": prove_equity_comp_reconciler,
    "form_8949_allocation": prove_form_8949_allocation,
    "pipeline_crossfoot": prove_pipeline_crossfoot,
    "pipeline_dedupe_lots": prove_pipeline_dedupe_lots,
    "disability_retirement": prove_disability_retirement,
    "form_8582_depreciation": prove_form_8582_depreciation,
    "form_8863_merge": prove_form_8863_merge,
    "pipeline_dedupe": prove_pipeline_dedupe,
    "wash_sale_rollover": prove_wash_sale_rollover,
    "prior_packet_rollover": prove_prior_packet_rollover,
    "form_7203": prove_form_7203,
    "form_6198": prove_form_6198,
    "schedule_k1": prove_schedule_k1,
    "k1_self_employment": prove_k1_self_employment,
    "k1_qbi": prove_k1_qbi,
    "pass_through_gains": prove_pass_through_gains,
    "section_904j": prove_section_904j,
    "form_2555": prove_form_2555,
    "foreign_assets": prove_foreign_assets,
    "form_8801": prove_form_8801,
}

RECONCILER_EVALUATORS = {
    "washSaleChains": wash_sale_chains_expected,
    "crypto1099daLots": crypto_1099da_lots_expected,
    "equityCompReconciler": equity_comp_reconciler_expected,
    "form8949Allocation": form_8949_allocation_expected,
    "pipelineCrossfoot": pipeline_crossfoot_expected,
    "pipelineDedupeLots": pipeline_dedupe_lots_expected,
    "disabilityRetirement": disability_retirement_expected,
    "form8582Depreciation": form_8582_depreciation_expected,
    "form8863Merge": form_8863_merge_expected,
    "pipelineDedupe": pipeline_dedupe_expected,
    "washSaleRollover": wash_sale_rollover_expected,
    "priorPacketRollover": prior_packet_rollover_expected,
    "form7203": form_7203_expected,
    "form6198": form_6198_expected,
    "scheduleK1": schedule_k1_expected,
    "k1SelfEmployment": k1_self_employment_expected,
    "k1Qbi": k1_qbi_expected,
    "passThroughGains": pass_through_gains_expected,
    "section904j": section_904j_expected,
    "form2555": form_2555_expected,
    "foreignAssets": foreign_assets_expected,
    "form8801": form_8801_expected,
}

RECONCILER_SYNC_SPECS = (
    ("washSaleChains", "wash-sale chains & ledger rows"),
    ("crypto1099daLots", "1099-DA crypto wallet lot & reconciliation rows"),
    ("equityCompReconciler", "equity compensation reconciler & W-2 shortfall rows"),
    ("form8949Allocation", "Form 8949 paired-box whole-dollar allocation rows"),
    ("pipelineCrossfoot", "pipeline crossfoot dominance & native-PDF pre-image interval rows"),
    ("pipelineDedupeLots", "pipeline dedupe-lots multiset & owner-separation rows"),
    ("disabilityRetirement", "disability retirement earned income & review gating rows"),
    ("form8582Depreciation", "Form 4562 Schedule E depreciation routing & OOB warning rows"),
    ("form8863Merge", "Form 8863 canonical student deduplication & 20-student cap rows"),
    ("pipelineDedupe", "pipeline 1099-R key & info-return dedupeBy rows"),
    ("washSaleRollover", "next-year deferred wash-sale basis split, broker hold & 1223(3) term rows"),
    ("priorPacketRollover", "filed-packet vintage expiry, Form 2210 safe harbor & ledger conservation rows"),
    ("form7203", "Form 7203 stock/debt basis ordering, restoration, repayment & 704(d) partnership rows"),
    ("form6198", "Form 6198 at-risk deductible loss, carryover & 465(e) recapture rows"),
    ("scheduleK1", "Schedule K-1 basis -> at-risk tiers and Schedule E/B/D/4797/AMT/SE routing rows"),
    ("k1SelfEmployment", "K-1 Schedule SE earnings, OASDI wage-base sharing & half-SE attribution rows"),
    ("k1Qbi", "K-1 section 199A trades, loss-limit QBI deferral, half-SE shares & REIT/PTP rows"),
    ("passThroughGains", "excess-basis distribution & repayment gain, 1231(c) lookback & passive 1231 Schedule E rows"),
    ("section904j", "904(j) direct-credit election vs Form 1116 forfeiture and advisory rows"),
    ("form2555", "Form 2555 exclusion, housing, 911(d)(6) and foreign earned income tax worksheet rows"),
    ("foreignAssets", "Form 8938 and FBAR threshold and Schedule B Part III rows"),
    ("form8801", "Form 8801 credit generated, allowed, carryforward & exclusion-item input rows"),
)
