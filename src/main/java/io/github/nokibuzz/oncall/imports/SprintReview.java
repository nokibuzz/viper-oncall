package io.github.nokibuzz.oncall.imports;

import io.github.nokibuzz.oncall.grooming.Grooming;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.*;
import java.util.regex.Pattern;

import static io.github.nokibuzz.oncall.imports.MaskedReplay.*;

public final class SprintReview {
    enum State { NOT_CONFIGURED, AVAILABLE, PARTIAL, UNAVAILABLE }
    record Source<T>(State state, String note, T data) {}
    record MergeEvidence(GitLabActivity.MergeRequest mergeRequest, List<String> matchingFields,
                         boolean referencesMultipleTickets) {}
    record Work(String ticket, String title, String jiraStatusCategory, Instant jiraUpdatedAt,
                String prioritySignal, boolean explicitlyMentionedInGoal,
                List<String> concerns, List<MergeEvidence> openMergeRequests, Grooming.Review grooming) {}
    record Report(JiraReview.Review jira, Source<ConfluenceGoal.Goal> confluence,
                  Source<Integer> gitlab, List<Work> work, boolean complete) {}

    private static final Pattern TICKET_KEY = Pattern.compile(
            "(?<![A-Z0-9_])[A-Z][A-Z0-9_]*-[0-9]+(?![A-Z0-9_])");
    private static final Set<String> REVIEW_MERGE_STATES = Set.of("conflict","ci_must_pass","discussions_not_resolved",
            "need_rebase","not_approved","jira_association_missing");
    private SprintReview() {}

    static Report combine(JiraConfig config, JiraSearch.Snapshot snapshot, Bundle telemetry, Instant observedAt,
                          String kind, Source<ConfluenceGoal.Goal> confluence,
                          Source<GitLabActivity.Snapshot> gitlab) throws IOException {
        var jira = JiraReview.evaluate(config,snapshot,telemetry,observedAt,kind);
        var grooming = new HashMap<String,Grooming.Review>();
        for (var item : jira.grooming()) grooming.put(item.key(),item);
        var goalKeys = confluence.data == null ? Set.<String>of() : keys(confluence.data.text());
        var linked = correlate(gitlab.data);
        var work = new ArrayList<Work>();
        for (var ticket : snapshot.tickets()) {
            if ("done".equals(ticket.statusCategory())) continue;
            var draft = grooming.get(ticket.key());
            var evidence = linked.getOrDefault(ticket.key(),List.of());
            var concerns = new ArrayList<String>();
            if (!Set.of("new","indeterminate").contains(ticket.statusCategory())) concerns.add("JIRA_STATUS_UNVERIFIED");
            if (!ticket.blockers().isEmpty()) concerns.add("JIRA_BLOCKER_REPORTED");
            if (draft != null && draft.decision() != Grooming.Decision.PROPOSE_ESTIMATE)
                concerns.add(draft.decision().name());
            if (evidence.stream().anyMatch(link -> REVIEW_MERGE_STATES.contains(link.mergeRequest.mergeStatus())))
                concerns.add("GITLAB_MERGE_CONDITION_REQUIRES_REVIEW");
            if (evidence.stream().anyMatch(MergeEvidence::referencesMultipleTickets)) concerns.add("MERGE_REQUEST_REFERENCES_MULTIPLE_TICKETS");
            if (gitlab.state == State.AVAILABLE && "indeterminate".equals(ticket.statusCategory()) && evidence.isEmpty())
                concerns.add("NO_LINKED_OPEN_MR_IN_CONFIGURED_PROJECTS");
            String priority = ticket.priorityId().isBlank() || config.criticalPriorityIds().isEmpty() ?
                    "PRIORITY_UNVERIFIED" : config.criticalPriorityIds().contains(ticket.priorityId()) ?
                    "CONFIGURED_CRITICAL_PRIORITY" : "NO_CRITICAL_PRIORITY_MATCH";
            work.add(new Work(ticket.key(),ticket.title(),ticket.statusCategory(),ticket.updatedAt(),priority,
                    goalKeys.contains(ticket.key()),List.copyOf(concerns),evidence,draft));
        }
        work.sort(Comparator.comparing((Work item) -> !"CONFIGURED_CRITICAL_PRIORITY".equals(item.prioritySignal))
                .thenComparing(item -> !"indeterminate".equals(item.jiraStatusCategory))
                .thenComparing(Work::ticket));
        boolean complete = snapshot.complete() && usable(confluence.state) && usable(gitlab.state);
        var gitlabStatus = new Source<>(gitlab.state,gitlab.note,
                gitlab.data == null ? null : gitlab.data.mergeRequests().size());
        return new Report(jira,confluence,gitlabStatus,List.copyOf(work),complete);
    }

    private static boolean usable(State state) { return state == State.AVAILABLE || state == State.NOT_CONFIGURED; }

    private static Map<String,List<MergeEvidence>> correlate(GitLabActivity.Snapshot data) {
        Map<String,List<MergeEvidence>> linked = new HashMap<>();
        if (data == null) return linked;
        for (var mr : data.mergeRequests()) {
            var title = keys(mr.title());
            var branch = keys(mr.sourceBranch());
            var references = new TreeSet<>(title);
            references.addAll(branch);
            for (String issue : references) {
                var fields = new ArrayList<String>();
                if (title.contains(issue)) fields.add("title");
                if (branch.contains(issue)) fields.add("source_branch");
                linked.computeIfAbsent(issue, ignored -> new ArrayList<>()).add(new MergeEvidence(
                        mr,List.copyOf(fields),references.size()>1));
            }
        }
        linked.replaceAll((key,values) -> List.copyOf(values));
        return linked;
    }

    private static Set<String> keys(String value) {
        var keys = new TreeSet<String>();
        var matcher = TICKET_KEY.matcher(value.toUpperCase(Locale.ROOT));
        while (matcher.find()) keys.add(matcher.group());
        return keys;
    }

    public static void main(String[] args) {
        try {
            boolean markdown = args.length == 2 && args[0].equals("--markdown");
            if (args.length != 1 && !markdown) {
                System.err.println("Usage: sprint-review [--markdown] <external-config.json | --example>");
                System.exit(2);
                return;
            }
            String input = args[markdown ? 1 : 0];
            Report report = input.equals("--example") ? example() : live(SprintConfig.read(Path.of(input)));
            System.out.println(markdown ? sprintMarkdown(report) : JSON.writerWithDefaultPrettyPrinter().writeValueAsString(report));
            if (!report.complete) System.exit(1);
        } catch (JiraSearch.Failure e) {
            System.err.println(e.getMessage());
            System.exit(2);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            System.err.println("Sprint review was interrupted.");
            System.exit(2);
        } catch (IOException | RuntimeException e) {
            System.err.println("Sprint review failed. Check the local configuration and credentials.");
            System.exit(2);
        }
    }

    private static Report live(SprintConfig config) throws IOException, InterruptedException {
        JiraConfig jira = JiraConfig.read(Path.of(config.jiraConfigFile()));
        Bundle telemetry = null;
        if (jira.alertsFile() != null) {
            try (var input = openExternal(jira.alertsFile())) { telemetry = read(input); }
        }
        Duration timeout = Duration.ofSeconds(10);
        String email = System.getenv("ONCALL_JIRA_EMAIL");
        String token = System.getenv("ONCALL_JIRA_API_TOKEN");
        var snapshot = new JiraSearch(JiraConfig.endpoint(jira.baseUrl()),email,token,timeout).fetch(jira);
        Instant observedAt = Instant.now();
        var http = new ReadHttp(timeout);
        var confluence = config.confluence();
        var gitlab = config.gitlab();
        Source<ConfluenceGoal.Goal> goal = new Source<>(State.NOT_CONFIGURED,null,null);
        Source<GitLabActivity.Snapshot> code = new Source<>(State.NOT_CONFIGURED,null,null);
        if (confluence != null) {
            String confluenceEmail = System.getenv().getOrDefault("ONCALL_CONFLUENCE_EMAIL",email);
            String confluenceToken = System.getenv("ONCALL_CONFLUENCE_API_TOKEN");
            if (confluenceToken == null && confluence.reuseJiraToken()) confluenceToken = token;
            goal = getGoal(confluence,confluence.endpoint(),http,confluenceEmail,confluenceToken);
        }
        if (gitlab != null) code = getActivity(gitlab,gitlab.root(),http,System.getenv("ONCALL_GITLAB_TOKEN"));
        return combine(jira,snapshot,telemetry,observedAt,"jira-cloud",goal,code);
    }

    static Source<ConfluenceGoal.Goal> getGoal(SprintConfig.Confluence config, java.net.URI endpoint, ReadHttp http,
                                                 String email, String token) throws InterruptedException {
        try {
            return new Source<>(State.AVAILABLE,null,ConfluenceGoal.fetch(config,endpoint,http,email,token));
        } catch (JiraSearch.Failure e) {
            return new Source<>(State.UNAVAILABLE,e.getMessage(),null);
        } catch (IOException | RuntimeException e) {
            return new Source<>(State.UNAVAILABLE,"Confirm Confluence read credentials and page access.",null);
        }
    }

    static Source<GitLabActivity.Snapshot> getActivity(SprintConfig.GitLab config, java.net.URI root, ReadHttp http,
                                                        String token) throws InterruptedException {
        try {
            var result = GitLabActivity.fetch(config,root,http,token);
            return new Source<>(result.complete() ? State.AVAILABLE : State.PARTIAL,
                    result.complete()?null:"GitLab search limit reached.",result);
        } catch (JiraSearch.Failure e) {
            return new Source<>(State.UNAVAILABLE,e.getMessage(),null);
        } catch (IOException | RuntimeException e) {
            return new Source<>(State.UNAVAILABLE,"Confirm GitLab read credentials and project access.",null);
        }
    }

    private static Report example() throws IOException {
        try (var configFile = SprintReview.class.getResourceAsStream("/jira-review/config.json");
             var issues = SprintReview.class.getResourceAsStream("/jira-review/search.json");
             var telemetry = SprintReview.class.getResourceAsStream("/jira-review/telemetry.json");
             var page = SprintReview.class.getResourceAsStream("/sprint-review/confluence.json");
             var mergeRequests = SprintReview.class.getResourceAsStream("/sprint-review/gitlab.json")) {
            var jira = read(configFile,JiraConfig.class);
            var tickets = new ArrayList<io.github.nokibuzz.oncall.grooming.Ticket>();
            for (var issue : JSON.readTree(issues).path("issues"))
                tickets.add(JiraSearch.ticket(issue,jira.blockingLinkNames(),jira.includeDescriptions()));
            var cfg = new SprintConfig.Confluence(java.net.URI.create("https://example.atlassian.net"),"70001","Sprint goal",1,false);
            var goal = ConfluenceGoal.extract(cfg,JSON.readTree(page));
            var work = GitLabActivity.parse(12,JSON.readTree(mergeRequests));
            return combine(jira,new JiraSearch.Snapshot(tickets,1,true),read(telemetry),
                    Instant.parse("2026-04-22T10:15:00Z"),"synthetic-jira",
                    new Source<>(State.AVAILABLE,null,goal),new Source<>(State.AVAILABLE,null,new GitLabActivity.Snapshot(work,true)));
        }
    }

    private static String sprintMarkdown(Report report) {
        var out = new StringBuilder("# Sprint review\n\n");
        markdownLine(out,"Confluence · " + report.confluence.state + (report.confluence.note==null ? "" : " · " + report.confluence.note));
        markdownLine(out,"GitLab · " + report.gitlab.state + (report.gitlab.note==null ? "" : " · " + report.gitlab.note));
        if (report.confluence.data != null) {
            var goal = report.confluence.data;
            out.append("\n## Sprint goal\n\n");
            markdownLine(out,goal.pageTitle()+" · page "+goal.pageId()+" · v"+goal.pageVersion()+" · "+goal.heading());
            for (String line : goal.text().lines().filter(line -> !line.isBlank()).toList()) markdownLine(out,line);
        }
        out.append("\n## Active Jira work and linked merge requests\n\n");
        for (var work : report.work) {
            out.append("### ").append(JiraMarkdown.plain(work.ticket+" · "+work.title)).append("\n\n");
            markdownLine(out,"Jira category · "+work.jiraStatusCategory+" · "+work.prioritySignal);
            if (work.explicitlyMentionedInGoal) markdownLine(out,"Ticket explicitly referenced in the goal.");
            for (String concern : work.concerns) markdownLine(out,concern);
            for (var link : work.openMergeRequests) {
                var mr = link.mergeRequest;
                markdownLine(out,"GitLab "+mr.projectId()+"!"+mr.iid()+" · "+mr.title()+
                        (Boolean.TRUE.equals(mr.draft())?" · draft":"")+" · "+mr.mergeStatus()+
                        " · matched "+String.join(" and ",link.matchingFields));
            }
            out.append('\n');
        }
        out.append(JiraMarkdown.render(report.jira).replaceFirst("^# ", "## "));
        return out.toString();
    }

    private static void markdownLine(StringBuilder out,String text) {
        out.append("- ").append(JiraMarkdown.plain(text)).append('\n');
    }
}
