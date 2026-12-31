package io.github.nokibuzz.oncall.imports;

import tools.jackson.databind.JsonNode;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpRequest;
import java.text.Normalizer;
import java.util.*;

final class ConfluenceGoal {
    record Goal(String pageId, int pageVersion, String pageTitle, String heading, String text) {}
    private static final Set<String> TEXT_NODES = Set.of("paragraph", "bulletList", "orderedList", "taskList");
    private ConfluenceGoal() {}

    static Goal fetch(SprintConfig.Confluence config, URI endpoint, ReadHttp http, String email, String token)
            throws IOException, InterruptedException {
        var response = http.json("Confluence", HttpRequest.newBuilder(endpoint)
                .header("Authorization",ReadHttp.basic(email,token)).header("Accept","application/json").GET());
        return extract(config,response.body());
    }

    static Goal extract(SprintConfig.Confluence config, JsonNode page) throws JiraSearch.Failure {
        if (page == null || !page.isObject() || !config.pageId().equals(page.path("id").asString(""))
                || !"current".equals(page.path("status").asString("")))
            throw new JiraSearch.Failure("Confluence did not return the requested published page.");
        int version = page.path("version").path("number").intValue(-1);
        if (version < config.minimumPageVersion())
            throw new JiraSearch.Failure("Confluence page version is below the configured minimum.");
        JsonNode value = page.path("body").path("atlas_doc_format").path("value");
        JsonNode doc;
        try {
            doc = value.isTextual() ? MaskedReplay.JSON.readTree(value.stringValue()) : value;
        } catch (RuntimeException e) {
            throw new JiraSearch.Failure("Confluence returned an invalid document.");
        }
        if (doc == null || !"doc".equals(doc.path("type").asString("")) || !doc.path("content").isArray())
            throw new JiraSearch.Failure("Confluence goal document is unavailable.");
        int matches = 0;
        int activeLevel = 0;
        var goal = new StringBuilder();
        for (JsonNode node : doc.path("content")) {
            String type = node.path("type").asString("");
            if (type.equals("heading")) {
                int level = node.path("attrs").path("level").intValue(0);
                if (level < 1 || level > 6) throw new JiraSearch.Failure("Invalid Confluence heading structure.");
                if (activeLevel != 0 && level <= activeLevel) activeLevel = 0;
                if (normalized(heading(node)).equals(normalized(config.goalHeading()))) {
                    matches++;
                    activeLevel = level;
                }
            } else if (activeLevel != 0 && TEXT_NODES.contains(type)) {
                JiraSearch.appendText(node,goal,0);
            }
        }
        if (matches != 1 || goal.toString().isBlank())
            throw new JiraSearch.Failure("The configured sprint goal heading is missing, empty or ambiguous.");
        if (goal.length() > 2400)
            throw new JiraSearch.Failure("The configured sprint goal section exceeds the review limit.");
        String title = page.path("title").asString("");
        if (title.length() > 240) title = title.substring(0,240);
        return new Goal(config.pageId(),version,title,config.goalHeading(),goal.toString().strip());
    }

    private static String heading(JsonNode node) {
        var out = new StringBuilder();
        for (JsonNode child : node.path("content")) JiraSearch.appendText(child,out,0);
        return out.toString();
    }

    private static String normalized(String value) {
        return Normalizer.normalize(value,Normalizer.Form.NFC).strip().replaceAll("\\s+"," ").toLowerCase(Locale.ROOT);
    }
}
