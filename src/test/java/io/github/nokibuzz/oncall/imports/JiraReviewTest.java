package io.github.nokibuzz.oncall.imports;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static io.github.nokibuzz.oncall.imports.MaskedReplay.JSON;
import static org.junit.jupiter.api.Assertions.*;

class JiraReviewTest {
    private static final Instant CUTOFF = Instant.parse("2026-04-22T10:15:00Z");
    private static final String SEARCH = "/rest/api/3/search/jql";
    private HttpServer server;
    @TempDir Path temporary;

    @AfterEach void stopServer() {
        if (server != null) server.stop(0);
    }

    @Test void pagedJiraSearchFeedsIncidentAndGroomingInOneReview() throws Exception {
        var calls = new AtomicInteger();
        var payload = fixture("search");
        JiraConfig config = config(fixture("config"));
        var client = start(exchange -> {
            var body = JSON.readTree(exchange.getRequestBody());
            assertEquals(config.jql(), body.path("jql").stringValue());
            assertTrue(body.path("fields").toString().contains("\"description\""));
            assertFalse(body.path("fields").toString().contains("\"comment\""));
            assertTrue(body.path("maxResults").intValue() <= 50);
            if (calls.getAndIncrement() == 0) {
                assertFalse(body.has("nextPageToken"));
                send(exchange,200,page(payload,0,3,false,"page-two"));
            } else {
                assertEquals("page-two",body.path("nextPageToken").stringValue());
                send(exchange,200,page(payload,2,9,true,null));
            }
        },Duration.ofSeconds(3));
        var snapshot = client.fetch(config);
        assertEquals(2,calls.get());
        assertTrue(snapshot.complete());
        assertEquals(9,snapshot.tickets().size());
        MaskedReplay.Bundle telemetry;
        try (var input = getClass().getResourceAsStream("/jira-review/telemetry.json")) {
            telemetry = MaskedReplay.read(input);
        }
        var report = JiraReview.evaluate(config,snapshot,telemetry,CUTOFF,"mock-jira");
        var prod = report.incidents().board().cases().stream()
                .filter(c -> c.scope().environment().equals("prod")).findFirst().orElseThrow();
        assertEquals(2,report.incidents().board().cases().size());
        assertTrue(prod.urgent());
        assertTrue(prod.conflict());
        assertEquals("CHECK_NEEDED",prod.classification());
        assertFalse(prod.actions().contains("RESOLVE"));
        assertEquals("DEMO-1", report.incidentSources().getFirst().ticket());
        assertEquals(Instant.parse("2026-04-22T10:07:00Z"),report.incidentSources().getFirst().jiraUpdatedAt());
        assertEquals(CUTOFF,report.incidentSources().getFirst().observedAt());
        assertEquals("sample-access",report.incidents().caseReviews().getFirst().trainingReference().articleId());
        assertTrue(report.reviewQueue().getFirst().urgentReview());
        assertEquals("DEMO-3",report.reviewQueue().getFirst().key());
        assertTrue(prod.history().stream().anyMatch(entry -> entry.reference().equals("monitor:login-alert")));
        assertEquals(List.of("MISSING_INCIDENT_ROUTE","MISSING_OR_UNKNOWN_STATUS_OR_TYPE"),
                report.reviewQueue().stream().map(JiraReview.Gap::reason).toList());
        assertEquals(List.of("PROPOSE_ESTIMATE","NEEDS_CLARIFICATION","NEEDS_CLARIFICATION","SPLIT_FIRST"),
                report.grooming().stream().map(item -> item.decision().name()).toList());
        assertEquals(3,report.grooming().getFirst().storyPoints());
        assertEquals("Allow filtering delivery history by state.",report.grooming().getFirst().work().objective());
        assertEquals(2,report.grooming().getFirst().work().acceptanceCriteria().size());
        assertTrue(report.grooming().get(2).questions().stream().anyMatch(q -> q.contains("DEMO-50")));
    }

    @Test void boundedFetchMarksIncompleteAndOmitsDescriptionsOnRequest() throws Exception {
        ObjectNode raw = (ObjectNode) fixture("config").deepCopy();
        raw.put("maxIssues",2).put("includeDescriptions",false);
        var config = config(raw);
        var payload = fixture("search");
        var client = start(exchange -> {
            var body = JSON.readTree(exchange.getRequestBody());
            assertEquals(2,body.path("maxResults").intValue());
            assertFalse(body.path("fields").toString().contains("\"description\""));
            send(exchange,200,page(payload,3,5,false,"next"));
        },Duration.ofSeconds(3));
        var report = JiraReview.evaluate(config,client.fetch(config),null,CUTOFF,"mock-jira");
        assertFalse(report.source().complete());
        assertEquals("JIRA_SEARCH_LIMIT_REACHED",report.reviewQueue().getFirst().reason());
        assertEquals(2,report.grooming().size());
        assertTrue(report.grooming().stream().allMatch(item -> item.storyPoints()==null));
    }

    @Test void rejectsInvalidPaginationAndIssueChangesAcrossPages() throws Exception {
        var payload = fixture("search");
        var calls = new AtomicInteger();
        var client = start(exchange -> {
            int call = calls.getAndIncrement();
            if (call == 0) send(exchange,200,page(payload,0,1,false,"same"));
            else if (call == 1) send(exchange,200,page(payload,1,2,false,"same"));
            else if (call == 2) send(exchange,200,page(payload,0,1,false,"different"));
            else {
                var changed = payload.deepCopy();
                ((ObjectNode)changed.path("issues").get(0).path("fields")).put("summary","Changed on page two");
                send(exchange,200,page(changed,0,1,true,null));
            }
        },Duration.ofSeconds(3));
        var config = config(fixture("config"));
        assertTrue(assertThrows(JiraSearch.Failure.class,() -> client.fetch(config)).getMessage().contains("did not advance"));
        assertTrue(assertThrows(JiraSearch.Failure.class,() -> client.fetch(config)).getMessage().contains("changed between pages"));
    }

    @Test void deniedRateLimitedAndRedirectedSearchesExposeNoResponseBody() throws Exception {
        var calls = new AtomicInteger();
        var client = start(exchange -> {
            int status = List.of(403,429,302).get(calls.getAndIncrement());
            if (status == 302) exchange.getResponseHeaders().set("Location","/unexpected");
            send(exchange,status,"upstream-payload-marker");
        },Duration.ofSeconds(3));
        var config = config(fixture("config"));
        assertTrue(assertThrows(JiraSearch.Failure.class,() -> client.fetch(config)).getMessage().contains("denied access"));
        assertTrue(assertThrows(JiraSearch.Failure.class,() -> client.fetch(config)).getMessage().contains("rate limited"));
        String redirect = assertThrows(JiraSearch.Failure.class,() -> client.fetch(config)).getMessage();
        assertTrue(redirect.contains("302"));
        assertFalse(redirect.contains("upstream-payload-marker"));
        assertEquals(3,calls.get());
    }

    @Test void boundsResponseSizeAndTimeEvenAfterHeaders() throws Exception {
        var calls = new AtomicInteger();
        var client = start(exchange -> {
            if (calls.getAndIncrement()==0) send(exchange,200,"x".repeat(2_000_001));
            else {
                exchange.sendResponseHeaders(200,0);
                exchange.getResponseBody().write('{');
                exchange.getResponseBody().flush();
                try { Thread.sleep(2000); }
                catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            }
        },Duration.ofMillis(800));
        var config = config(fixture("config"));
        assertTrue(assertThrows(JiraSearch.Failure.class,() -> client.fetch(config)).getMessage().contains("limits"));
        assertTrue(assertThrows(JiraSearch.Failure.class,() -> client.fetch(config)).getMessage().contains("timed out"));
    }

    @Test void enforcesAtlassianEndpointAndPrivateConfig() throws Exception {
        assertEquals("https://api.atlassian.com/ex/jira/demo-id/rest/api/3/search/jql",
                JiraConfig.endpoint(URI.create("https://api.atlassian.com/ex/jira/demo-id/")).toString());
        for (String invalid : List.of("http://example.atlassian.net","https://example.atlassian.net.other.invalid",
                "https://example.atlassian.net/user","https://user@example.atlassian.net/",
                "https://api.atlassian.com/ex/jira/demo%2fother","https://example.atlassian.net:98"))
            assertThrows(IllegalArgumentException.class,() -> JiraConfig.endpoint(URI.create(invalid)));
        Path file = temporary.resolve("jira.private.json");
        Files.writeString(file,fixture("config").toString());
        Files.setPosixFilePermissions(file,PosixFilePermissions.fromString("rw-r--r--"));
        assertThrows(IOException.class,() -> JiraConfig.read(file));
        Files.setPosixFilePermissions(file,PosixFilePermissions.fromString("rw-------"));
        assertEquals(50,JiraConfig.read(file).maxIssues());
    }

    @Test void refusesAmbiguousRouteAndCorrelation() throws Exception {
        var payload = fixture("search");
        var labels = ((ObjectNode)payload.path("issues").get(0).path("fields"))
                .putArray("labels");
        labels.add("scope-portal-prod").add("scope-portal-test");
        ((ObjectNode)payload.path("issues").get(1).path("fields")).putArray("labels")
                .add("scope-portal-test").add("corr-candidate").add("corr-another");
        var config = config(fixture("config"));
        var tickets = List.of(JiraSearch.ticket(payload.path("issues").get(0),config.blockingLinkNames(),true),
                JiraSearch.ticket(payload.path("issues").get(1),config.blockingLinkNames(),true));
        var report = JiraReview.evaluate(config,new JiraSearch.Snapshot(tickets,1,true),null,CUTOFF,"mock-jira");
        assertTrue(report.incidents().board().cases().isEmpty());
        assertEquals(List.of("AMBIGUOUS_INCIDENT_ROUTE","INVALID_OR_AMBIGUOUS_CORRELATION"),
                report.reviewQueue().stream().map(JiraReview.Gap::reason).toList());
    }

    @Test void skipsQuotedMaterialAndStopsCriteriaAtTheNextHeading() throws Exception {
        var payload = fixture("search");
        var issue = payload.path("issues").get(3);
        var fields = (ObjectNode)issue.path("fields");
        fields.set("description",JSON.readTree("""
                {"type":"doc","content":[
                  {"type":"heading","content":[{"type":"text","text":"Objective"}]},
                  {"type":"paragraph","content":[{"type":"text","text":"Allow category filters."}]},
                  {"type":"heading","content":[{"type":"text","text":"Acceptance criteria"}]},
                  {"type":"paragraph","content":[{"type":"text","text":"Clearing restores all entries."}]},
                  {"type":"heading","content":[{"type":"text","text":"Implementation notes"}]},
                  {"type":"paragraph","content":[{"type":"text","text":"Try a shared helper."}]},
                  {"type":"codeBlock","content":[{"type":"text","text":"Acceptance criteria: quoted line"}]}
                ]}
                """));
        var ticket = JiraSearch.ticket(issue,java.util.Set.of(),true);
        var draft = io.github.nokibuzz.oncall.grooming.Grooming.review(ticket).work();
        assertEquals(List.of("Clearing restores all entries."),draft.acceptanceCriteria());
        assertEquals("Allow category filters.",draft.objective());
    }

    private JsonNode fixture(String name) throws IOException {
        try (var stream = getClass().getResourceAsStream("/jira-review/"+name+".json")) {
            return JSON.readTree(stream);
        }
    }

    private JiraConfig config(JsonNode node) throws IOException {
        return MaskedReplay.read(new java.io.ByteArrayInputStream(node.toString().getBytes(StandardCharsets.UTF_8)),JiraConfig.class);
    }

    @FunctionalInterface interface Handler { void serve(HttpExchange exchange) throws IOException; }

    private JiraSearch start(Handler handler, Duration timeout) throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext(SEARCH,exchange -> {
            try (exchange) {
                assertEquals(SEARCH,exchange.getRequestURI().getPath());
                assertEquals("POST",exchange.getRequestMethod());
                assertEquals("Basic " + Base64.getEncoder().encodeToString("review@example.invalid:fixture".getBytes(StandardCharsets.UTF_8)),
                        exchange.getRequestHeaders().getFirst("Authorization"));
                handler.serve(exchange);
            }
        });
        server.start();
        var endpoint = URI.create("http://127.0.0.1:"+server.getAddress().getPort()+SEARCH);
        return new JiraSearch(endpoint,"review@example.invalid","fixture",timeout);
    }

    private static String page(JsonNode payload, int from, int to, boolean last, String token) {
        var node = JSON.createObjectNode().put("isLast",last);
        if (token != null) node.put("nextPageToken",token);
        var issues = node.putArray("issues");
        for (int index=from;index<to;index++) issues.add(payload.path("issues").get(index));
        return node.toString();
    }

    private static void send(HttpExchange exchange, int status, String payload) throws IOException {
        byte[] data = payload.getBytes(StandardCharsets.UTF_8);
        exchange.sendResponseHeaders(status,data.length);
        exchange.getResponseBody().write(data);
    }
}
