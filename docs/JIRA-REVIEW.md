# Jira Cloud incident and grooming review

Run the local example from the project root.

```sh
./scripts/oncall jira-review --markdown --example -o
./scripts/oncall jira-review --example -o
```

The first command prints Markdown for a shift handoff or grooming review. The second prints JSON with source timestamps, review gaps, evidence IDs, case histories and structured proposals. Both use bundled Jira and monitoring fixtures. The browser desk has its own training replay.

## Prepare the read-only pilot

1. Copy the [example configuration](../config/jira.example.json) to a file outside this checkout with mode `600`. Select a small, approved Jira filter and a read-only identity with access to that filter. Keep the configuration, credentials and saved reports outside Git.
2. Set `baseUrl` to the Jira Cloud site root, or `https://api.atlassian.com/ex/jira/<cloudId>` for a scoped token. Provide `ONCALL_JIRA_EMAIL` and `ONCALL_JIRA_API_TOKEN` through the environment. Use an approved credential store. [Atlassian token endpoints and scopes](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account)
3. Fill `incidentTypeIds` with the team's Jira issue type IDs. Add exact scope labels to `routes` with a canonical service, environment, region and observed symptom. Set `criticalPriorityIds` only after verifying which priorities require an urgent human review. An empty list leaves that hint disabled.
4. For a cross-source comparison, use `alertsFile` to point to an external [masked bundle](MASKED-REPLAY.md) with matching scopes. A Jira label such as `corr-portal-login` shares the key `portal-login` with a monitoring observation. Without that explicit label the Jira ticket keeps its own case. Keep the `jira-` case-key prefix reserved for this fallback and the `jira` source namespace reserved for the connector.
5. Reduce `maxIssues` to the smallest useful sample. Set `includeDescriptions` to false if descriptions are outside the approved scope. Grooming then asks for the missing context. `blockingLinkNames` matches the exact Jira inward link names used by the project, such as `is blocked by`.

```sh
umask 077
./scripts/oncall jira-review --markdown ~/.config/oncall-copilot/jira.private.json -o \
  > ~/.config/oncall-copilot/jira-review.private.md
```

The adapter calls only the Jira Cloud enhanced search endpoint. The endpoint uses POST for the query body and requires permission to read the returned issues. Jira stores rich descriptions in Atlassian Document Format. The grooming parser extracts supported text and skips quoted blocks and code. [Jira Cloud search reference](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/) · [Atlassian Document Format](https://developer.atlassian.com/cloud/jira/platform/apis/document/structure/)

The connector uses bounded queries and request timeouts. A capped search produces a visible partial report and exits with status 1. Access denial, HTTP errors, rate limits, malformed responses and invalid pagination exit with status 2 and produce no report. Query scope and response visibility follow Jira permissions and the chosen filter. A completed query can still be an incomplete view of the incident population.

## Read the incident results

- A mapped, active Jira incident becomes an observation in the existing case flow. A configured critical priority requests urgent human review and leaves classification and impact unverified.
- Matching correlation keys merge across sources within the exact canonical service, environment and region. Missing or ambiguous mappings are listed for review. If the configured Jira priority calls for urgency, the unresolved item retains that hint in the review queue. Green telemetry stays visible next to the report. A closed Jira ticket is excluded from the active queue. Closure and recovery require independent evidence.
- The Jira observation time is the snapshot time. The original Jira creation and update times appear separately in JSON. This is a point-in-time query. Treat the monitoring file as a separate source and check its freshness before drawing conclusions.
- Compare the first real snapshot with the saved filter and a small set of reviewed examples. Check unmapped tickets, green telemetry next to user reports and the interpretation of critical priorities.

## Read the grooming proposals

Grooming reviews non-incident tickets in active Jira status categories. It drafts an objective from the ticket, suggests work and verification steps, and carries over acceptance criteria from labeled sections. Start with the included rubric. The score uses work type, components, subtasks and testable criteria. Current suggestions are 2, 3, 5 or 8 relative story points. The team should calibrate the scale against its own tickets.

Missing scope, missing acceptance criteria and unresolved inbound dependencies trigger questions. Broad work with at least four components or five subtasks goes to a split-first review. Points remain a team decision. Jira fields, status, comments and assignments stay in the source system. The CLI reads them only as needed for this workflow, with comment and assignee fields outside its field list.

The first pilot uses one manually initiated read-only search. Continuous collection, remote monitoring adapters and delivery of notifications are later phases.
