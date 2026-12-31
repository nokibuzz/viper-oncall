# ViperOnCall

A local desk for the person on call. It collects incidents, alerts, logs and deployments in one list, shows what is new
and urgent, and helps to get from a signal to a tested fix. People make every decision.

![Incident desk with synthetic data](docs/images/incidents.png)

## Try it

Needs Node 22.15 or newer. The demo uses synthetic data, no accounts and no AI model.

```sh
npm ci
scripts/im --demo
```

Then connect your own systems with the [setup guide](docs/SETUP.md). An AI assistant can do most of it for you.

## What it does

- **One list of problems.** Jira incidents, Grafana alerts and rising error counts, grouped by environment. The same
  problem on several environments is one item. Rules find it, so the scheduled checks cost nothing.
- **Analysis on request.** Sends masked evidence to a cheap model first and to a stronger one only when needed. Works with
  Claude Code, Cursor and Codex.
- **A memory.** Confirmed solutions live in Confluence. A known problem is answered from there without a model.
- **Solved, until it returns.** **Mark as resolved** saves what solved a problem. If the problem comes back, the card returns
  for review with the earlier solution.
- **Quiet when needed.** Problems outside production can be hidden for 30 minutes, 1 hour, 2 hours or the whole day.
- **Fix proposals with proof.** A new test must fail without the change and pass with it, then all tests of the module run.
- **From fix to test environment.** Creates tickets, branches and merge requests, and publishes a build. Every step is
  one click of a person. Production is refused.
- **Snyk on request.** Shows whether a reported problem still exists and what solves it, and explains a failed check on a
  merge request. Read-only.
- **Protection against double work.** While one person makes changes, others are told whom to ask.
- **Team ceremonies.** Pages for the daily, sprint planning and grooming.

## How it works

```mermaid
flowchart LR
  J[Jira] & G[Grafana] & V[VictoriaLogs] & D[GitLab and Jenkins] --> R[Rules]
  C[(Confluence)] --> R
  R --> L[Local desk]
  L -->|a person clicks Analyze| M[Masking] --> A[AI client]
  A --> L
  L -->|a person clicks| X[Shared lock] --> W[Tickets, merge requests, Confluence]
```

- The server listens on the loopback address only and refuses requests from other origins.
- Models get no tools. Logs and tickets are treated as untrusted text.
- Code written by a model is tested in a sandbox without network and without access to private settings.
- Two simultaneous changes are decided by the page version in Confluence, so only one can win.
- Addresses, names and tokens are outside the repository. See the [decision on private configuration](docs/adr/002-privacy.md).

Masking works by patterns and cannot find every personal value in free text. Check what your company allows before you
turn on analysis.

## Documentation

[Setup](docs/SETUP.md) · [Incident desk](docs/IM-PILOT.md) · [Daily](docs/DAILY.md) · [Planning](docs/PLANNING.md) ·
[Grooming](docs/GROOMING.md) · [Read-only sources](docs/VICTORIALOGS.md) · [Evaluation](EVAL.md)

## Training simulation

The repository also has a Java simulation of a shift, for practice without real systems. It needs JDK 21 and Maven 3.9.

```sh
./scripts/oncall board
```

Open http://127.0.0.1:8741. See [masked replays](docs/MASKED-REPLAY.md) and the [Jira review](docs/JIRA-REVIEW.md) for
the other commands. Some output of the learning command is in Serbian.

## Development

```sh
npm test
mvn test
./scripts/eval
./scripts/check-public
```

`check-public` looks for tokens, home folders and your own list of private words in the files, the history and the Git
author. Run it before every push. `scripts/package` builds an installable ZIP.

## License

[MIT](LICENSE)
