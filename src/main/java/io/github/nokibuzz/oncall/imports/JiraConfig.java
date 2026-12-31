package io.github.nokibuzz.oncall.imports;

import io.github.nokibuzz.oncall.model.Scope;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.*;

record JiraConfig(Integer version, URI baseUrl, String jql, int maxIssues, boolean includeDescriptions,
                  Set<String> incidentTypeIds, Set<String> criticalPriorityIds,
                  List<Route> routes, String correlationLabelPrefix, String alertsFile,
                  Set<String> blockingLinkNames) {
    record Route(String label, Scope scope, MaskedReplay.Symptom symptom) {
        Route {
            Objects.requireNonNull(scope);
            Objects.requireNonNull(symptom);
            if (!label.matches("[A-Za-z0-9_.-]{1,80}")) throw new IllegalArgumentException();
        }
    }

    JiraConfig {
        if (!Objects.equals(version, 1) || jql.isBlank() || jql.length() > 4096 || maxIssues < 1 || maxIssues > 500
                || !correlationLabelPrefix.matches("[A-Za-z0-9_.-]{1,32}")) throw new IllegalArgumentException();
        endpoint(baseUrl);
        incidentTypeIds = Set.copyOf(incidentTypeIds);
        criticalPriorityIds = Set.copyOf(criticalPriorityIds);
        routes = List.copyOf(routes);
        blockingLinkNames = Set.copyOf(blockingLinkNames);
        if (routes.stream().map(Route::label).distinct().count() != routes.size()
                || routes.stream().anyMatch(route -> route.label.startsWith(correlationLabelPrefix)))
            throw new IllegalArgumentException();
        if (alertsFile != null && !Path.of(alertsFile).isAbsolute()) throw new IllegalArgumentException();
    }

    static URI endpoint(URI base) {
        String host = base.getHost();
        String path = base.getPath();
        if (!"https".equalsIgnoreCase(base.getScheme()) || host == null || base.getUserInfo() != null
                || base.getRawQuery() != null || base.getRawFragment() != null
                || (base.getPort() != -1 && base.getPort() != 443)
                || !Objects.equals(path, base.getRawPath())) throw new IllegalArgumentException();
        host = host.toLowerCase(Locale.ROOT);
        boolean site = host.matches("[a-z0-9][a-z0-9-]*\\.atlassian\\.net") && (path.isEmpty() || path.equals("/"));
        boolean gateway = host.equals("api.atlassian.com")
                && path.matches("/ex/jira/[A-Za-z0-9-]{1,80}/?");
        if (!site && !gateway) throw new IllegalArgumentException();
        return URI.create("https://" + host + (gateway ? path.replaceFirst("/$", "") : "") + "/rest/api/3/search/jql");
    }

    static InputStream openPrivate(Path path) throws IOException {
        if (!PosixFilePermissions.toString(Files.getPosixFilePermissions(path.toRealPath())).equals("rw-------"))
            throw new IOException("Expected an owner-only config");
        return MaskedReplay.openExternal(path.toString());
    }

    static JiraConfig read(Path path) throws IOException {
        try (var input = openPrivate(path)) { return MaskedReplay.read(input, JiraConfig.class); }
    }
}
