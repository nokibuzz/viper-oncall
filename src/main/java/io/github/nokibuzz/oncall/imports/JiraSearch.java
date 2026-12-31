package io.github.nokibuzz.oncall.imports;

import io.github.nokibuzz.oncall.grooming.Ticket;
import tools.jackson.databind.JsonNode;

import java.io.IOException;
import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.*;

final class JiraSearch {
    record Snapshot(List<Ticket> tickets, int pages, boolean complete) {}
    static final class Failure extends IOException {
        Failure(String message) { super(message); }
    }

    private static final int MAX_PAGES = 20;
    private static final List<String> STANDARD_FIELDS = List.of("summary", "issuetype", "status", "priority",
            "components", "labels", "issuelinks", "subtasks", "created", "updated");
    private final URI endpoint;
    private final ReadHttp http;
    private final String authorization;

    JiraSearch(URI endpoint, String email, String token, Duration timeout) {
        this.endpoint = endpoint;
        this.authorization = ReadHttp.basic(email, token);
        this.http = new ReadHttp(timeout);
    }

    Snapshot fetch(JiraConfig config) throws IOException, InterruptedException {
        var tickets = new LinkedHashMap<String, Ticket>();
        var tokens = new HashSet<String>();
        String next = null;
        for (int page = 1; page <= MAX_PAGES; page++) {
            JsonNode response = page(config, next, config.maxIssues() - tickets.size());
            if (response == null || !response.isObject()) throw new Failure("Invalid Jira search result.");
            JsonNode issues = response.path("issues");
            if (!issues.isArray()) throw new Failure("Jira response is missing the issues list.");
            boolean trimmed = false;
            for (JsonNode issue : issues) {
                Ticket ticket = ticket(issue, config.blockingLinkNames(), config.includeDescriptions());
                Ticket prior = tickets.get(ticket.id());
                if (prior != null && !prior.equals(ticket))
                    throw new Failure("A Jira issue changed between pages. Retry the snapshot.");
                if (prior == null && tickets.size() == config.maxIssues()) trimmed = true;
                else tickets.putIfAbsent(ticket.id(), ticket);
            }
            JsonNode isLast = response.path("isLast");
            JsonNode token = response.path("nextPageToken");
            if ((!isLast.isMissingNode() && !isLast.isBoolean()) ||
                    (!token.isMissingNode() && !token.isNull() && !token.isTextual()))
                throw new Failure("Invalid Jira pagination metadata.");
            next = token.isTextual() ? token.stringValue() : null;
            if (next != null && (next.isBlank() || next.length() > 4096))
                throw new Failure("Invalid Jira pagination token.");
            if (isLast.isBoolean() && isLast.booleanValue() && next != null)
                throw new Failure("Inconsistent Jira pagination metadata.");
            boolean done = isLast.isBoolean() ? isLast.booleanValue() : next == null;
            if (!done && (next == null || !tokens.add(next)))
                throw new Failure("Jira pagination did not advance.");
            if (done || trimmed || tickets.size() >= config.maxIssues() || page == MAX_PAGES)
                return new Snapshot(List.copyOf(tickets.values()), page, done && !trimmed);
        }
        throw new IllegalStateException();
    }

    private JsonNode page(JiraConfig config, String next, int remaining) throws IOException, InterruptedException {
        var request = MaskedReplay.JSON.createObjectNode();
        request.put("jql", config.jql());
        request.put("maxResults", Math.min(remaining, 50));
        var fields = request.putArray("fields");
        STANDARD_FIELDS.forEach(fields::add);
        if (config.includeDescriptions()) fields.add("description");
        if (next != null) request.put("nextPageToken", next);
        var query = HttpRequest.newBuilder(endpoint)
                .header("Authorization", authorization).header("Accept", "application/json")
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(MaskedReplay.JSON.writeValueAsBytes(request)));
        return http.json("Jira",query).body();
    }

    static Ticket ticket(JsonNode issue, Set<String> blockingNames, boolean descriptions) throws Failure {
        JsonNode fields = issue.path("fields");
        String id = text(issue,"id"), key = text(issue,"key");
        if (!id.matches("[0-9]{1,30}") || !key.matches("[A-Z][A-Z0-9_]*-[0-9]+") || key.length() > 80 || !fields.isObject())
            throw new Failure("Invalid Jira issue identity or fields.");

        var blockers = new TreeSet<String>();
        for (var link : fields.path("issuelinks")) {
            if (!blockingNames.contains(text(link.path("type"), "inward"))) continue;
            var inward = link.path("inwardIssue");
            if (inward.isMissingNode() || "done".equals(status(inward.path("fields")))) continue;
            String blocker = text(inward, "key");
            blockers.add(blocker.matches("[A-Z][A-Z0-9_]*-[0-9]+") && blocker.length() <= 80 ? blocker : "unresolved-link");
        }
        var components = new TreeSet<String>();
        fields.path("components").forEach(node -> {if (!text(node,"name").isBlank()) components.add(shorten(text(node,"name"),100));});
        var labels = new TreeSet<String>();
        fields.path("labels").forEach(node -> {if (node.isTextual()) labels.add(node.stringValue());});
        var type = fields.path("issuetype");
        return new Ticket(id, key, text(type,"id"), text(type,"name"), status(fields),
                text(fields.path("priority"),"id"), shorten(text(fields,"summary"),240),
                descriptions ? description(fields.path("description")) : "",
                List.copyOf(components), Set.copyOf(labels), List.copyOf(blockers), fields.path("subtasks").size(),
                timestamp(fields,"created"), timestamp(fields,"updated"));
    }

    private static String status(JsonNode fields) {
        return text(fields.path("status").path("statusCategory"),"key");
    }

    private static Instant timestamp(JsonNode fields, String field) throws Failure {
        try {
            String value = text(fields,field);
            return value.isBlank() ? null : OffsetDateTime.parse(value.replaceFirst("([+-]\\d{2})(\\d{2})$", "$1:$2")).toInstant();
        } catch (RuntimeException e) {
            throw new Failure("Invalid Jira timestamp.");
        }
    }

    private static String description(JsonNode node) {
        if (node.isTextual()) return shorten(node.stringValue(),12000);
        var content = new StringBuilder();
        appendText(node,content,0);
        return shorten(content.toString(),12000);
    }

    static void appendText(JsonNode node, StringBuilder out, int depth) {
        if (depth > 32 || out.length() >= 12000) return;
        String type = text(node,"type");
        switch (type) {
            case "codeBlock", "blockquote" -> { }
            case "text" -> out.append(shorten(text(node,"text"),12000-out.length()));
            case "hardBreak" -> out.append('\n');
            default -> {
                if (type.equals("heading")) out.append("## ");
                for (var child : node.path("content")) appendText(child,out,depth+1);
                if (Set.of("paragraph","heading","listItem").contains(type)) out.append('\n');
            }
        }
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.path(field);
        return value.isTextual() ? value.stringValue() : "";
    }

    private static String shorten(String value, int max) {
        if (value.length() <= max) return value;
        int end = max;
        if (end > 0 && Character.isHighSurrogate(value.charAt(end-1))) end--;
        return value.substring(0,end);
    }

}
