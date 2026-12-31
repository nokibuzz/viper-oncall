# Setup

The desk runs on your computer and reads the systems you connect. Start with Jira and Confluence and add the rest later.
Works on macOS and Linux with Node 22.15 or newer. **Propose fix** runs its tests in the macOS sandbox, so it needs macOS.

## Let an AI assistant do it

Open this folder in Claude Code or Cursor and send:

> Read docs/SETUP.md and set the tool up with me, step by step. Ask me for the addresses and ids of my company.
> Never ask for a token, and never read or print secrets.env. I write my tokens into that file myself.

ViperOnCall uses the original configuration directory and Confluence page titles so existing teams share the same lock and knowledge base.

## By hand

```sh
npm ci
scripts/im --demo                 # synthetic data, no access needed
scripts/im --init --ai claude     # or: --ai cursor
```

`--init` creates three private files in `~/.config/oncall-copilot` and never overwrites them:

| File | What you write there | Template |
| --- | --- | --- |
| `secrets.env` | Your own tokens | [secrets.example.env](../config/secrets.example.env) |
| `sources.private.json` | Jira site and filter, VictoriaLogs gateway and team | [sources.example.json](../config/sources.example.json) |
| `im.private.json` | Everything else: environments, Grafana, GitLab, Jenkins, ticket fields | [im.example.json](../config/im.example.json) |

Then check every connection. The check only reads and never prints a token:

```sh
scripts/im --check --ai-call
scripts/im --live
```

`--ai-call` sends one short synthetic question to the AI client, to test its sign-in.

## What to fill in

`~/` at the start of a value means your home folder. Delete a part you do not use.

| Part | Needed for | Values |
| --- | --- | --- |
| `sources.jira` | Everything | `origin`, and `filterId` of a saved filter with open incidents |
| `environments` | Colors and order | Groups in priority order. The first one is production |
| `confluence.parentId` | Known problems, protection against double changes | Id of the page above the pages of the tool |
| `grafana` | Alerts and error counts | MCP gateway, dashboard and panels |
| `sources.victoria` | Log lines for **Analyze** | MCP gateway and team label |
| `deploy`, `jenkins` | Deployed versions and builds | GitLab projects per environment, Jenkins folder |
| `fixes` | **Propose fix** | Folder with your cloned Maven repositories |
| `tickets` | Tickets, branches and merge requests | Jira project, field ids, and the environments that may be published to |
| `snyk` | Snyk reports and failed checks | API address, organization id, reporter, shared parent |
| `daily`, `planning`, `grooming` | The ceremony pages | Board, sprint and field ids |

The [guide](IM-PILOT.md) explains each value.

## AI client

`"ai": "claude"` or `"ai": "cursor"` in `im.private.json` chooses the client for all models. Single models can be named
in `analysis`, `grooming` and `fixes`, for example `{"cli": "cursor", "model": "auto"}`.

- **Claude**: the `claude` command, signed in.
- **Cursor**: the `cursor-agent` command, signed in with `cursor-agent login`. The Cursor application alone is not enough.
  `cursor-agent --list-models` shows the model names of your account.

No API key is stored by this tool. The client uses your own account.

## Two people at once

With `confluence.parentId` set, every change goes through the page **On-call Copilot – who is working**. While one person
makes changes, everyone else gets that person's name instead of a second ticket. The page is free again after
**I am done**, when the tool is closed, or 60 minutes after the last change (`coordination.minutes`). It also remembers
for 14 days which tickets were created for which problem. If the page cannot be written, nothing is changed.
Everyone has to use a version with this protection, with the same parent page.

## Give it to colleagues

`scripts/package --config <private folder> --guide <private guide.md>` builds a ZIP with an installer. The folder holds the
three templates with the addresses of your company. Keep it outside this repository. The build stops if the
token template has values. `--shared NAME,NAME` allows those of a shared team account; such a ZIP is a secret.
