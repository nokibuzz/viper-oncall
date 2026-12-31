package io.github.nokibuzz.oncall.triage;

import io.github.nokibuzz.oncall.model.CaseReport;
import io.github.nokibuzz.oncall.model.Scope;
import io.github.nokibuzz.oncall.model.Signal;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.*;

import static io.github.nokibuzz.oncall.model.Signal.Kind.*;

public final class Triage {
    private static final Duration WINDOW = Duration.ofMinutes(15);
    private static final Comparator<Signal> ORDER = Comparator.comparing(Signal::eventAt)
            .thenComparing(Signal::receivedAt).thenComparing(Signal::id);
    private final Clock clock;
    private final List<Scope> inventory;

    public Triage(Clock clock, List<Scope> inventory) {
        this.clock = clock;
        this.inventory = inventory.stream().distinct().toList();
    }

    public List<CaseReport> review(List<Signal> input) {
        Instant now = clock.instant();
        // Apply corrections before routing. A reply can move a report across scopes.
        Map<String, Signal> current = new LinkedHashMap<>();
        input.stream().filter(s -> !s.receivedAt().isAfter(now)).sorted(ORDER).forEach(s -> {
            String key = s.kind() == DELAY_REPORTED ? s.thread() : s.id();
            current.put(s.source() + "/" + key, s);
        });
        var events = current.values().stream().sorted(ORDER).toList();
        var cases = new ArrayList<CaseReport>();
        for (Scope scope : inventory) {
            var local = events.stream().filter(s -> scope.equals(s.scope())).toList();
            assess(scope, local, now).ifPresent(cases::add);
        }
        return List.copyOf(cases);
    }

    private Optional<CaseReport> assess(Scope scope, List<Signal> local, Instant now) {
        var gaps = new ArrayList<String>();
        var evidence = new ArrayList<Signal>();
        var metrics = new EnumMap<Signal.Kind, List<Signal>>(Signal.Kind.class);
        for (var kind : List.of(CONSUMERS, LAG, HTTP_UP)) {
            var series = local.stream().filter(s -> s.kind() == kind)
                    .filter(s -> !s.eventAt().isBefore(now.minus(WINDOW))).toList();
            if (series.isEmpty() || !series.getLast().freshAt(now)) {
                gaps.add(kind + (series.isEmpty() ? " missing in window" : " stale"));
                metrics.put(kind, List.of());
            } else {
                metrics.put(kind, series);
                evidence.addAll(series);
            }
        }
        var reports = local.stream().filter(s -> s.kind() == DELAY_REPORTED).toList();
        evidence.addAll(reports);
        if (reports.stream().anyMatch(s -> !s.freshAt(now))) gaps.add("Delay report needs reconfirmation");

        var lag = metrics.get(LAG);
        var consumers = metrics.get(CONSUMERS);
        boolean stalled = stalled(lag, consumers);
        if (!stalled && reports.isEmpty()) return Optional.empty();
        if (lag.size() < 2 || consumers.size() < 2) gaps.add("Insufficient samples for comparison");

        var http = metrics.get(HTTP_UP);
        boolean conflict = !http.isEmpty() && http.getLast().value() == 1 &&
                (!reports.isEmpty() || http.getLast().eventAt().equals(lag.getLast().eventAt()));
        Optional<Signal> resolved = local.stream().filter(s -> s.kind() == DELAY_RESOLVED)
                .max(ORDER);
        resolved.ifPresent(evidence::add);
        boolean recurrence = resolved.filter(s -> s.freshAt(now)).map(issue ->
                reports.stream().anyMatch(r -> r.freshAt(now) && r.eventAt().isAfter(issue.eventAt()))
                || stalled && lag.getLast().eventAt().isAfter(issue.eventAt())).orElse(false);
        if (resolved.isPresent() && !resolved.get().freshAt(now)) gaps.add("Issue status stale");

        evidence.sort(ORDER);
        return Optional.of(new CaseReport(scope, "Direct match in watched inventory",
                CaseReport.Impact.UNKNOWN, evidence, stalled, conflict, recurrence, gaps,
                CaseReport.Status.CHECK_NEEDED,
                "Verify the consumer group, message flow and number of affected users.",
                "Incident Manager"));
    }

    private static boolean stalled(List<Signal> lag, List<Signal> consumers) {
        if (lag.size() < 2 || consumers.size() < 2) return false;
        var previous = lag.get(lag.size() - 2);
        var latest = lag.getLast();
        var before = consumers.get(consumers.size() - 2);
        var after = consumers.getLast();
        return before.value() == 0 && after.value() == 0 && latest.value() > previous.value()
                && previous.eventAt().isBefore(latest.eventAt())
                && previous.eventAt().equals(before.eventAt()) && latest.eventAt().equals(after.eventAt());
    }
}
