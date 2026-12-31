package io.github.nokibuzz.oncall.shift;

import io.github.nokibuzz.oncall.model.Scope;

import java.time.Duration;
import java.time.Instant;
import java.util.*;

import static io.github.nokibuzz.oncall.shift.Shift.Kind.*;

public final class Shift {
    public enum Kind { GREEN, DELAY, REPORT, CRITICAL, ALERT, RECOVERED, IMPACT_ENDED, WORK_ACCEPTED, EXTERNAL_TASK }
    public record Event(String id, Instant at, Scope scope, String caseId, Kind kind, String source, String detail) {}
    public record Notice(String id, String caseId, boolean urgent, String text) {}
    public record Coverage(Scope scope, String state, Instant lastRead, String evidence) {}
    public record Entry(Instant at, String source, String text, String reference) {}
    public record Card(String id, Scope scope, String title, String classification, String owner,
                       boolean urgent, boolean conflict, boolean needsReply, String outcome,
                       String nextCheck, String draft, Event latest, List<Entry> history, List<String> actions) {}
    public record Board(Instant now, List<Card> cases, List<Coverage> coverage, List<Notice> notices, String daily) {}

    private final List<Scope> inventory;
    private final String handoffContext;
    private final Map<Scope, Event> readings = new HashMap<>();
    private final Map<String, Incident> cases = new LinkedHashMap<>();
    private final Map<String, Event> received = new HashMap<>();
    private final List<Notice> notices = new ArrayList<>();
    private final Set<String> seen = new HashSet<>();
    private final List<Event> backlog = new ArrayList<>();

    public Shift(List<Scope> inventory) {
        this(inventory, "synthetic");
    }

    public Shift(List<Scope> inventory, String handoffContext) {
        this.handoffContext = handoffContext;
        this.inventory = inventory.stream().distinct().toList();
    }

    // This projection consumes normalized observations in replay order.
    public void accept(Event e) {
        if (!inventory.contains(e.scope())) throw new IllegalArgumentException("Unknown scope");
        Event previous = received.get(e.id());
        if (previous != null) {
            if (!previous.equals(e)) throw new IllegalArgumentException("Conflicting event ID");
            return;
        }
        if (e.kind() == GREEN) {
            readings.put(e.scope(), e);
        } else if (e.kind() == EXTERNAL_TASK) {
            backlog.add(e);
            notices.add(new Notice(e.id(), "", false, "Review external backlog item · " + e.detail()));
        } else {
            if (e.caseId() == null || e.caseId().isBlank()) throw new IllegalArgumentException("Missing case");
            var incident = cases.get(e.caseId());
            if (incident == null) {
                if (e.kind() != DELAY && e.kind() != REPORT && e.kind() != ALERT && e.kind() != CRITICAL)
                    throw new IllegalArgumentException("No open case");
                incident = new Incident(e);
                cases.put(e.caseId(), incident);
            }
            if (!incident.scope.equals(e.scope())) throw new IllegalArgumentException("Scope mismatch");
            String notice = incident.observe(e);
            // A newer observation supersedes the previous urgent prompt. The timeline keeps both.
            notices.removeIf(n -> n.caseId().equals(e.caseId()) && n.urgent() && !cases.get(e.caseId()).currentUrgency(n.id()));
            if (e.kind() == RECOVERED)
                notices.removeIf(n -> n.caseId().equals(e.caseId()) && received.get(n.id()).kind() == DELAY);
            notices.add(new Notice(e.id(), e.caseId(), e.kind() == CRITICAL, notice + " · " + scopeLabel(e)));
        }
        received.put(e.id(), e);
    }

    private String scopeLabel(Event e) {
        return e.scope().service() + " / " + e.scope().environment();
    }

    public void act(String id, String action, Instant now) {
        var incident = cases.get(id);
        if (incident == null) throw new IllegalArgumentException("Unknown case");
        incident.act(action, now);
    }

    public void seen(String noticeId) {
        seen.add(noticeId);
    }

    private boolean fresh(Event e, Instant now) {
        return e != null && !e.at().isBefore(now.minus(Duration.ofMinutes(10)));
    }

    public Board view(Instant now) {
        var pending = new ArrayList<>(notices.reversed());
        var coverage = new ArrayList<Coverage>();
        var cards = cases.values().stream()
                .map(c -> c.card(fresh(readings.get(c.scope), now) ? readings.get(c.scope) : null))
                .sorted(Comparator.comparing(Card::urgent).reversed()
                        .thenComparing(c -> c.outcome() != null)
                        .thenComparing(c -> c.history().getLast().at(), Comparator.reverseOrder()))
                .toList();
        for (int i = 0; i < inventory.size(); i++) {
            var scope = inventory.get(i);
            Event reading = readings.get(scope);
            boolean gap = !fresh(reading, now);
            var active = cards.stream().filter(c -> c.scope().equals(scope) && c.outcome() == null).toList();
            String state = gap ? "Unknown" : active.stream().anyMatch(Card::urgent) ? "Worsening"
                    : !active.isEmpty() ? "Review" : "Green check";
            coverage.add(new Coverage(scope, state, reading == null ? null : reading.at(),
                    reading == null ? null : reading.id()));
            if (gap) pending.add(new Notice("gap-" + i + "-" +
                    (reading == null ? "missing" : reading.id()), "", false,
                    scope.service() + " / " + scope.environment() + " / " + scope.region()
                            + (reading == null ? " · No dashboard reading" : " · Stale dashboard reading")));
        }
        var unread = pending.stream().filter(n -> !seen.contains(n.id()))
                .sorted(Comparator.comparing(Notice::urgent).reversed()).toList();
        return new Board(now, cards, List.copyOf(coverage), unread, handoff(cards, coverage, now));
    }

    private String handoff(List<Card> cards, List<Coverage> coverage, Instant now) {
        var out = new StringBuilder("# Shift handoff · " + handoffContext + " · " + now + "\n\n");
        for (Card c : cards) {
            out.append("## %s · %s / %s / %s · %s%n".formatted(c.id(), c.scope().service(),
                    c.scope().environment(), c.scope().region(), c.title()));
            out.append("- ").append(c.outcome() == null ? c.classification() : c.outcome());
            if (c.urgent()) out.append(" · Possible P1, immediate review");
            if (c.needsReply()) out.append(" · Reporter awaiting reply");
            out.append(" · Owner ").append(c.owner() == null ? "unassigned" : c.owner()).append("\n");
            out.append("- ").append(c.nextCheck()).append("\n");
            for (Entry entry : c.history()) out.append("- %s · %s · %s%n".formatted(
                    entry.at(), entry.source(), entry.text()));
            out.append("\n");
        }
        out.append("## Monitoring gaps\n");
        coverage.stream().filter(c -> c.state().equals("Unknown")).forEach(c -> out
                .append("- %s / %s / %s · last read %s%n".formatted(c.scope().service(),
                        c.scope().environment(), c.scope().region(), c.lastRead() == null ? "never" : c.lastRead())));
        out.append("\n## External backlog for manager review\n");
        for (Event e : backlog) out.append("- %s · %s · %s%n".formatted(e.at(), e.source(), e.detail()));
        return out.toString();
    }
}
