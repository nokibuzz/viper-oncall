package io.github.nokibuzz.oncall.imports;

import tools.jackson.databind.JsonNode;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpRequest;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.*;

final class GitLabActivity {
    record MergeRequest(long projectId, long iid, String title, String sourceBranch,
                        Boolean draft, String mergeStatus, Instant updatedAt) {}
    record Snapshot(List<MergeRequest> mergeRequests, boolean complete) {}
    private GitLabActivity() {}

    static Snapshot fetch(SprintConfig.GitLab config, URI root, ReadHttp http, String token)
            throws IOException, InterruptedException {
        var all = new ArrayList<MergeRequest>();
        boolean complete = true;
        for (long project : config.projectIds()) {
            var found = new LinkedHashMap<Long,MergeRequest>();
            int pageSize = Math.min(50,config.maxMergeRequestsPerProject());
            for (int page = 1; page <= 10; page++) {
                URI url = URI.create(root + "/api/v4/projects/" + project
                        + "/merge_requests?scope=all&state=opened&order_by=updated_at&sort=desc&per_page="
                        + pageSize + "&page=" + page);
                var response = http.json("GitLab",HttpRequest.newBuilder(url)
                        .header("PRIVATE-TOKEN",ReadHttp.credential(token)).header("Accept","application/json").GET());
                var items = parse(project,response.body());
                boolean trimmed = false;
                for (var item : items) {
                    var previous = found.get(item.iid);
                    if (previous != null && !previous.equals(item))
                        throw new JiraSearch.Failure("GitLab merge requests changed during pagination. Retry the snapshot.");
                    if (previous == null && found.size() >= config.maxMergeRequestsPerProject()) trimmed = true;
                    else found.putIfAbsent(item.iid,item);
                }
                var next = response.headers().firstValue("X-Next-Page");
                boolean more = next.map(value -> !value.isBlank())
                        .orElseGet(() -> response.headers().allValues("Link").stream().anyMatch(value -> value.contains("rel=\"next\""))
                                || items.size() == pageSize);
                String wantedPage = Integer.toString(page+1);
                if (next.filter(value -> !value.isBlank() && !value.equals(wantedPage)).isPresent())
                    throw new JiraSearch.Failure("GitLab pagination did not advance.");
                if (trimmed || (more && (found.size() >= config.maxMergeRequestsPerProject() || page == 10))) {
                    complete = false;
                    break;
                }
                if (!more) break;
            }
            all.addAll(found.values());
        }
        return new Snapshot(List.copyOf(all),complete);
    }

    static List<MergeRequest> parse(long project, JsonNode rows) throws JiraSearch.Failure {
        if (rows == null || !rows.isArray()) throw new JiraSearch.Failure("GitLab did not return a merge request list.");
        var result = new ArrayList<MergeRequest>();
        for (var row : rows) {
            long iid = row.path("iid").longValue(-1);
            if (iid < 1 || row.path("project_id").longValue(-1) != project || !"opened".equals(row.path("state").asString("")))
                throw new JiraSearch.Failure("GitLab returned an unexpected merge request identity or state.");
            var draft = row.path("draft");
            if (!draft.isBoolean()) draft = row.path("work_in_progress");
            Instant updated;
            try {
                updated = Instant.parse(row.path("updated_at").asString(""));
            } catch (DateTimeParseException e) {
                throw new JiraSearch.Failure("GitLab returned an invalid update timestamp.");
            }
            result.add(new MergeRequest(project,iid,clip(row.path("title").asString(""),300),
                    clip(row.path("source_branch").asString(""),300),draft.isBoolean()?draft.booleanValue():null,
                    clip(row.path("detailed_merge_status").asString(""),80),updated));
        }
        return List.copyOf(result);
    }

    private static String clip(String value, int length) {
        int end = Math.min(value.length(),length);
        if (end < value.length() && Character.isHighSurrogate(value.charAt(end-1))) end--;
        return value.substring(0,end);
    }
}
