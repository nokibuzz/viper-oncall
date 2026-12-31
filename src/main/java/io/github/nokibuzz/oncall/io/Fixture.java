package io.github.nokibuzz.oncall.io;

import io.github.nokibuzz.oncall.model.Scope;
import io.github.nokibuzz.oncall.model.Signal;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

public record Fixture(List<Scope> inventory, List<Signal> signals) {
    public static Fixture load() {
        var json = JsonMapper.builder()
                .enable(DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES)
                .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
                .build();
        try (var lines = Files.lines(Path.of("demo/lag.jsonl"))) {
            Scope[] scopes = json.readValue(Path.of("demo/inventory.json").toFile(), Scope[].class);
            return new Fixture(List.of(scopes), lines.map(line -> json.readValue(line, Signal.class)).toList());
        } catch (IOException e) {
            throw new IllegalStateException("Run the demo from the project root", e);
        }
    }
}
