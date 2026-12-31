package io.github.nokibuzz.oncall.shift;

import io.github.nokibuzz.oncall.model.Scope;
import org.junit.jupiter.api.Test;

import java.time.Instant;

import static org.junit.jupiter.api.Assertions.*;

class LagMonitorTest {
    private final LagMonitor monitor = new LagMonitor(new Scope("worker", "prod", "west"), "A");

    private LagMonitor.Sample point(int minute, int pending, int processed) {
        return new LagMonitor.Sample(Instant.EPOCH.plusSeconds(minute * 60L), pending, processed);
    }

    @Test void oneNotificationUntilBothThroughputAndBacklogRecover() {
        assertTrue(monitor.sample(point(0, 10, 50)).isEmpty());
        assertTrue(monitor.sample(point(1, 20, 0)).isEmpty());
        assertEquals(Shift.Kind.DELAY, monitor.sample(point(2, 40, 0)).orElseThrow().kind());
        assertTrue(monitor.sample(point(2, 40, 0)).isEmpty());
        assertTrue(monitor.sample(point(3, 60, 0)).isEmpty());
        assertTrue(monitor.sample(point(4, 50, 0)).isEmpty());
        assertTrue(monitor.sample(point(5, 30, 20)).isEmpty());
        assertEquals(Shift.Kind.RECOVERED, monitor.sample(point(6, 10, 20)).orElseThrow().kind());
    }

    @Test void gapsAndOneOffDropsCannotEstablishAStall() {
        monitor.sample(point(0, 1, 1));
        monitor.sample(point(1, 2, 0));
        assertTrue(monitor.sample(point(3, 4, 0)).isEmpty());
        assertTrue(monitor.sample(point(4, 8, 0)).isEmpty());
        assertTrue(monitor.sample(point(5, 10, 1)).isEmpty());
    }

    @Test void warningsReachTheDeskAndRecoveryStillRequiresImpactConfirmation() {
        var replay = new ShiftReplay();
        var card = replay.view().board().cases().stream().filter(c -> c.id().equals("IM-44")).findFirst().orElseThrow();
        assertTrue(card.conflict());
        assertTrue(card.nextCheck().contains("downstream"));
        assertTrue(replay.view().board().daily().contains("20 → 130 → 420"));
        replay.update("case/IM-44/INCIDENT", 0);
        for (int i = 1; i <= 6; i++) replay.update("step", i);
        var board = replay.view().board();
        var updated = board.cases().stream().filter(c -> c.id().equals("IM-44")).findFirst().orElseThrow();
        assertEquals(Shift.Kind.RECOVERED, updated.latest().kind());
        assertFalse(updated.actions().contains("RESOLVE"));
        assertTrue(board.notices().stream().noneMatch(n -> n.id().equals(card.latest().id())));
    }
}
