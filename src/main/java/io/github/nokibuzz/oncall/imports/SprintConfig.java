package io.github.nokibuzz.oncall.imports;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Path;
import java.util.List;
import java.util.Locale;
import java.util.Objects;

record SprintConfig(Integer version, String jiraConfigFile, Confluence confluence, GitLab gitlab) {
    SprintConfig {
        if (!Objects.equals(version, 1) || !Path.of(jiraConfigFile).isAbsolute()) throw new IllegalArgumentException();
    }

    record Confluence(URI baseUrl, String pageId, String goalHeading, int minimumPageVersion, boolean reuseJiraToken) {
        Confluence {
            if (!pageId.matches("[1-9][0-9]{0,29}") || goalHeading.isBlank() || goalHeading.length() > 120
                    || minimumPageVersion < 1) throw new IllegalArgumentException();
            endpoint(baseUrl, pageId);
        }

        URI endpoint() { return endpoint(baseUrl, pageId); }

        private static URI endpoint(URI base, String pageId) {
            requireHttps(base);
            String host = base.getHost().toLowerCase(Locale.ROOT);
            String root = base.getPath().replaceFirst("/$", "");
            boolean site = host.matches("[a-z0-9][a-z0-9-]*\\.atlassian\\.net")
                    && (root.isEmpty() || root.equals("/wiki"));
            boolean scoped = host.equals("api.atlassian.com") && root.matches("/ex/confluence/[A-Za-z0-9-]{1,80}");
            if ((!site && !scoped) || (base.getPort() != -1 && base.getPort() != 443))
                throw new IllegalArgumentException();
            return URI.create("https://" + host + (scoped ? root : "") + "/wiki/api/v2/pages/" + pageId
                    + "?body-format=atlas_doc_format");
        }
    }

    record GitLab(URI baseUrl, List<Long> projectIds, int maxMergeRequestsPerProject) {
        GitLab {
            requireHttps(baseUrl);
            if (!baseUrl.getPath().matches("(?:/[A-Za-z0-9_-]+)*/?")) throw new IllegalArgumentException();
            projectIds = List.copyOf(projectIds);
            if (projectIds.isEmpty() || projectIds.size() > 10 || projectIds.stream().anyMatch(id -> id < 1)
                    || projectIds.stream().distinct().count() != projectIds.size()
                    || maxMergeRequestsPerProject < 1 || maxMergeRequestsPerProject > 100)
                throw new IllegalArgumentException();
        }
        URI root() { return URI.create(baseUrl.toString().replaceFirst("/$", "")); }
    }

    static void requireHttps(URI base) {
        if (!"https".equalsIgnoreCase(base.getScheme()) || base.getHost() == null || base.getUserInfo() != null
                || base.getRawQuery() != null || base.getRawFragment() != null
                || !Objects.equals(base.getPath(), base.getRawPath()))
            throw new IllegalArgumentException();
    }

    static SprintConfig read(Path path) throws IOException {
        try (var in = JiraConfig.openPrivate(path)) { return MaskedReplay.read(in,SprintConfig.class); }
    }
}
