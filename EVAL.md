# Evaluation

The local IM pilot has a separate synthetic end-to-end check in the same
command. Run `node src/test/eval/im.cjs` to check only the IM runner. See the
[IM pilot guide](docs/IM-PILOT.md#evaluate) for the schedule, source coverage,
notification and knowledge acceptance cases.

## Reproduce the synthetic evaluation

Run `./scripts/eval -o` with JDK 21, Maven and Node.js 20 or later. Omit `-o` if Maven needs to download dependencies. The runner starts a fresh loopback server with temporary storage and evaluates its API snapshots using the same JavaScript as the desk. [Scenario labels](src/test/eval/scenarios.json) define the expected outputs. The runner writes expected and actual results to `target/eval-report.json` and exits with an error if any differ.

| Evaluation | Result |
| --- | ---: |
| Shift replay, scope, freshness, notices and outcomes | 19 / 19 |
| Local import, replay, references and pilot | 13 / 13 |
| Harness Lab pilot scenarios | 12 / 12 |
| Jira and grooming snapshot | 6 / 6 |
| Confluence, GitLab and sprint review | 5 / 5 |
| Knowledge retrieval, citations and abstention | 11 / 11 |
| Correct source paragraph when labeled, subset of knowledge | 5 / 5 |
| Title-only retrieval with first paragraph, same knowledge queries | 3 / 11 |

The 19 shift checks share one synthetic event sequence. They capture wrong environment and region, unknown case IDs, conflicting evidence, a recovery check without user confirmation and recurrence after recorded recovery. The 11 queries use the seven bundled example articles. The paired baseline uses the same lexical matching, collection filter and queries, with titles as its only searchable field and the first paragraph as its citation. A query passes only if its top article and any labeled paragraph match, or if it returns nothing when the label expects abstention.

The import checks run the command entry point against the bundled example and matching temporary external files. They exercise environment separation, later receipts and replay cutoffs, duplicate delivery, conflicting IDs, and missing or ambiguous mappings. They also verify that an invalid free-text field fails without echoing its contents. The report cites the relevant training paragraph and withholds references for symptoms with no matching guide. The pilot is checked with three matching cutoffs, a deliberately incorrect label and an invalid plan.

These scores establish regression coverage for the supplied examples. Live detection rates, notification delivery, citation quality across private documents and recommendation accuracy on real incidents remain unmeasured.

## Harness Lab pilot

The [frozen scenarios](src/test/eval/harness-pilot.cjs) apply the Harness Lab approach to the local import path. They cover stale checks, unknown impact, wrong scope, late receipt, redelivery, conflicting evidence, missing mapping and data rejected at the input boundary. The same inputs and labels were used before and after the correction. The runner records expected and observed fields per scenario, plus local elapsed time including process startup.

| Measure | Before | After |
| --- | ---: | ---: |
| Scenarios matching the frozen labels | 11 / 12 | 12 / 12 |
| Inapplicable guide in a scenario requiring abstention | 1 | 0 |
| Unsupported user impact claims | 0 | 0 |
| Cases with a closure action available | 0 | 0 |
| Known critical fixture missing from the review queue | 0 / 1 | 0 / 1 |
| Known critical fixture without an urgency marker | 1 / 1 | 1 / 1 |

In the failing case an access ticket and a processing-delay alert shared a case key. The initial replay cited the worker guide based on the newest event. The corrected replay keeps both observations, gives `MULTIPLE_REPORTED_SYMPTOMS` as the stop reason and withholds the symptom-specific guide. The plain normalized alert in the critical fixture reaches the review queue. The file schema provides no confirmed severity or urgency for that alert, so this probe does not validate real critical-incident detection.

The separate loopback browser check covered citation opening, scope filtering, missing coverage, the desk's simulated urgent warning, inbox and handoff. A foreign-origin request to advance the local simulation returned HTTP 403 and did not advance it. This checks the local API boundary. Connector permissions, timeouts and API rate limits need a source-specific test. The next evidence needed is a masked real export with independent labels from the incident manager. Keep the labeled export and pilot results outside Git.

## Jira read-only contract and grooming

The snapshot eval uses fixed Jira and monitoring fixtures. It checks source correlation, test and production isolation, an urgent hint without a confirmed classification, exclusions and routing gaps, grooming scores and abstention, and the Markdown output. The Java contract tests run the same search client over loopback HTTP. They exercise field selection, pagination, repeat delivery, changes across pages, limits, denied access, rate limiting, redirects, timeouts, response size and private configuration.

The Jira deployment, actual saved filter, hidden issues, private priority IDs and team story-point calibration still need a live shadow review. All scored examples use synthetic data.

## Sprint source verification

The sprint evaluation pins the Confluence section and version, joins only exact Jira keys from GitLab, and checks that CI and blocked-work signals remain distinct from portfolio priority and story points. Loopback HTTP tests cover Confluence credentials and page access, goal ambiguity and page version limits, GitLab token headers and pagination, and partial-source behavior.

## Shift workflow

Run `mvn -o test` for the local workflow checks. They cover conflicting signals, repeated reports, acknowledgement versus notice dismissal, a second urgent case, single ownership, separate recovery and handoff outcomes, recurrence, missing telemetry, scope isolation, stale decisions and external tasks. The simulation uses explicit case IDs and ordered observations. It does not measure real-world detection or notification delivery.

## Synthetic baseline

One deterministic scenario. At 10:00, 10:05 and 10:10 UTC the production consumer count changes from 3 to 0 to 0 and lag from 20 to 300 to 900. HTTP stays green. A delay report follows an earlier resolution. Its duplicate shares the same event ID. The parallel test environment stays healthy.

| Observation | Local replay |
| --- | --- |
| Input records | 21 including one duplicate |
| Production cards | 1 |
| Test cards | 0 |
| Cited observations | 11 |
| Final diagnoses or priorities assigned | 0 |
| Result | CHECK_NEEDED |

Reproduce with `./scripts/oncall demo -o` and `mvn -o test` after dependencies are cached. The tests include stale and missing data, corrected threads, unrelated services, delayed receipt and reordered duplicates. This single example cannot estimate accuracy. Exact matching misses unsynchronized samples. There is no live adapter or verified impact feed.

## Expand evaluation before and during the pilot

Add independently labeled masked scenarios before using live data. Freeze input, time, build and model settings per comparison. Run rules alone, Bootscope alone where applicable and the multi-source assistant. Publish failures and cases where a baseline is inapplicable. Measure relevant reports missed, false alarms per shift, detection delay, cross-environment merges, supported cause and citation precision, appropriate abstention, invented facts (target zero), tool calls, tokens, latency and cost per correct decision. Compare model tiers separately.

## Learning pilot

The learning suite checks that the synthetic walkthrough cannot count as human approval, urgent cases stay expanded, a contradictory green result retains the report, missing coverage stays distinct from healthy coverage, elapsed time stays distinct from work logs, and a blocker overrides the historical estimate. Java tests also exercise scope, abstention, leakage across cutoffs, feedback and invalidation. These checks only verify fixture behavior. Keep an independent holdout for each team trial. Count accepted matches separately from missing labels, changed revisions and disagreements. Urgency is an explicit input signal in this pilot.
