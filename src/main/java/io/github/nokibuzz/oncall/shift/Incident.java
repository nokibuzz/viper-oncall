package io.github.nokibuzz.oncall.shift;

import io.github.nokibuzz.oncall.model.Scope;
import io.github.nokibuzz.oncall.shift.Shift.*;

import java.time.Instant;
import java.util.*;

import static io.github.nokibuzz.oncall.shift.Shift.Kind.*;

final class Incident {
    final Scope scope;
    private final String id;
    private final String title;
    private Event latest;
    private final List<Entry> history = new ArrayList<>();
    private String classification = "CHECK_NEEDED";
    private String owner;
    private boolean needsReply, urgent, recovery, impactEnded, escalated, reported, delay;
    private String acceptedWork, outcome, activeUrgency;

    Incident(Event first) {
        id = first.caseId();
        scope = first.scope();
        title = first.detail();
    }

    String observe(Event e) {
        boolean recurrence = outcome != null;
        if (recurrence && e.kind() != DELAY && e.kind() != REPORT && e.kind() != CRITICAL && e.kind() != ALERT)
            throw new IllegalArgumentException("Case already completed");
        latest = e;
        history.add(new Entry(e.at(), e.source(), e.detail(), e.id()));
        if (recurrence) {
            outcome = owner = null;
            classification = "CHECK_NEEDED";
            urgent = reported = escalated = false;
            activeUrgency = null;
        }
        if (e.kind() == DELAY || e.kind() == REPORT || e.kind() == CRITICAL || e.kind() == ALERT) {
            recovery = impactEnded = false;
            acceptedWork = null;
        }
        String message = switch (e.kind()) {
            case DELAY -> {
                delay = true;
                yield "Processing lag rising · check worker throughput";
            }
            case REPORT -> {
                needsReply = reported = true;
                yield "New report · check impact and reply";
            }
            case CRITICAL -> {
                needsReply = reported = urgent = true;
                activeUrgency = e.id();
                escalated = false;
                yield "Possible P1 · review impact and escalation now";
            }
            case ALERT -> "Alert · check ticket, ownership and impact";
            case RECOVERED -> {
                recovery = true;
                delay = false;
                yield "Recovery evidence received · verify impact";
            }
            case IMPACT_ENDED -> {
                impactEnded = true;
                urgent = false;
                activeUrgency = null;
                yield "Impact ended · review recovery evidence";
            }
            case WORK_ACCEPTED -> {
                acceptedWork = e.detail();
                yield "Development accepted linked work · review handoff";
            }
            default -> throw new IllegalArgumentException("Unexpected signal");
        };
        return (recurrence ? "Possible recurrence · " : "") + message;
    }

    boolean currentUrgency(String eventId) {
        return eventId.equals(activeUrgency);
    }

    private List<String> actions() {
        var options = new ArrayList<String>();
        if (needsReply) options.add("REPLY");
        if (outcome != null) return List.copyOf(options);
        if (!escalated) options.add("ESCALATE");
        if (classification.equals("CHECK_NEEDED")) options.addAll(List.of("INCIDENT", "BUG", "PLANNED", "OTHER"));
        if (classification.equals("INCIDENT") && owner == null) options.add("ASSIGN");
        if (recovery && impactEnded && classification.equals("INCIDENT")) options.add("RESOLVE");
        if (acceptedWork != null && Set.of("INCIDENT", "BUG").contains(classification)) options.add("HANDOFF");
        return List.copyOf(options);
    }

    void act(String action, Instant now) {
        if (!actions().contains(action)) throw new IllegalArgumentException("Action unavailable");
        String text = switch (action) {
            case "REPLY" -> {
                needsReply = false;
                yield "Reporter acknowledgement recorded";
            }
            case "ESCALATE" -> {
                escalated = true;
                yield "Escalation review recorded";
            }
            case "ASSIGN" -> {
                owner = "On-duty engineer";
                yield "Owner confirmed · " + owner;
            }
            case "RESOLVE" -> outcome = "Recovery and end of impact verified";
            case "HANDOFF" -> outcome = "Development handoff · " + acceptedWork;
            default -> {
                classification = action;
                yield "Classification confirmed · " + action;
            }
        };
        history.add(new Entry(now, "IM · simulation", text, "decision-" + history.size()));
    }

    Card card(Event green) {
        boolean conflict = green != null && (reported || delay) && !impactEnded && outcome == null;
        String check;
        if (urgent && outcome != null) check = "IM · Reassess ongoing impact now despite the development handoff.";
        else if (outcome != null) check = "Review follow-up work and monitoring gaps.";
        else if (urgent && !escalated) check = "IM · Review possible P1 now. Confirm scope and involve the response team.";
        else if (recovery && impactEnded) check = "IM · Verify both recovery and end of user impact before closing.";
        else if (recovery) check = "IM · Confirm with affected users that impact has ended.";
        else if (impactEnded) check = "Owner · Verify end-to-end service recovery.";
        else if (acceptedWork != null) check = "IM · Verify the linked work and accepting team before handoff.";
        else if (classification.equals("PLANNED")) check = "IM · Confirm the change window and expected user impact.";
        else if (classification.equals("OTHER")) check = "IM · Verify the dependency and receiving team.";
        else if (delay) check = "Owner · Compare input and completion rates. Check worker availability and downstream errors. "
                + "If a dependency is blocking progress, coordinate restoration with its owner. "
                + "Verify resumed processing and falling backlog, then confirm user impact.";
        else if (conflict) check = "Check the environment, affected users and whether requests reached the service.";
        else if (reported) check = "Confirm environment, impact, workaround and supporting evidence.";
        else check = "Check ticket visibility, duplicate reports, ownership and current user impact.";
        var timeline = new ArrayList<>(history);
        if (green != null) timeline.add(new Entry(green.at(), green.source(), green.detail(), green.id()));
        timeline.sort(Comparator.comparing(Entry::at));
        String draft = needsReply ? "Thanks for reporting this. We are checking " + scope.service()
                + ". Please confirm the environment, when this started, how many people are affected "
                + "and whether a workaround is available. We will update you when we have verified the impact." : null;
        if (needsReply && recovery) draft = impactEnded
                ? "Service checks passed and users reported restored access. Please let us know if the problem returns."
                : "A service check has passed. Could you confirm whether the original operation now works for you?";
        if (needsReply && outcome != null && acceptedWork != null)
            draft = "The development team accepted the follow-up work. We will share the next verified update.";
        return new Card(id, scope, title, classification, owner, urgent, conflict, needsReply,
                outcome, check, draft, latest, List.copyOf(timeline), actions());
    }
}
