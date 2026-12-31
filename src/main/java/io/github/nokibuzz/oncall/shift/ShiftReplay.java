package io.github.nokibuzz.oncall.shift;

import io.github.nokibuzz.oncall.model.Scope;
import io.github.nokibuzz.oncall.shift.Shift.*;

import java.time.Instant;
import java.util.List;

import static io.github.nokibuzz.oncall.shift.Shift.Kind.*;

final class ShiftReplay {
    private static final Scope WORKER = new Scope("sync-worker", "prod", "west");
    private static final Scope PORTAL = new Scope("access-portal", "prod", "west");
    private static final Scope SEARCH = new Scope("search", "test", "west");
    private static final Scope BILLING = new Scope("billing", "prod", "east");
    private static final Scope JOBS = new Scope("exports", "test", "east");
    private static final Instant START = Instant.parse("2026-01-10T10:00:00Z");

    private final List<Event> events = List.of(
            event(0, PORTAL, null, GREEN, "Dashboard", "HTTP checks pass across all instances"),
            event(1, BILLING, null, GREEN, "Dashboard", "No elevated error rate"),
            event(2, SEARCH, null, GREEN, "Dashboard", "Search endpoints responding"),
            event(3, SEARCH, "IM-41", ALERT, "Alerts", "Slow results in the test environment"),
            event(4, PORTAL, "IM-42", REPORT, "Support", "Users cannot sign in"),
            event(5, BILLING, "IM-43", CRITICAL, "Support", "Checkout unavailable, no workaround reported"),
            event(6, PORTAL, "IM-42", CRITICAL, "Support", "Additional users blocked across multiple sites"),
            event(7, SEARCH, "IM-41", WORK_ACCEPTED, "Issue tracker", "TASK-27 accepted by development"),
            event(8, JOBS, null, EXTERNAL_TASK, "Issue tracker", "TASK-30 · investigate missing export telemetry"),
            event(9, PORTAL, "IM-42", RECOVERED, "Service check", "End-to-end sign-in probe passed"),
            event(10, PORTAL, "IM-42", IMPACT_ENDED, "Support", "Affected users confirm access restored"),
            event(11, BILLING, "IM-43", RECOVERED, "Service check", "Checkout probe passed"),
            event(12, BILLING, "IM-43", IMPACT_ENDED, "Support", "Affected customers confirm checkout works"),
            event(13, PORTAL, "IM-42", REPORT, "Support", "Sign-in failure reported again")
    );

    private static Event event(int minute, Scope scope, String id, Kind kind, String source, String detail) {
        return new Event("obs-" + minute, START.plusSeconds(60L * minute), scope, id, kind, source, detail);
    }

    record View(int revision, int remaining, Board board) {}
    private int index, revision;
    private Shift shift;
    private LagMonitor monitor;

    private void advance() {
        Event event = events.get(index);
        shift.accept(event);
        int pending = switch (index) {
            case 0, 1, 2 -> 20;
            case 3 -> 130;
            case 4, 5, 6, 7, 8 -> 420;
            case 9 -> 200;
            default -> 15;
        };
        int processed = index >= 3 && index <= 8 ? 0 : 250;
        monitor.sample(new LagMonitor.Sample(event.at(), pending, processed)).ifPresent(shift::accept);
        index++;
    }

    ShiftReplay() {
        reset();
    }

    private void reset() {
        shift = new Shift(List.of(PORTAL, SEARCH, BILLING, JOBS, WORKER));
        monitor = new LagMonitor(WORKER, "IM-44");
        shift.accept(new Event("http-worker", START.plusSeconds(120), WORKER, null,
                GREEN, "Dashboard", "HTTP probe passes"));
        index = 0;
        while (index < 5) advance();
    }

    private Instant now() {
        return events.get(index - 1).at();
    }

    View view() {
        return new View(revision, events.size() - index, shift.view(now()));
    }

    void update(String command, int expected) {
        if (revision != expected) throw new IllegalArgumentException("Outdated view");
        String[] parts = command.split("/");
        switch (parts[0]) {
            case "reset" -> reset();
            case "step" -> {
                if (index >= events.size()) throw new IllegalArgumentException("End of replay");
                advance();
            }
            case "seen" -> {
                if (parts.length != 2 || view().board().notices().stream().noneMatch(n -> n.id().equals(parts[1])))
                    throw new IllegalArgumentException("Unknown notice");
                shift.seen(parts[1]);
            }
            case "case" -> {
                if (parts.length != 3) throw new IllegalArgumentException("Invalid command");
                shift.act(parts[1], parts[2], now());
            }
            default -> throw new IllegalArgumentException("Unknown command");
        }
        revision++;
    }
}
