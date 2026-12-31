package io.github.nokibuzz.oncall.imports;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static io.github.nokibuzz.oncall.imports.MaskedReplay.JSON;
import static org.junit.jupiter.api.Assertions.*;

class SprintSourcesTest {
    private static final SprintConfig.Confluence CONFLUENCE = new SprintConfig.Confluence(
            URI.create("https://api.atlassian.com/ex/confluence/example"),"70001","Sprint goal",3,false);
    private static final String GOAL_PATH = "/wiki/api/v2/pages/70001";
    private static final SprintConfig.GitLab GITLAB = new SprintConfig.GitLab(
            URI.create("https://gitlab.example.invalid/team"),List.of(12L),3);
    private final ReadHttp client = new ReadHttp(Duration.ofSeconds(3));
    private HttpServer server;

    @AfterEach void stop() { if (server != null) server.stop(0); }

    @Test void readsThePublishedGoalSectionAndReturnsItsVersion() throws Exception {
        var page = fixture("/sprint-review/confluence.json");
        var root = server();
        server.createContext(GOAL_PATH,request -> {
            assertEquals("GET",request.getRequestMethod());
            assertEquals("body-format=atlas_doc_format",request.getRequestURI().getQuery());
            assertEquals(ReadHttp.basic("fixture@example.invalid","confluence-token"),
                    request.getRequestHeaders().getFirst("Authorization"));
            send(request,200,page.toString());
        });
        var source = SprintReview.getGoal(CONFLUENCE,URI.create(root+GOAL_PATH+"?body-format=atlas_doc_format"),
                client,"fixture@example.invalid","confluence-token");
        assertEquals(SprintReview.State.AVAILABLE,source.state());
        assertEquals(3,source.data().pageVersion());
        assertTrue(source.data().text().contains("DEMO-4"));
        assertFalse(source.data().text().contains("DEMO-40"));
        assertTrue(CONFLUENCE.endpoint().toString().contains("/ex/confluence/example/wiki/api/v2/pages/70001?"));
    }

    @Test void withholdsStaleOrAmbiguousGoalAndPreservesAccessError() throws Exception {
        var page = (ObjectNode)fixture("/sprint-review/confluence.json").deepCopy();
        ((ObjectNode)page.path("version")).put("number",2);
        assertThrows(JiraSearch.Failure.class,() -> ConfluenceGoal.extract(CONFLUENCE,page));
        ((ObjectNode)page.path("version")).put("number",3);
        var format = (ObjectNode)page.path("body").path("atlas_doc_format");
        var doc = (ObjectNode)JSON.readTree(format.path("value").stringValue());
        doc.withArray("content").add(doc.path("content").get(0).deepCopy());
        format.put("value",doc.toString());
        assertThrows(JiraSearch.Failure.class,() -> ConfluenceGoal.extract(CONFLUENCE,page));

        var root = server();
        server.createContext(GOAL_PATH,request -> send(request,403,"private-error-body"));
        var denial = SprintReview.getGoal(CONFLUENCE,URI.create(root+GOAL_PATH),client,"fixture@example.invalid","fixture");
        assertEquals(SprintReview.State.UNAVAILABLE,denial.state());
        assertNull(denial.data());
        assertTrue(denial.note().contains("denied access"));
        assertFalse(denial.note().contains("private-error-body"));
    }

    @Test void listsOpenMergeRequestsUsingOnlyExplicitProjectAndLocalPagination() throws Exception {
        var rows = fixture("/sprint-review/gitlab.json");
        var root = server();
        var calls = new AtomicInteger();
        server.createContext("/api/v4/projects/12/merge_requests",request -> {
            assertEquals("GET",request.getRequestMethod());
            assertEquals("gitlab-token",request.getRequestHeaders().getFirst("PRIVATE-TOKEN"));
            assertNull(request.getRequestHeaders().getFirst("Authorization"));
            var page = JSON.createArrayNode();
            if (calls.getAndIncrement()==0) {
                assertTrue(request.getRequestURI().getQuery().contains("state=opened"));
                request.getResponseHeaders().set("X-Next-Page","2");
                page.add(rows.get(0)).add(rows.get(1));
            } else {
                assertTrue(request.getRequestURI().getQuery().endsWith("page=2"));
                request.getResponseHeaders().set("X-Next-Page","");
                page.add(rows.get(2));
            }
            send(request,200,page.toString());
        });
        var source = SprintReview.getActivity(GITLAB,root,client,"gitlab-token");
        assertEquals(2,calls.get());
        assertEquals(SprintReview.State.AVAILABLE,source.state());
        assertEquals(List.of(21L,22L,23L),source.data().mergeRequests().stream()
                .map(GitLabActivity.MergeRequest::iid).toList());
    }

    @Test void cappedGitLabSnapshotDoesNotClaimCompleteCoverage() throws Exception {
        var rows = fixture("/sprint-review/gitlab.json");
        var root = server();
        server.createContext("/api/v4/projects/12/merge_requests",request -> {
            request.getResponseHeaders().set("X-Next-Page","2");
            send(request,200,rows.toString());
        });
        var source = SprintReview.getActivity(GITLAB,root,client,"fixture");
        assertEquals(SprintReview.State.PARTIAL,source.state());
        assertEquals(3,source.data().mergeRequests().size());
    }

    @Test void partialSourcesLeaveTheJiraAndGroomingReportUsable() throws Exception {
        JiraConfig jira;
        try (var input = getClass().getResourceAsStream("/jira-review/config.json")) {
            jira = MaskedReplay.read(input,JiraConfig.class);
        }
        var tickets = new ArrayList<io.github.nokibuzz.oncall.grooming.Ticket>();
        for (var issue : fixture("/jira-review/search.json").path("issues"))
            tickets.add(JiraSearch.ticket(issue,jira.blockingLinkNames(),true));
        var report = SprintReview.combine(jira,new JiraSearch.Snapshot(tickets,1,true),null,
                Instant.parse("2026-04-22T10:15:00Z"),"test",
                new SprintReview.Source<>(SprintReview.State.UNAVAILABLE,"Denied",null),
                new SprintReview.Source<>(SprintReview.State.PARTIAL,null,new GitLabActivity.Snapshot(List.of(),false)));
        assertFalse(report.complete());
        assertEquals(4,report.jira().grooming().size());
        var task = report.work().stream().filter(work->work.ticket().equals("DEMO-4")).findFirst().orElseThrow();
        assertEquals(3,task.grooming().storyPoints());
        assertFalse(task.explicitlyMentionedInGoal());
        assertFalse(task.concerns().contains("NO_LINKED_OPEN_MR_IN_CONFIGURED_PROJECTS"));
    }

    private URI server() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.start();
        return URI.create("http://127.0.0.1:"+server.getAddress().getPort());
    }

    private JsonNode fixture(String name) throws IOException {
        try (var input = getClass().getResourceAsStream(name)) { return JSON.readTree(input); }
    }

    private static void send(HttpExchange request, int status, String body) throws IOException {
        try (request) {
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            request.sendResponseHeaders(status,bytes.length);
            request.getResponseBody().write(bytes);
        }
    }
}
