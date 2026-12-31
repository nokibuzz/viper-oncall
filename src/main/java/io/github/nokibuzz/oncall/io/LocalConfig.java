package io.github.nokibuzz.oncall.io;

import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.net.URI;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;

public record LocalConfig(Map<String, String> documents, List<Source> sources, List<Rule> rules) {
    public record Source(String name, URI url) {}
    public record Rule(String source, String section, String version, String owner, LocalDate confirmedOn) {}

    public static void main(String[] args) {
        String fallback = System.getProperty("user.home") + "/.config/oncall-copilot/local.json";
        try {
            var config = check(Path.of(System.getenv().getOrDefault("ONCALL_CONFIG", fallback)));
            long pending = config.rules.stream().filter(r -> r.confirmedOn == null).count();
            System.out.printf("Local references valid. Documents %d, sources %d, unconfirmed sections %d/%d. "
                    + "No sources contacted or rules activated.%n",
                    config.documents.size(), config.sources.size(), pending, config.rules.size());
        } catch (IOException | RuntimeException e) {
            // Parser errors and filesystem exceptions may contain private input.
            System.err.println("Cannot validate private configuration. Check paths, permissions and JSON structure.");
            System.exit(1);
        }
    }

    static LocalConfig check(Path file) throws IOException {
        Path root = Path.of("").toRealPath();
        Path path = file.toRealPath();
        require(!path.startsWith(root) && Files.isRegularFile(path));
        require(Set.of(PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE)
                .containsAll(Files.getPosixFilePermissions(path)));
        var config = JsonMapper.builder()
                .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .enable(DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES)
                .build().readValue(path.toFile(), LocalConfig.class);
        require(!config.documents.isEmpty());
        for (String ref : config.documents.values()) {
            Path doc = Path.of(ref);
            require(doc.isAbsolute() && !doc.toRealPath().startsWith(root)
                    && Files.isRegularFile(doc) && Files.isReadable(doc));
        }
        for (Source source : config.sources) {
            require(!source.name.isBlank() && "https".equals(source.url.getScheme())
                    && source.url.getHost() != null && source.url.getUserInfo() == null);
        }
        for (Rule rule : config.rules) {
            require(config.documents.containsKey(rule.source) && !rule.section.isBlank()
                    && !rule.version.isBlank() && !rule.owner.isBlank());
        }
        return config;
    }

    private static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException();
    }
}
