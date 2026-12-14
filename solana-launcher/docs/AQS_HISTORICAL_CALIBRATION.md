# Audience Quality Score: historical calibration protocol

## Current status

AQS is a heuristic ranking score from public profile and recent-post metrics. It is
not a probability that a follower is genuine, and the current organic-audience
range is not independently validated. Do not describe it as a verified count.

## Required labels

A calibration row must contain:
- the AQS and exact input snapshot timestamp;
- total follower count captured at that timestamp;
- an independently adjudicated organic-follower count;
- a non-empty label source / audit reference;
- the label definition, adjudication method, reviewer agreement, and uncertainty
  recorded outside the score itself.

Do not infer organic followers from AQS, engagement, or the same features used to
produce AQS. That would be circular validation.

## Evaluation

`lib/trade/audience-quality-calibration.ts` provides an offline evaluator. It
compares score / 100 with the observed organic-follower share and reports MAE,
mean bias, Brier score, and equal-width-bin expected calibration error. Invalid
or unauditable labels are excluded and counted. A report is withheld until at
least 30 independent labelled observations are available by default.

## Evaluation design

1. Freeze the scoring implementation and its version.
2. Capture profile metrics and AQS at time T.
3. Obtain the independent label for the same profile and point-in-time population.
4. Split by time, not randomly: earlier observations for any calibration fitting;
   a later untouched period for final evaluation.
5. Report sample size, excluded rows, label coverage, confidence intervals,
   population, date range, and all limitations.
6. Re-run separately by account-size band and source/collection mode. Do not
   silently combine incomparable populations.

## Guardrails

- No calibration transform is applied by this change.
- No labels or historical outcomes are fabricated.
- Do not lower the 30-row gate merely to obtain a report.
- A high score is not proof of authentic followers; a low score is not proof of
  fraud.
- Until independent labels exist, UI language must call AQS a heuristic signal.
