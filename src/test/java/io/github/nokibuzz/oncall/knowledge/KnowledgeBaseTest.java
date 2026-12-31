package io.github.nokibuzz.oncall.knowledge;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ConcurrentModificationException;

import static org.junit.jupiter.api.Assertions.*;

class KnowledgeBaseTest {
    @TempDir Path temp;
    private final JsonMapper json = JsonMapper.builder().build();

    private byte[] note(String id, int revision, String text) {
        return json.writeValueAsBytes(new KnowledgeBase.Article(id, revision, "Engineering",
                "A design decision", "arhitektura", text, "Design notes §2", "Example team"));
    }

    @Test void separateTopicsAndLocalNotesSurviveRestart() throws IOException {
        Path store = temp.resolve("kb");
        var kb = new KnowledgeBase(store);
        assertTrue(kb.list().stream().map(KnowledgeBase.Article::collection).distinct().count() > 1);
        var saved = kb.save(note("", 0, "Sačuvaj odluku"));
        assertEquals(1, saved.revision());
        assertTrue(new KnowledgeBase(store).list().contains(saved));
        assertEquals("rwx------", PosixFilePermissions.toString(Files.getPosixFilePermissions(store)));
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(store.resolve("notes.json"))));
        assertFalse(Files.readString(store.resolve("notes.json")).contains("sample-shift"));
    }

    @Test void competingEditorsCannotOverwriteANewerRevisionOrAnExample() throws IOException {
        var writer = new KnowledgeBase(temp);
        var other = new KnowledgeBase(temp);
        var created = writer.save(note("", 0, "initial"));
        var updated = other.save(note(created.id(), 1, "current"));
        assertEquals(2, updated.revision());
        assertThrows(ConcurrentModificationException.class, () -> writer.save(note(created.id(), 1, "stale")));
        assertThrows(ConcurrentModificationException.class, () -> writer.save(note("sample-access", 1, "replace")));
        assertTrue(writer.list().contains(updated));
        assertFalse(writer.list().contains(created));
    }

    @Test void unsafeLocationsAndInvalidDocumentsAreRejected() throws IOException {
        assertThrows(IOException.class, () -> new KnowledgeBase(Path.of("target", "private-notes")));
        var kb = new KnowledgeBase(temp);
        assertThrows(RuntimeException.class, () -> kb.save("{}".getBytes()));
        assertFalse(Files.exists(temp.resolve("notes.json")));
        Files.createSymbolicLink(temp.resolve("notes.json"), Files.createFile(temp.resolve("elsewhere")));
        assertThrows(IOException.class, kb::list);
        assertThrows(IOException.class, () -> kb.save(note("", 0, "ignore")));
        assertEquals(0, Files.size(temp.resolve("elsewhere")));
    }
}
