# Read-only connections for VictoriaLogs and Jira

## Run a snapshot

Run `npm ci` first. `sdkRoot` is optional and points to another Node project with the official MCP SDK 1.x.
Keep this JSON in an external owner-only file (mode 600). Replace the synthetic
values with the approved team, HTTPS endpoints, dashboard ID and absolute paths.

```json
{
  "victoria": {
    "endpoint": "https://logs.example.com/mcp",
    "envFile": "/absolute/private/logs.env",
    "team": "demo"
  },
  "jira": {
    "origin": "https://demo.atlassian.net",
    "dashboard": "123",
    "envFile": "/absolute/private/jira.env"
  }
}
```

The VictoriaLogs file supplies `ONCALL_VICTORIALOGS_TOKEN` for the Bearer header. Without it no header is sent.
The Jira Cloud file supplies `ATLASSIAN_EMAIL` or `JIRA_EMAIL` and `JIRA_PAT`.
These are the names used by this adapter. Keep credential files private.
The adapter reads the selected file on each request. It never executes shell code.

```sh
sources_file="$HOME/.config/oncall-copilot/sources.private.json"
node --use-system-ca scripts/sources.cjs "$sources_file" victoria
node --use-system-ca scripts/sources.cjs "$sources_file" jira
```

The commands print private JSON to stdout. Exit 2 indicates a failed read.
Keep any saved results outside Git. A successful tool listing alone does not
establish access to log data. Validate the returned scope and time range.

The same commands with `--stdio` start local MCP servers. Use absolute paths to
Node, the script and the settings file when registering them. Restart the MCP
client after registration. Update these paths if you move the checkout.

- `log_counts_24h` calls the hosted `query` tool. It fixes the team, accepts
  optional exact `environment` and `service` filters, and returns event counts
  grouped by environment and service. It reports at most 200 groups and sets
  `truncated` if another group exists. Logs can arrive late. Missing groups
  cannot establish a healthy service or a stopped consumer.
- `read_dashboard` checks the configured Jira Cloud dashboard ID and reads
  gadget metadata. It does not retrieve the results of the embedded searches.

Both tools run on demand. They do not monitor continuously or send notifications.
The Java simulation runs separately.

Use the approved hosted MCP endpoint from an external client configuration.
The VMUI browser URL is not the MCP endpoint. Confirm VPN/DNS access first.
Do not assume that a personal token for another product authenticates this server.
Use the server owner's documented authentication; an unauthenticated published
MCP may still be protected by the company network.

## Kafka listener review

Set `kafkaEnvironments` inside the private `victoria` object to one to sixteen
distinct exact names, in priority order with production first, for example
`["prod.west", "prod.east", "test.west", "test.east"]`. The text before the
first dot is the environment group. Each name is queried on its own. A failed
read marks that name and keeps the other results. Reload the
local MCP client to discover `kafka_listener_errors_7d`, or run
`node --use-system-ca scripts/sources.cjs "$sources_file" victoria --kafka`.

The tool reads seven days of processing exceptions and shutdown signals.
It examines up to 50 matching records per environment, marking longer
results as truncated. The adapter inspects messages in memory and returns
timestamps, thread names, scope and diagnostic categories. Treat the output
as private. A processing exception and a shutdown within one second on the
same thread, service and environment with the same recognized category are
paired as a candidate event. Both timestamps remain visible. A pair does
not establish message identity or user impact.

Check broker metadata for retry failures, dependency availability for
connection errors, and the producer contract for null mapping errors.
Compare committed offsets across two observations. Confirm the outcome
of individual failed messages separately. These checks do not assign
priority or accept a team lesson.

## Discover the actual tools

The helper reuses an installed official MCP SDK from an external Node project.
It initializes the connection and lists tool schemas only. It never calls a tool.
Set these variables to approved local paths and the server name in the config:

```sh
export MCP_CONFIG=/absolute/path/to/external/mcp.json
export MCP_SDK_PROJECT=/absolute/path/to/existing/node-project
export MCP_SERVER=approved-server-name
umask 077
node scripts/mcp-discover.cjs --config "$MCP_CONFIG" \
  --server "$MCP_SERVER" --sdk-root "$MCP_SDK_PROJECT" \
  > /absolute/private/directory/tools.private.json
```

This is a metadata connection check. It does not retrieve the 24-hour log window.

The external config uses `{"mcpServers":{"approved-server-name":{"type":"http","url":"https://logs-mcp.example.com/mcp"}}}`.
Inline credential headers are rejected. Only if the server owner confirms Bearer
authentication, provide the token through an approved secret manager/environment
and append `--bearer-token-env ONCALL_VICTORIALOGS_TOKEN`. Never paste a token into
the command, config, repository or conversation. Discovery refuses redirects and
cross-origin requests, bounds pagination and applies request/overall timeouts.
On failure the exit code is 2 and stdout contains no success catalog; remove any
empty redirected output. Remote descriptions and schemas are untrusted data.

If the user explicitly chooses a local ignored `.env`, Node 24 can load it with
`node --env-file=.env scripts/mcp-discover.cjs ...`. Keep its permissions at 600
and verify it is ignored before staging any source. The helper does not load it
implicitly. A token variable by itself does not establish server compatibility.

To register an HTTP server with Codex in a writable, approved terminal:

```sh
codex mcp add "$MCP_SERVER" --url "$APPROVED_MCP_URL"
```

The URL must come from the approved configuration. Add the token environment
option only if required. Reload the client to make the new tools available.
Registration does not connect this server to the Java application automatically.

## Freeze the first investigation

Before retrieving logs, inspect the discovered tool schemas and select only
documented read/query tools. Record the UTC end time and start = end minus 24 h.
Apply the exact approved team stream filter to every query. A team filter alone
does not identify a service, environment or region; retain those separately.
First discover field names and obtain bounded counts/time buckets; choose the
service, environment and interval before requesting a small log sample.

For a direct VictoriaLogs API integration, the documented query endpoint is
`/select/logsql/query`. Its `start` and `end` arguments bound time; the global
`extra_stream_filters` argument restricts streams. VMUI hash parameters are UI
state, not HTTP API request parameters. See the [official querying reference](https://docs.victoriametrics.com/victorialogs/querying/).
The hosted MCP tool arguments must be verified independently from its schema.

Report expected behavior, actual observations, timestamped evidence, missing
coverage and the next check. Counts, missing logs and deployment proximity do
not establish impact, cause, severity or recovery. Keep logs and investigation
results outside the checkout. Team rules require explicit human confirmation.

## Checks

```sh
node --test src/test/js/*.test.cjs
```

The helper tests cover pagination, failed connections and discovery without tool
execution. They do not establish live VPN, authentication or query compatibility.
