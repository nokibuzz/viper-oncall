# Planning

Open `/planning` on the address of the IM desk. Rules only: no AI model, no cost.
In the first two days of a sprint the page shows that sprint, later the next one.
The list at the top switches between sprints.

1. **To clear up** lists what the team has to decide: too much work, tickets without points
   or acceptance criteria, dependencies, unfinished work that was left out, a missing goal.
2. **Capacity** is `((days - holidays) x developers - leave days) x focus factor`. Leave and
   team members come from the planning page of the sprint. Every number can be changed.
   Clear a field to return to the calculated value.
3. **From the previous sprint.** The points left come from a comment such as
   `Carry over → 2`, written within five days of the sprint start. Otherwise all points count.
4. **Ready for work.** Tick tickets to see whether they fit. The tool moves nothing in Jira.
   **Open chosen in Jira** lists them there for a bulk change.
5. **Save to Confluence** writes the notes, one page per sprint.

Room for new work is capacity minus the points left. Committed is all points in the sprint.

## Setup

Add `planning` to the private IM configuration next to `daily`, whose board it uses.
`readySprint` is the id of the section with ready tickets and `sprintField` the Jira sprint
field. `pagesParentId` is the Confluence page above the planning pages; a page belongs to a
sprint when its title ends with "Sprint" and the number. `notesParentId` is where notes are saved.
`scale` lists the allowed story points (default 1, 2, 3, 5, 8, 13).
