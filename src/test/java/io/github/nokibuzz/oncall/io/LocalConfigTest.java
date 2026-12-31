package io.github.nokibuzz.oncall.io;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;

import static org.junit.jupiter.api.Assertions.*;

class LocalConfigTest {
    @TempDir Path dir;

    @Test
    void validatesLocalReferencesWithoutActivatingPolicy() throws IOException {
        var config = LocalConfig.check(example());
        assertEquals(1, config.rules().size());
        assertNull(config.rules().getFirst().confirmedOn());
    }

    @Test
    void rejectsReadableByOthers() throws IOException {
        var config = example();
        Files.setPosixFilePermissions(config, PosixFilePermissions.fromString("rw-r--r--"));
        assertThrows(IllegalArgumentException.class, () -> LocalConfig.check(config));
    }

    @Test
    void rejectsReferencesInsideTheProject() throws IOException {
        var config = example();
        String json = Files.readString(config).replace(dir.resolve("plan.md").toString(),
                Path.of("pom.xml").toAbsolutePath().toString());
        Files.writeString(config, json);
        assertThrows(IllegalArgumentException.class, () -> LocalConfig.check(config));
    }

    private Path example() throws IOException {
        var template = Files.readString(Path.of("config/local.example.json"));
        Files.createFile(dir.resolve("plan.md"));
        Files.createFile(dir.resolve("policy.md"));
        var config = Files.writeString(dir.resolve("config.json"), template.replace("/absolute/path/to", dir.toString()));
        return Files.setPosixFilePermissions(config, PosixFilePermissions.fromString("rw-------"));
    }
}
