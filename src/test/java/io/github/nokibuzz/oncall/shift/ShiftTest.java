package io.github.nokibuzz.oncall.shift;

import io.github.nokibuzz.oncall.model.Scope;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static io.github.nokibuzz.oncall.shift.Shift.Kind.*;

class ShiftTest {
    final Instant now = Instant.parse("2026-01-10T09:10:00Z");
    final Scope prod = new Scope("portal", "prod", "west");
    final Scope test = new Scope("portal", "test", "west");
    final Shift shift = new Shift(List.of(prod, test));

    private Shift.Event event(String id, Shift.Kind kind) {
        return new Shift.Event(id, now, prod, kind == GREEN ? null : "C1", kind, "Example", "Observation");
    }

    @Test void greenDashboardCannotSuppressAReportAndSeeingItIsNotAnAcknowledgement() {
        shift.accept(event("1", GREEN));
        shift.accept(event("2", REPORT));
        shift.accept(event("2", REPORT));
        var board = shift.view(now);
        assertEquals(1, board.cases().size());
        var item = board.cases().getFirst();
        assertTrue(item.conflict());
        assertTrue(item.needsReply());
        assertTrue(item.draft().contains("environment"));
        assertEquals(1, board.notices().stream().filter(n -> n.caseId().equals("C1")).count());
        shift.seen("2");
        assertTrue(shift.view(now).cases().getFirst().needsReply());
        shift.act("C1", "REPLY", now);
        assertFalse(shift.view(now).cases().getFirst().needsReply());
    }

    @Test void escalatesVisibilityDuringAnInvestigationWithoutAutoAssigning() {
        shift.accept(event("1", REPORT));
        assertThrows(IllegalArgumentException.class, () -> shift.act("C1", "ASSIGN", now));
        shift.act("C1", "INCIDENT", now);
        shift.act("C1", "ASSIGN", now);
        assertThrows(IllegalArgumentException.class, () -> shift.act("C1", "ASSIGN", now));
        shift.accept(new Shift.Event("2", now, test, "C2", CRITICAL, "Support", "Access lost"));
        var board = shift.view(now);
        assertEquals("C2", board.cases().getFirst().id());
        assertTrue(board.cases().getFirst().urgent());
        assertNull(board.cases().getFirst().owner());
        assertNotNull(board.cases().getLast().owner());
        assertTrue(board.notices().getFirst().urgent());
        assertTrue(board.daily().contains("C2"));
    }
    @Test void recoveryRequiresBothChecksAndAHumanAndNewReportsReopenReview() {
        shift.accept(event("1", CRITICAL));
        shift.act("C1", "INCIDENT", now);
        shift.act("C1", "ASSIGN", now);
        shift.accept(event("2", GREEN));
        assertThrows(IllegalArgumentException.class, () -> shift.act("C1", "RESOLVE", now));
        shift.accept(event("3", RECOVERED));
        assertFalse(shift.view(now).cases().getFirst().actions().contains("RESOLVE"));
        shift.accept(event("4", IMPACT_ENDED));
        assertTrue(shift.view(now).notices().stream().noneMatch(Shift.Notice::urgent));
        assertNull(shift.view(now).cases().getFirst().outcome());
        shift.act("C1", "RESOLVE", now);
        assertNotNull(shift.view(now).cases().getFirst().outcome());
        shift.accept(event("5", REPORT));
        var card = shift.view(now).cases().getFirst();
        assertNull(card.outcome());
        assertNull(card.owner());
        assertEquals("CHECK_NEEDED", card.classification());
        assertFalse(card.actions().contains("RESOLVE"));
        assertTrue(shift.view(now).notices().getFirst().text().contains("recurrence"));
    }

    @Test void developmentHandoffIsNotRecovery() {
        shift.accept(event("alert", ALERT));
        shift.act("C1", "BUG", now);
        assertThrows(IllegalArgumentException.class, () -> shift.act("C1", "HANDOFF", now));
        shift.accept(new Shift.Event("work", now, prod, "C1", WORK_ACCEPTED, "Tracker", "TASK-7"));
        shift.act("C1", "HANDOFF", now);
        var result = shift.view(now).cases().getFirst();
        assertEquals("Development handoff · TASK-7", result.outcome());
        assertFalse(result.actions().contains("RESOLVE"));
    }

    @Test void missingAndStaleReadingsRemainVisibleAfterMarkingSeen() {
        shift.accept(event("1", GREEN));
        var before = shift.view(now);
        assertEquals("Unknown", before.coverage().getLast().state());
        shift.seen(before.notices().getFirst().id());
        var after = shift.view(now.plusSeconds(601));
        assertEquals(1, after.notices().size());
        assertTrue(after.coverage().stream().allMatch(c -> c.state().equals("Unknown")));
        assertEquals(now, after.coverage().getFirst().lastRead());
        assertTrue(after.daily().contains("last read never"));
    }

    @Test void updatesDoNotCrossEnvironmentsOrSilentlyReplaceEvidence() {
        shift.accept(event("1", REPORT));
        assertThrows(IllegalArgumentException.class, () -> shift.accept(event("1", CRITICAL)));
        assertThrows(IllegalArgumentException.class, () -> shift.accept(
                new Shift.Event("2", now, test, "C1", CRITICAL, "Support", "Unrelated")));
        assertFalse(shift.view(now).cases().getFirst().urgent());
    }

    @Test void replayRejectsStaleClicksAndIncludesExternalTasksInHandoff() {
        var replay = new ShiftReplay();
        replay.update("step", 0);
        assertThrows(IllegalArgumentException.class, () -> replay.update("case/IM-42/REPLY", 0));
        while (replay.view().remaining() > 0) replay.update("step", replay.view().revision());
        assertTrue(replay.view().board().daily().contains("TASK-30"));
        assertThrows(IllegalArgumentException.class, () -> replay.update("step", replay.view().revision()));
        replay.update("reset", replay.view().revision());
        assertFalse(replay.view().board().daily().contains("TASK-30"));
    }
}
