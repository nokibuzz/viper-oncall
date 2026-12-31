package io.github.nokibuzz.oncall;

import io.github.nokibuzz.oncall.io.Fixture;
import io.github.nokibuzz.oncall.io.Markdown;
import io.github.nokibuzz.oncall.model.CaseReport;
import io.github.nokibuzz.oncall.model.Signal;
import io.github.nokibuzz.oncall.model.Scope;
import io.github.nokibuzz.oncall.triage.Triage;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;

import static io.github.nokibuzz.oncall.model.Signal.Kind.*;
import static org.junit.jupiter.api.Assertions.*;

class TriageTest {
    private final Fixture fixture = Fixture.load();
    private final Clock clock = Clock.fixed(Instant.parse("2026-01-10T10:11:00Z"), ZoneOffset.UTC);
    private final Triage triage = new Triage(clock, fixture.inventory());

    @Test
    void detectsStalledProcessingDespiteHealthyHttp() {
        var cases = triage.review(fixture.signals());
        assertEquals(1, cases.size());
        CaseReport card = cases.getFirst();
        assertEquals("prod", card.scope().environment());
        assertEquals("CHECK_NEEDED", card.status().name());
        assertTrue(card.possibleRecurrence());
        assertTrue(card.httpConflict());
        assertEquals(CaseReport.Impact.UNKNOWN, card.impact());
        assertEquals(1, card.evidence().stream().filter(s -> s.kind() == DELAY_REPORTED).count());
        assertTrue(card.evidence().stream().allMatch(s -> s.scope().equals(card.scope())));
        String md = Markdown.render(cases);
        for (String expected : List.of("20 → 300 → 900", "3 → 0 → 0", "consumer group",
                "affected users", "Possible recurrence", "HTTP", "CHECK_NEEDED", "Incident Manager")) {
            assertTrue(md.contains(expected), expected);
        }
        assertFalse(md.contains(" / test / "));
        assertFalse(md.matches("(?s).*\\bP[1-4]\\b.*"));
        for (Signal s : card.evidence()) {
            assertTrue(md.contains("](#" + s.id() + ")"));
            assertTrue(md.contains("id=\"" + s.id() + "\""));
            assertTrue(md.contains(s.eventAt().toString()));
        }
    }
    @Test
    void staleLagCannotSupportACurrentTrend() {
        var input = fixture.signals().stream().filter(s -> !s.id().equals("prod-lag-2")).toList();
        var later = Clock.fixed(Instant.parse("2026-01-10T10:12:00Z"), ZoneOffset.UTC);
        var card = new Triage(later, fixture.inventory()).review(input).getFirst();
        assertTrue(card.gaps().contains("LAG stale"));
        assertFalse(card.stalled());
        assertEquals(CaseReport.Status.CHECK_NEEDED, card.status());
        assertTrue(card.evidence().stream().anyMatch(s -> s.kind() == DELAY_REPORTED));
    }

    @Test
    void correctionMovesOnlyTheReportEvenWhenItArrivesOutOfOrder() {
        var input = new ArrayList<>(fixture.signals());
        input.addFirst(report("reply", "thread-1", new Scope("event-worker", "test", "west")));
        var cases = triage.review(input);
        assertEquals(2, cases.size());
        var prod = cases.getFirst();
        assertTrue(prod.stalled());
        assertTrue(prod.evidence().stream().noneMatch(s -> s.kind() == DELAY_REPORTED));
        var test = cases.getLast();
        assertEquals("test", test.scope().environment());
        assertFalse(test.stalled());
        assertFalse(test.possibleRecurrence());
        assertTrue(test.evidence().stream().anyMatch(s -> s.id().equals("reply")));
    }

    @Test
    void ignoresUnrelatedTeamAndUnmappedRegion() {
        var unrelated = report("other", "thread-2", new Scope("another-service", "prod", "west"));
        var remote = report("remote", "thread-3", new Scope("event-worker", "prod", "east"));
        assertTrue(triage.review(List.of(unrelated, remote)).isEmpty());
    }

    @Test
    void stillDetectsAStallWithoutAChatReport() {
        var input = fixture.signals().stream().filter(s -> s.source() == Signal.Source.METRICS).toList();
        var cases = triage.review(input);
        assertEquals(1, cases.size());
        assertTrue(cases.getFirst().httpConflict());
        assertFalse(cases.getFirst().possibleRecurrence());
    }

    @Test
    void missingConsumersAreNotZero() {
        var input = fixture.signals().stream().filter(s -> s.kind() != CONSUMERS).toList();
        var card = triage.review(input).getFirst();
        assertFalse(card.stalled());
        assertTrue(card.gaps().contains("CONSUMERS missing in window"));
    }

    @Test
    void oneZeroSampleIsInsufficient() {
        var input = fixture.signals().stream().filter(s -> s.source() == Signal.Source.METRICS)
                .filter(s -> !s.id().endsWith("-2")).toList();
        assertTrue(triage.review(input).isEmpty());
    }

    @Test
    void laterResolutionDoesNotIndicateRecurrence() {
        var input = new ArrayList<>(fixture.signals());
        input.add(new Signal("new-resolution", Signal.Source.JIRA, clock.instant(), clock.instant(),
                new Scope("event-worker", "prod", "west"), DELAY_RESOLVED, 1, "issue", 600, null));
        assertFalse(triage.review(input).getFirst().possibleRecurrence());
    }

    @Test
    void ignoresSignalsNotYetReceived() {
        var early = Clock.fixed(Instant.parse("2026-01-10T10:08:01Z"), ZoneOffset.UTC);
        assertTrue(new Triage(early, fixture.inventory()).review(fixture.signals()).isEmpty());
    }

    @Test
    void repeatedDeliveryAndInputOrderDoNotChangeTheCard() {
        var input = new ArrayList<>(fixture.signals());
        input.addAll(fixture.signals().reversed());
        assertEquals(triage.review(fixture.signals()), triage.review(input.reversed()));
    }

    private Signal report(String id, String thread, Scope scope) {
        return new Signal(id, Signal.Source.TEAMS, clock.instant(), clock.instant(), scope,
                DELAY_REPORTED, 1, "synthetic", 360, thread);
    }
}
