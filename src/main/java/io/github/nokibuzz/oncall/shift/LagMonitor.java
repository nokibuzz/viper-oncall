package io.github.nokibuzz.oncall.shift;

import io.github.nokibuzz.oncall.model.Scope;
import java.time.Instant;
import java.util.Optional;

import static io.github.nokibuzz.oncall.shift.Shift.Kind.*;

/** One ordered series per worker and environment. Counts are per minute. */
final class LagMonitor {
    record Sample(Instant at, int pending, int processed) {
        Sample {
            if (pending < 0 || processed < 0) throw new IllegalArgumentException("Negative count");
        }
    }

    private final Scope scope;
    private final String caseId;
    private Sample first, previous;
    private boolean stalled;

    LagMonitor(Scope scope, String caseId) {
        this.scope = scope;
        this.caseId = caseId;
    }

    Optional<Shift.Event> sample(Sample current) {
        if (previous != null && !current.at.isAfter(previous.at)) return Optional.empty();
        if (previous != null && !previous.at.plusSeconds(60).equals(current.at)) first = previous = null;
        Shift.Event event = null;
        if (first != null) {
            boolean growing = first.pending < previous.pending && previous.pending < current.pending;
            boolean falling = first.pending > previous.pending && previous.pending > current.pending;
            boolean stopped = growing && previous.processed == 0 && current.processed == 0;
            boolean resumed = falling && previous.processed > 0 && current.processed > 0;
            if ((!stalled && stopped) || (stalled && resumed)) {
                stalled = stopped;
                String detail = "%s · %d → %d → %d pending · %d → %d processed/min".formatted(
                        stopped ? "Processing lag rising" : "Processing resumed", first.pending,
                        previous.pending, current.pending, previous.processed, current.processed);
                event = new Shift.Event(caseId + "-" + current.at.getEpochSecond(), current.at, scope, caseId,
                        stopped ? DELAY : RECOVERED, "Worker metrics · " + first.at + " to " + current.at, detail);
            }
        }
        first = previous;
        previous = current;
        return Optional.ofNullable(event);
    }
}
