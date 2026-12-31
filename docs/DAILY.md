# Daily

Open `/daily` on the address of the IM desk, or click **Daily** there. The page reads
Jira when you open it. It uses rules only: no AI model, no cost.

## The meeting

1. **Sprint board.** By story, or by person. Each ticket shows its status, moves and
   comments since the last daily, and blockers. Work outside the active sprint is marked.
   Only main tickets are listed, with the number of sub-tasks in brackets. What happens in a
   sub-task is shown on its main ticket. The exception is "Test the solution", for testers.
2. **Questions.** At most one per main ticket, plus questions people asked in comments that
   were not answered. A story in work without a comment from its people since the last
   daily asks for one: done, next, needed. Written in Jira, it appears under the story in
   the channel message, so nobody has to say it in a meeting. Type the answer, then **Confirmed** or **Follow up**. Add your own
   questions at the end of the list. They return every day until confirmed.
3. **Create task** opens a form for a sub-task. Jira changes only after **Create in Jira**.
4. **Incident board.** New, changed and resolved since the last daily. A ticket in one of the
   `waitingStatuses` without news for `staleDays` working days asks what it waits for. The rest is folded.
5. **Release plan.** Choose the release owner and tick what goes out today. **Check** names
   linked tickets that are not ready. The page releases nothing.
6. **Notes.** Read them, then **Finish and save to Confluence**. There is one page per
   sprint and one section per day. Saving again replaces only that day.

"Since the last daily" starts when the last daily was finished. If nobody finished
one in the past week, it starts at the configured time of the previous working day.

## Teams channel

There are two messages. The **questions** go out before the daily: blockers, questions per
person, incidents and releases. People answer with a comment in the ticket; the tool does
not read Teams. The **answers** go out at the daily: what each person
still has to write in which ticket, and what was written. When nothing is open, the message says that no call is needed.

The page shows the next message and sends it after a click. With `teams.sendAt` and
`teams.replyAt`, for example `"09:00"` and `"09:30"`, the tool reads the board and posts by
itself on working days while it runs. Each message is sent once. A failed one is not
repeated, because it may have arrived. The answers are sent only after the questions.
Quotes are masked like analysis evidence, but everyone in the channel can read them.

Create a Workflows webhook for the channel in Teams, put its address in a private env file
(mode 600) and set `teams.envFile` and `teams.urlName`. The address is a secret: anyone who
has it can post. A webhook always starts a new post, so without more setup the answers are a
new post too.

A group chat works with the same kind of webhook but has no threads: leave `teams.replyUrlName`
out and both messages go to the chat.

In a channel, to put the answers in the thread of the questions, create a second workflow and set its
address as `teams.replyUrlName`. It has four steps:

1. Trigger **When a Teams webhook request is received**, for anyone.
2. **Get messages in a channel**, for the same team and channel.
3. **Filter array** on `value` of step 2, in advanced mode:
   `@contains(string(item()), triggerBody()?['attachments'][0]['content']['fallbackText'])`.
   The tool puts `Daily <date>` there, which is also in the title of the questions.
4. **Reply with an adaptive card in a channel**. Message ID: `first(body('Filter_array'))?['id']`.
   Card: `string(triggerBody()?['attachments'][0]['content'])`.

The tool sees only that the workflow accepted the message, not that the reply was posted.
Look at the run history of the workflow when an answer is missing.

A sub-task named "Test the solution" asks its tester: what is done, left and found, or, if
it is still to do while the story is in work, whether it should move.

`teams.mentions` tags the people under **Please answer in the ticket**, once each, with their questions below the name: `{"domain": "example.org"}`
makes `first.last@example.org` from the Jira name. `"only": ["Ada Lovelace"]` limits it to these
names. Addresses are sent to Teams only for the people who are tagged.

## What counts as a blocker

- A status listed in `blockedStatuses`. The reason is the latest comment that names an obstacle.
- The Jira flag, if `flagField` is set.
- An open ticket linked as "blocked by" or "depends on".
- A comment such as "blocked", "unable to test" or "waiting for", until the ticket moves again.
- An open ticket of another project that a recent comment refers to.

The rules read words, so they can miss a blocker or show one that is solved. The person confirms.

## Setup

Add `daily` to the private IM configuration, as in [the template](../config/im.example.json).
`boardId`, `project` and `time` describe the board and the meeting. `releaseSprint` is the
id of the sprint that holds release tickets. `closedIncidentsJql` finds closed incidents,
since the incident filter often lists only open ones. `notesParentId` is the Confluence
page above the notes; without it **Finish** saves only on this computer. `quietDays`
(default 3) is the number of working days without news before the page asks.

Decisions are stored in `im-daily.private.json` next to the IM state, for the last 60 dailies.
