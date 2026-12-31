package io.github.nokibuzz.oncall.imports;

import io.github.nokibuzz.oncall.grooming.Grooming;
import io.github.nokibuzz.oncall.grooming.Ticket;

import java.io.IOException;
import java.nio.file.Path;
import java.time.Instant;
import java.util.*;

import static io.github.nokibuzz.oncall.imports.MaskedReplay.*;

public final class JiraReview {
    record Gap(String key, String reason, boolean urgentReview) {}
    record IncidentSource(String ticket, String eventId, Instant jiraCreatedAt, Instant jiraUpdatedAt,
                          Instant observedAt, boolean urgencyHint) {}
    record Source(String kind, boolean complete, int pages, int issuesRead, Instant observedAt) {}
    record Review(Source source, List<Gap> reviewQueue, List<IncidentSource> incidentSources,
                  Report incidents, List<Grooming.Review> grooming) {}

    private JiraReview() {}

    static Review evaluate(JiraConfig config, JiraSearch.Snapshot snapshot, Bundle telemetry,
                           Instant observedAt, String sourceKind) throws IOException {
        List<Mapping> mappings = new ArrayList<>();
        List<Observation> observations = new ArrayList<>();
        if (telemetry != null) {
            if (telemetry.mappings().stream().anyMatch(mapping -> mapping.from().source().equals("jira"))
                    || telemetry.observations().stream().anyMatch(event -> event.origin().source().equals("jira")))
                throw new IllegalArgumentException("The Jira observation namespace is reserved");
            mappings.addAll(telemetry.mappings());
            observations.addAll(telemetry.observations());
        }
        for (var route : config.routes()) mappings.add(new Mapping(new Origin("jira", route.scope()), route.scope()));

        List<Gap> gaps = new ArrayList<>();
        if (!snapshot.complete()) gaps.add(new Gap(null, "JIRA_SEARCH_LIMIT_REACHED",false));
        List<IncidentSource> incidentSources = new ArrayList<>();
        List<Grooming.Review> grooming = new ArrayList<>();
        for (Ticket ticket : snapshot.tickets()) {
            if ("done".equals(ticket.statusCategory())) continue;
            boolean incidentType = config.incidentTypeIds().contains(ticket.typeId());
            boolean urgent = incidentType && config.criticalPriorityIds().contains(ticket.priorityId());
            if (!Set.of("new","indeterminate").contains(ticket.statusCategory()) || ticket.typeId().isBlank()) {
                gaps.add(new Gap(ticket.key(), "MISSING_OR_UNKNOWN_STATUS_OR_TYPE",urgent));
                continue;
            }
            if (!incidentType) {
                grooming.add(Grooming.review(ticket));
                continue;
            }

            var candidates = config.routes().stream().filter(route -> ticket.labels().contains(route.label())).toList();
            if (candidates.size() != 1) {
                gaps.add(new Gap(ticket.key(), candidates.isEmpty() ? "MISSING_INCIDENT_ROUTE" : "AMBIGUOUS_INCIDENT_ROUTE",urgent));
                continue;
            }
            String prefix = config.correlationLabelPrefix();
            var correlation = ticket.labels().stream().filter(label -> label.startsWith(prefix))
                    .map(label -> label.substring(prefix.length())).toList();
            if (correlation.size() > 1 || correlation.stream().anyMatch(label -> (!label.matches("[A-Za-z0-9_.-]{1,80}") || label.startsWith("jira-")))) {
                gaps.add(new Gap(ticket.key(), "INVALID_OR_AMBIGUOUS_CORRELATION",urgent));
                continue;
            }
            var route = candidates.getFirst();
            String caseKey = correlation.isEmpty() ? "jira-" + ticket.id() : correlation.getFirst();
            var event = new Observation(ticket.id(), new Origin("jira",route.scope()),ticket.key(),caseKey,
                    urgent ? Signal.CRITICAL_TICKET : Signal.TICKET,route.symptom(),observedAt,observedAt);
            observations.add(event);
            incidentSources.add(new IncidentSource(ticket.key(),event.eventKey(),ticket.createdAt(),ticket.updatedAt(),observedAt,urgent));
        }
        Source source = new Source(sourceKind,snapshot.complete(),snapshot.pages(),snapshot.tickets().size(),observedAt);
        return new Review(source,List.copyOf(gaps),List.copyOf(incidentSources),
                replay(new Bundle(1,observedAt,mappings,observations)),List.copyOf(grooming));
    }

    public static void main(String[] args) {
        try {
            boolean markdown = args.length == 2 && args[0].equals("--markdown");
            if (args.length != 1 && !markdown) {
                System.err.println("Usage: scripts/oncall jira-review [--markdown] <external-config.json | --example> [-o]");
                System.exit(2);
                return;
            }
            String input = args[markdown ? 1 : 0];
            Review review = input.equals("--example") ? example() : live(Path.of(input));
            System.out.println(markdown ? JiraMarkdown.render(review) :
                    JSON.writerWithDefaultPrettyPrinter().writeValueAsString(review));
            if (!review.source.complete) System.exit(1);
        } catch (JiraSearch.Failure e) {
            System.err.println(e.getMessage());
            System.exit(2);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            System.err.println("Jira review was interrupted.");
            System.exit(2);
        } catch (IOException | RuntimeException e) {
            System.err.println("Review failed. Check the private configuration, inputs and Jira credentials.");
            System.exit(2);
        }
    }

    private static Review live(Path path) throws IOException, InterruptedException {
        JiraConfig config = JiraConfig.read(path);
        Bundle telemetry = null;
        if (config.alertsFile() != null) {
            try (var input = openExternal(config.alertsFile())) { telemetry = read(input); }
        }
        var client = new JiraSearch(JiraConfig.endpoint(config.baseUrl()),System.getenv("ONCALL_JIRA_EMAIL"),
                System.getenv("ONCALL_JIRA_API_TOKEN"),java.time.Duration.ofSeconds(10));
        var snapshot = client.fetch(config);
        return evaluate(config,snapshot,telemetry,Instant.now(),"jira-cloud");
    }

    private static Review example() throws IOException {
        try (var configFile = JiraReview.class.getResourceAsStream("/jira-review/config.json");
             var responseFile = JiraReview.class.getResourceAsStream("/jira-review/search.json");
             var telemetryFile = JiraReview.class.getResourceAsStream("/jira-review/telemetry.json")) {
            var config = read(configFile,JiraConfig.class);
            var response = JSON.readTree(responseFile);
            var tickets = new ArrayList<Ticket>();
            for (var issue : response.path("issues"))
                tickets.add(JiraSearch.ticket(issue,config.blockingLinkNames(),config.includeDescriptions()));
            return evaluate(config,new JiraSearch.Snapshot(tickets,1,true),read(telemetryFile),
                    Instant.parse("2026-04-22T10:15:00Z"),"synthetic-jira");
        }
    }
}
