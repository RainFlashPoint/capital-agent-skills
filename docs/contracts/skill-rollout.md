# Controlled Skill rollout and rollback

SKL-008 stores an explicit shadow or canary plan for an immutable candidate.
The plan records the baseline and candidate artifact digests, runtime route
capability, independent approval and a digest of the plan. A runtime must
declare support for the selected mode; unsupported routing fails closed. Plans
always preserve `defaultRoute: unchanged`, so creating or promoting a plan does
not silently make a candidate the production default.

`RolloutStore.observe` records safety, correctness and cross-project regression
observations. Promotion requires the latest observation to pass safety and
correctness and report no regression. `rollback` is an explicit operation that
requires a reason and evidence and restores the exact baseline digest. The
append-only transition log makes plan, observation, promotion and rollback
auditable; there is no automatic self-modification or automatic rollback.
