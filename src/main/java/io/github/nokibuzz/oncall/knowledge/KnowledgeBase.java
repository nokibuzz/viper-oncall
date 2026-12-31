package io.github.nokibuzz.oncall.knowledge;

import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.*;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;
import static java.nio.file.StandardCopyOption.*;

/** Topic-independent notes. Only this application's own local file is opened. */
public final class KnowledgeBase {
    public record Article(String id, int revision, String collection, String title, String keywords,
                          String body, String source, String owner) {
        public Article {
            if (id == null || revision < 0 || collection.isBlank() || title.isBlank() || body.isBlank()
                    || collection.length() > 80 || title.length() > 180 || keywords.length() > 500
                    || body.length() > 16000 || source.length() > 500 || owner.length() > 120)
                throw new IllegalArgumentException("Invalid article");
        }
    }

    private static final JsonMapper mapper = JsonMapper.builder()
            .enable(DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES)
            .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES).build();
    private final LinkedHashMap<String,Article> entries = new LinkedHashMap<>();
    private final Path directory;

    public KnowledgeBase(Path directory) throws IOException {
        this.directory = directory.toAbsolutePath().normalize();
        for (var article : bundledArticles()) {
            if (!article.id().startsWith("sample-") || entries.put(article.id(), article) != null)
                throw new IOException("Invalid examples");
        }
        // Validate outside the checkout before creating any directories.
        Path parent = this.directory;
        while (!Files.exists(parent, NOFOLLOW_LINKS)) parent = parent.getParent();
        if (parent.toRealPath().resolve(parent.relativize(this.directory)).startsWith(Path.of("").toRealPath()))
            throw new IOException("Choose a data directory outside the project");
        Files.createDirectories(this.directory, PosixFilePermissions.asFileAttribute(
                PosixFilePermissions.fromString("rwx------")));
        if (!Files.isDirectory(this.directory, NOFOLLOW_LINKS)
                || !PosixFilePermissions.toString(Files.getPosixFilePermissions(this.directory)).equals("rwx------"))
            throw new IOException("Expected a private directory");
    }

    public static List<Article> bundledArticles() throws IOException {
        try (var seed = KnowledgeBase.class.getResourceAsStream("/knowledge.json")) {
            return List.of(mapper.readValue(seed, Article[].class));
        }
    }

    private Path file() { return directory.resolve("notes.json"); }

    public List<Article> list() throws IOException {
        var all = new LinkedHashMap<>(entries);
        if (Files.exists(file(), NOFOLLOW_LINKS)) {
            if (!Files.isRegularFile(file(), NOFOLLOW_LINKS)
                    || !PosixFilePermissions.toString(Files.getPosixFilePermissions(file())).equals("rw-------"))
                throw new IOException("Expected a private file");
            for (var item : mapper.readValue(file().toFile(), Article[].class)) {
                if (!item.id().startsWith("note-") || all.put(item.id(), item) != null)
                    throw new IOException("Invalid note index");
            }
        }
        return List.copyOf(all.values());
    }

    public synchronized Article save(byte[] data) throws IOException {
        Article input = mapper.readValue(data, Article.class);
        try (var channel = java.nio.channels.FileChannel.open(directory.resolve(".lock"),
                StandardOpenOption.CREATE, StandardOpenOption.WRITE, NOFOLLOW_LINKS);
             var lock = channel.lock()) {
            var notes = new LinkedHashMap<String,Article>();
            for (Article a : list()) if (!entries.containsKey(a.id())) notes.put(a.id(), a);
            String id = input.id();
            if (id.isEmpty() && input.revision() == 0) id = "note-" + UUID.randomUUID();
            else if (!notes.containsKey(id) || notes.get(id).revision() != input.revision())
                throw new ConcurrentModificationException();
            Article saved = new Article(id, input.revision() + 1, input.collection().strip(), input.title().strip(),
                    input.keywords().strip(), input.body().strip(), input.source().strip(), input.owner().strip());
            notes.put(id, saved);
            Path tmp = Files.createTempFile(directory, "notes-", ".tmp",
                    PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            try {
                Files.write(tmp, mapper.writeValueAsBytes(notes.values()));
                Files.move(tmp, file(), ATOMIC_MOVE, REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(tmp);
            }
            return saved;
        }
    }
}
