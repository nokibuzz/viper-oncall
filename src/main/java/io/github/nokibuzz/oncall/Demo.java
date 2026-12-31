package io.github.nokibuzz.oncall;

import io.github.nokibuzz.oncall.io.Fixture;
import io.github.nokibuzz.oncall.io.Markdown;
import io.github.nokibuzz.oncall.triage.Triage;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;

public final class Demo {
    public static void main(String[] args) throws IOException {
        var fixture = Fixture.load();
        var clock = Clock.fixed(Instant.parse("2026-01-10T10:11:00Z"), ZoneOffset.UTC);
        var cases = new Triage(clock, fixture.inventory()).review(fixture.signals());
        String report = Markdown.render(cases);
        Files.writeString(Path.of("target/report.md"), report);
        System.out.print(report);
    }
}
