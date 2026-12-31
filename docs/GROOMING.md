# Grooming

Open `/grooming` and paste a Jira link: a board, filter, search, epic or ticket. For a board
the tool reads the section with "grooming" in its name.

1. **Analyse** asks a model about each ticket: what is known, what must be cleared up and by whom,
   missing acceptance criteria, dependencies, an estimate and a possible split.
2. The tickets are also compared once, with the stronger model: contradictions, possible merges and what
   comes first. It also names tickets that are **not ready to estimate**, because their size depends on a
   choice that nobody made. Leave those out of the meeting until the choice is made. Tickets of the same
   epic are shown to the model by title.
3. **Find out before the grooming** collects the most important question per ticket that a meeting cannot settle, by role. Copy them
   and send them before the meeting.
4. The estimate is compared with similar finished tickets and the points the team gave them, so it
   follows the team. The model does not see the current points of the ticket.
5. **Second opinion** asks the stronger model for one ticket.
6. **Add to Jira** writes the proposal as a comment and adds the label `AI-groomed`. The
   description and the story points are never changed. People validate the proposal in Jira.
   Writing again replaces the same comment.

Each ticket also shows, before the meeting:

- **Missing from the story template**: sections that are absent or empty. No model is used.
- **Maybe already done**: a ticket finished in the last 60 days with the same change, found by its title.
  Sub-tasks and tickets without points count too. Check it before you close anything.

The comparison sees only the tickets behind the link. If related tickets are not in the epic yet, paste
their keys, separated by commas.

An analysis is kept until the title, description or comments of the ticket change.

## Setup

Add `grooming` to the private IM configuration next to `daily`, whose board and points field it uses.
Ticket text is redacted by pattern and then sent to the model provider, so this is opt-in.
All values are optional: `label`, `scale` (allowed story points), `splitFrom` (from this size a split is
proposed, default 5), `model`, `stronger`, `exampleDays` (age of finished tickets to learn from, default 180)
`template` (headings that every ticket needs, such as `Acceptance Criteria`; default none)
and `skillFiles`, Markdown guides for how to ask and write.
