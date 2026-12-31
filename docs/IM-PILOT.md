# Incident desk

## Start a local session

Run these commands from the checkout:

```sh
./scripts/im --demo
./scripts/im --live
```

Open the loopback address printed in the terminal. Demo chooses a free port and
uses only synthetic data. Live uses port 8742 by default. Keep the terminal
session running. Ctrl-C stops the scheduled checks and sound. On macOS, the
runner uses the system Ping sound while any update is unread. Click **Mark read**
on each unread update. **Check now** reruns the review. The evidence under
each update includes its source and timestamps. **Write notes** opens an English
template and saves a local draft. **Analyze** is described below. **Cost of checks** shows duration, attempted
source reads, model calls, tokens and cost. The scheduled checks use rules and
cost nothing. A model runs only when you click **Analyze** or **Stronger model**.

The [setup guide](SETUP.md) creates the private configuration and checks the connections.
Review the time zone, working hours, excluded statuses and critical priorities.
The first live run reviews open issues returned by the saved filter. It flags
unassigned issues, changed or critical open issues on a full run, and eligible
issues in the same status for over five 24-hour periods by default. Last
transition comes from Jira changelog, so a comment does not reset the clock.
If pagination or changelog coverage is partial, the UI shows that.

Updates and coverage are grouped by environment. The first configured group is
listed first, then Jira tickets, then the other groups. Each environment keeps
its own status and read position. A failed read shows a short reason such as
`timeout`, `HTTP 401` or `ENOTFOUND`. Every log update asks you to inform the
incident manager. Nothing is sent or changed automatically.

## Group, filter and clean up

**Same as** on a card names the other environments with the same problem. Click it to
join them into one card, and **Show separately** to split them. Analysis, fix, tickets
and status belong to the problem, so every one of its cards shows them and a step done
on one card counts for all. "Not reported now" means that the signal has stopped there.

**Next step** on a card names the one thing to do now. In the details, Cause, Change,
Code, Tests, and Tickets and branches have their own colors and fold separately.

Events that share a problem key appear as one item with a count. **Group by** switches between environment, component, or both. The environment buttons, component filter and **unread only** narrow the list. **Mark all read** marks the
cards shown under that heading. A ticket in one of `waitingStatuses`, a closed
ticket, or one missing from a complete filter result leaves the list and returns
when it needs work again. **Hide ticket** removes a ticket until its status changes
or until **Show again** under **Hidden by you**. It changes nothing in Jira.

## The eye and playbooks

The eye in the header and browser tab is open when something is unread and
closes when nothing is. It is red for something new and urgent in the first
configured environment group (production) or a new critical ticket, purple for
other production news and orange for news elsewhere. It is grey when a source,
or production, could not be read.

## Colors and notifications

Production and its sections are listed first, then tickets, then the other
groups. The color of a card says where it is and how urgent:

| | Urgent | Other |
| --- | --- | --- |
| Production | red | purple |
| Other environments | light orange | yellow |
| Tickets | red | blue |

A ticket is urgent when its priority is in `criticalPriorities`. Everything else
is urgent when clients are stopped, the log shows a shutdown, a panel counts at
least 50 errors in 24 hours and twice the usual day, or an alert fires. When an
alert or check has a severity, that decides instead: `critical`, `highest`,
`high`, `blocker`, `fatal` and P0 to P2 are urgent.

A new card pulses in its color until it is seen: opened, clicked, or the pointer
rests on it for a second. It stays unread, with the sound, until **Mark read**.
It pulses again when it becomes unread again.

**Notifications** lists everything unread, production first. **Show** opens the
problem in the list and clears filters that hide it. A problem that arrives while
the page is open also shows a message in the corner. For production it stays until
it is seen or closed, otherwise for 20 seconds. **Desktop notifications** is off
until you turn it on, and works only while the page is open. A browser can delay
it by about a minute when the page is in the background.

A `playbooks` entry in the private IM configuration names a Confluence child
page that explains how tickets from one reporter are solved:

```json
"playbooks": [{"reporter": "dependency-scanner", "title": "Dependency findings"}]
```

Its entries use the knowledge page format. **Analyze** passes them to the cheap
model for that reporter's tickets, and saves reviewed text back to that page.

## Environments

Groups are listed in priority order. The first one is production. Tickets follow
it, then the other groups.

```json
"environments": [{"name": "PROD", "members": ["prod.west", "prod.east"]},
  {"name": "NON-PROD", "members": ["test.west", "stage.west"]}]
```

**Ignore non-prod incidents** above the list hides every group except the first one for 30 minutes, 1 hour, 2 hours or until
midnight in `timeZone`. They make no sound and no notification, and the eye ignores them. Tickets stay. A line above the list
shows the end and the number of hidden problems, and **Show them again** ends it early. The checks go on, so what arrived in the
meantime appears as new afterwards.

## Grafana

The reader uses a Grafana MCP gateway that issues a bearer token for a user and
password. It lists alert rules, reads the ones that fire or fail, runs instant
Prometheus checks and reads the panel definitions of one dashboard.

- A firing rule is a card. Rules failing on one data source are one card.
- A check that returns series is a card.
- A log panel supplies its filter. The reader counts matches per environment and
  service for the last 24 hours and the seven days before, through the
  VictoriaLogs connection. No message is read. `"rule": "any"` reports every
  match. `"rise"` (default) reports at least 50 that are twice the usual day.

```json
"scanLogs": false,
"grafana": [{"name": "prod", "environment": "PROD", "url": "https://grafana-mcp.example.invalid",
  "webUrl": "https://grafana.example.invalid", "user": "reader",
  "envFile": "~/.config/oncall-copilot/secrets.env", "passwordName": "GRAFANA_PASS", "alertFolder": "team",
  "checks": [{"title": "Clients not running", "datasource": "uid", "expr": "up == 0"}],
  "dashboard": "dashboard-uid", "panels": [{"title": "Critical errors", "rule": "any"}, {"title": "Errors"}]}]
```

A log panel about Kafka Streams shutdowns can also name the metric that shows the
client states now. The query returns one row per service, environment and state:

```json
{"title": "Listener shutdown", "rule": "any", "clients": {"datasource": "uid", "running": "2", "stop": "text of a shutdown line",
  "component": "service", "environment": "environment",
  "expr": "count_values by (service, environment) (\"state\", kafka_stream_client_state)"}}
```

When every counted error ended in a shutdown (`stop`) and all clients run again, the
card is not listed. It is under **Hidden by you**. A stopped client or unknown
states keep it listed. A check can carry its own `"action"` text, such as a restart.

With all clients running a listed card offers **Recovered, not an incident**. It hides
the card for that environment on this computer until a new event is logged or a
client stops. With a stopped client, unknown states or states older than 20
minutes the action is refused. **Show again** under **Hidden by you** reverts it.

`"scanLogs": false` turns off the hourly Kafka log scan. Log lines are then read
only for **Analyze**. A read card becomes unread again when its count doubles or
its signal returns. A panel or gateway that cannot be read is listed under
**Sources** and hides nothing.

## Incident sections

**Needs a solution** has no confirmed entry and no proposal better than low
confidence. **Proposal to review** has a draft, a playbook or an analysis.
**Known fix** is confirmed in the knowledge base and stays folded. **Marked as
resolved** is the word of a person without proof, see below. The status of
a problem (new, I am on it, escalated, waiting) is set by the IM and kept only
on this computer. **Guide** in the header explains every action, the source it
uses and what it changes.

## Analysis and known problems

Analysis is off until the private IM configuration has an `analysis` object:

```json
"analysis": {
  "cheap": {"cli": "claude", "model": "haiku"},
  "standard": {"cli": "claude", "model": "sonnet", "effort": "medium"},
  "extreme": {"cli": "codex", "model": "<strong model>", "effort": "high"},
  "styleFile": "~/path/to/style.md"
}
```

All fields are optional. The first two show the defaults. `"ai": "cursor"` at the top of the configuration makes Cursor
the default for every model that is not named. `cli` is `claude`, `codex` or `cursor`, whose command (`cursor-agent` for
Cursor) must be signed in. Cursor runs in ask mode in an empty folder, with rules that refuse its tools. It reports no
cost, so the desk shows the cost as unknown.
**This sends log lines or ticket text to the model provider.** Pattern based
masking hides tokens, e-mail and IP addresses, long numbers and common personal
fields first. It cannot find every personal value in free text. Models run with
no tools and their output is a proposal for a person to review.

Cards with the same service and error names share one analysis. A confirmed
entry in the knowledge base is shown without any model call. Similar entries
start at the cheap level and a new problem starts at the standard level. A low
confidence answer from the cheap level is retried at the standard level. The
extreme level runs only through **Stronger model**.

With `confluence.parentId` set, **Save draft to Confluence** and **Confirm fix in
Confluence** (entries are short, in English, and list the similar events) write the reviewed text to one child page of that parent
(`confluence.knowledgeTitle` renames it). Full reviews read the page back, so
you can also edit it or change a status to `confirmed` in Confluence. A draft
never replaces a confirmed entry. The account needs permission to create and
edit pages there.

Every save shows a message and a line on the card with the time and a link to
the page. **Confirm fix in Confluence** needs two clicks, because it moves the
problem to **Known fix**. **Back to draft** undoes it.

**Mark as resolved** is for a problem that you believe is solved. It asks what solved it and saves the entry in Confluence with
the flag `resolved` and the time. The desk then watches the problem and returns it to **Proposal to review**, unread and with
the badge **RETURNED**, when one of these is true:

- the signal was gone and is reported again, or it appears on another environment
- a panel with the rule `any` has an error after that time
- a panel with the rule `rise` has at least 50 new errors, and at least twice a usual day
- it is still reported after 24 hours. The panels count one day, so before that the count can still hold old errors.

The card then shows the earlier solution, and **Analyze** is asked whether it was right. When you mark it again, the entry keeps
the earlier solution and the date of the return. **Not resolved** takes the flag back. Every desk that reads the same
Confluence page watches for itself. An older version of the desk shows such an entry as a draft.

## Propose fix

Cards from a log panel get **Propose fix** when their component has a Maven
repository under `repositories`:

```json
"fixes": {"repositories": "/absolute/projects", "folder": "/absolute/private/fixes",
  "productionBranch": "master", "model": {"cli": "claude", "model": "haiku"},
  "javaHome": "/absolute/jdk"}
```

1. It reads the log evidence and clones the code from the server into a new
   folder. Production fixes start from the production branch. For the other
   environments it looks up the deployed version, because any branch can run
   there. It stops when that version is not known. Your own clone is not used.
2. The model gets the classes named in the evidence, their tests and direct
   imports. It has no tools and returns text edits. **This sends source code to
   the model provider.**
3. The new test must fail without the fix and pass with it. Then all tests of
   the changed modules run. Results come from the test reports, because a build
   can succeed with failed tests. A rejected answer is retried twice.
   Notes on the card go to the model too and decide which problem it fixes.
4. The card shows the change, the tests, the commit and what is left to check.

Tests run offline in the macOS sandbox: no network, no access to private
configuration, and writes only to the new folder and the temporary folder. The
dependencies must already be in the local Maven repository. Nothing is committed
and the copy cannot push. A problem with a status stays listed after its signal
has gone.

## Snyk

Optional. Needs the `snyk` part of the configuration and your own `SNYK_TOKEN`. Without the token only this part is off.
The tool only reads: it changes nothing in Snyk, Jira or GitLab, and it asks Snyk only after a click.

**Report tickets.** A ticket from the account in `snyk.reporter` gets the button **Check in Snyk**. For each service it shows
whether the problems still exist, the library, the version that solves them, whether the fix goes through the shared parent
pom, and the linked work ticket. A project that Snyk no longer scans is shown as not known, not as solved. **Analyze** gets
this result as evidence, and reads it again when it is older than 15 minutes.

**Merge requests.** The desk follows the merge requests it created, and the open ones of the sub-tasks under the work ticket
of a report. A sub-task has the name of the service as its summary, and its key is in the name of the branch. The ticket stays
in the list while one of them is open. The state of the check comes from GitLab with the normal checks. A failed one makes the
card unread and shows **SNYK FAILED**, also when the Jenkins build is green.

**Show Snyk problems** explains the failure:

- Libraries: Maven resolves the pom files of the target branch and of the merge request in a temporary folder, and Snyk is
  asked about the versions that differ. The result is the new problems, the change that brought them, and a proposal.
- Code: the comments that Snyk wrote on the lines, the commit of each line, and whether the scanned branch already had the problem.

Limits: the API of Snyk does not return the content of a check, so the libraries are compared with what Snyk knows now. Without
Maven or without a `pom.xml` the origin stays unknown and the card links to Snyk.

| Value in `snyk` | Meaning |
| --- | --- |
| `url`, `org` | API address of your region and the id of the organization |
| `envFile`, `tokenName` | File and name of your token |
| `reporter` | Display name of the account that opens the report tickets |
| `project` | Jira project of the work tickets |
| `parent` | Optional: GitLab project and branch of the shared parent pom. Its release tags are `<name>-<version>` |

## Tickets, branches and the test

```json
"tickets": {"project": "DEMO", "sprintField": "customfield_1", "branchFrom": "master", "folder": "/absolute/private/work",
  "bug": {"type": "Bug", "sprint": 1, "impactField": "customfield_2", "impacts": ["Low", "High"], "fields": {}},
  "sub": {"type": "Sub-task"}, "release": {"type": "Task", "sprint": 2, "link": "Relates"}}
```

After a fix has passed its tests, `Create tickets and branches` opens a form. A
second click creates a bug, a sub-task named after the component, a release
ticket, and the branches `hotfix/<sub-task>` and `release/<release ticket>` from
the same commit. No model is used. Then one button appears after the other:

1. `Change on local branch` applies the change to the fix branch in your own
   folder. It stops when you have uncommitted changes there.
2. `Create MR` commits the listed files with your message, pushes the fix branch
   and opens the merge request to the release branch. Nothing is merged. Later
   changes on the fix branch: `Read my local changes`, then `Commit and update MR`.
3. `Publish on test env` appears after a successful Jenkins build. It changes the
   version file through a merge request that merges itself, then waits for the
   new pods. `"publish": ["test.west"]` in `tickets` lists the allowed
   environments. Members of the first environment group are always refused.

**Merge into develop and publish on test env** is for environments that normally run
`develop`. After a successful build of the fix it fetches the newest `develop`, merges the
fix branch in a temporary copy and pushes `develop`, without a merge request. It then waits
for the `develop` build that contains the merge and publishes it. Your own folder keeps its
branch and unsaved work. On a conflict nothing is pushed. It asks for a second click.

`Test on environment` first checks that the deployed code contains the commit. It
then reads the logs for up to 20 minutes while you send the test case. The tool
cannot send it. The cheap model gives the verdict, and the next one runs only when
the cheap one cannot decide. After `FIXED`, the text for Confluence is filled in.
A person still confirms it.

Known problems are stored as an overview page with one page per component.

## Who is working

Before every change in Jira, GitLab, Teams or Confluence the tool reserves one Confluence page. The bar at the top shows
who is making changes. Someone else gets `check with <name>` and nothing is created. [Details](SETUP.md#two-people-at-once).
A daily message is refused only when it was already sent.

## Deployed versions and Jenkins

```json
"deploy": {"url": "https://gitlab.example.invalid/", "envFile": "~/.config/oncall-copilot/secrets.env", "tokenName": "GITLAB_PAT",
  "repositories": "/absolute/projects", "services": "group/services",
  "projects": {"prod.west": "group/deploy/prod", "test.west": "group/deploy/test"}},
"jenkins": {"url": "https://jenkins.example.invalid/", "folder": "job/team", "envFile": "~/.config/oncall-copilot/secrets.env",
  "userName": "JENKINS_USERNAME", "tokenName": "JENKINS_API_TOKEN"}
```

`projects` maps an environment to the repository with `<service>/release-data.yaml`.
The version is matched to the release tag `<service>-<version>`, or to the Jenkins
build with that name, which gives the branch and commit. Both are only read.

## Schedule and sources

The start and full review use yesterday at 16:00 local time. Kafka checks use
the last successful read with ten minutes of overlap, bounded to seven days.
The scheduler coalesces missed checks and runs Monday–Friday within the configured
hours. A full review runs every two hours and includes both available sources,
with Jira checks every 30 minutes and Grafana or Kafka checks every 15 minutes. Live read receipts
and drafts persist in the private state file. Keep one live session per state file.

The live readers are Jira, Grafana and VictoriaLogs. To list published direct children
of a Confluence knowledge base on each full review, add
`"confluence": {"parentId": "<page ID>"}` to the private IM configuration.
It uses the same credentials as Jira. The links appear under the source row.
Set `pausedSources` to the names of sources you want to show as paused.
A private `knowledge` entry can
reference a reviewed runbook with `issue` or `scope` (service, environment,
diagnostic category), plus `title`, `url`, `version` and `check`.
A single exact match shows the confirmed reference. Incident analysis and
Confluence publication are separate from this local pilot.

## Evaluate

```sh
node src/test/eval/im.cjs
node --test src/test/js/*.test.cjs
./scripts/eval -o
```

The IM eval starts the demo runner and checks expected cards, usage, read receipt,
draft persistence and a repeated run. The JavaScript scenarios cover schedule
intervals, a DST cutoff, all stale exclusions, status age versus last update,
missing or partial sources, repeated notifications and the 10-second sound gate,
and exact runbook matching. Try the sound once in an audible terminal during the
manual probe. Before adding model routing, freeze and label known, novel and
contradictory cases. Before enabling shared knowledge reads or writes, evaluate
page permissions, freshness, revisions and conflicts.
