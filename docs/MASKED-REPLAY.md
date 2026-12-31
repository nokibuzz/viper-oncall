# Replay a masked export

Run the synthetic example first.

```sh
./scripts/oncall replay-file --example -o
```

For a local pilot, prepare a version 1 JSON bundle based on the [synthetic example](../src/main/resources/masked-replay-example.json). Save the bundle and any saved report outside the checkout. The importer reads normalized, masked records. Prepare them from a small ticket or alert export before running the command. Use stable aliases and source references. Leave names, URLs, ticket descriptions, log bodies and credentials out of the bundle.

```sh
./scripts/oncall replay-file ~/.config/oncall-copilot/pilot.masked.json -o \
  > ~/.config/oncall-copilot/pilot-report.masked.json
```

## Bundle fields

| Field | Meaning |
| --- | --- |
| `version` | Schema version, currently `1` |
| `asOf` | Replay cutoff as an ISO 8601 timestamp |
| `mappings[].from` | Exact source name and source scope |
| `mappings[].to` | Canonical scope for a watched service |
| `observations[].origin` | Source name and source scope as defined in a mapping |
| `observations[].id` | Stable event ID within that source |
| `observations[].reference` | Masked reference to the original record |
| `observations[].caseKey` | Explicit correlation key. Share it across sources only when observations belong to the same case. Use `null` for a health check. |
| `observations[].signal` | `TICKET`, `ALERT` or `GREEN_CHECK` |
| `observations[].symptom` | `DELAY`, `ACCESS`, `ERRORS` or `OTHER`. Use `null` for a health check. |
| `observations[].occurredAt`, `receivedAt` | ISO 8601 timestamps. Receipt must be at or after occurrence. |

A scope has `service`, `environment` and `region`. Identifiers accept 1–80 ASCII letters, digits, dots, underscores or hyphens. Match all three scope fields and the source exactly. The same case key in production and test yields separate cases. Identical deliveries retain the earliest receipt visible at the cutoff. Conflicting copies of the same source event ID are reported for review. The file is capped at 2 MB.

## Review the output

- `evidence` gives the accepted observations with source references and both timestamps. `deferred` counts observations received after the cutoff. Re-run with a later cutoff to include them.
- `issues` identifies unresolved rows by their 1-based position within `observations`. Verify missing and ambiguous mappings and conflicting event IDs against the masked export.
- `caseReviews` gives the latest evidence ID and records user impact as unverified. For access and processing delay it includes a paragraph from the corresponding training guide, with its source and revision. Other symptoms can have no reference. When multiple specific symptoms share a case key, the report retains their evidence, omits symptom-specific guidance and records `MULTIPLE_REPORTED_SYMPTOMS` in `stopReasons`. A training reference is a suggested check. Confirm the applicable team procedure with the reviewer.
- `board` gives the shift snapshot at the cutoff, including cases, coverage, in-app notice data and handoff. Alerts and tickets enter as observations requiring review. Healthy checks can coexist with open reports.

Compare the snapshot with the reviewer's expected cases, scope, impact evidence and relevant runbook sections. Start with a small set that includes a healthy service, a late report and an observation with missing coverage. The importer recomputes each snapshot from the file. It has no connector, history across runs or automatic matching of unrelated ticket and alert IDs. The interactive desk continues to use its training replay.

## Compare against expected results

Run the bundled pilot first. It evaluates three cutoffs using a single synthetic bundle.

```sh
./scripts/oncall pilot --example -o > target/pilot-report.json
```

For a masked sample, have the reviewer prepare a version 1 expectations file before seeing the replay output. Use the [example expectations](../src/main/resources/pilot-expectations-example.json) as a template. Both inputs and any saved report belong outside the checkout.

```sh
./scripts/oncall pilot ~/.config/oncall-copilot/pilot.masked.json \
  ~/.config/oncall-copilot/expected.masked.json -o \
  > ~/.config/oncall-copilot/pilot-comparison.masked.json
```

Each checkpoint has its own `asOf` in chronological order. The command compares accepted source event IDs, duplicate and deferred counts, row issues, case labels and coverage. Case labels use the canonical service, environment, region and explicit correlation key as `IMPORT:service:environment:region:caseKey`. Each label records the latest evidence ID, classification, whether the evidence conflicts, impact and the applicable training reference or `null`. Coverage labels include all mapped scopes.

The command writes each replay and its differences. Exit code 0 means every checkpoint matched, 1 means at least one difference, and 2 means the inputs could not be processed. Use the differences for review. A reviewer still checks the relevance of the guidance and whether the source evidence supports the expected user impact.
