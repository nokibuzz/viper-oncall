package io.github.nokibuzz.oncall.model;

import java.time.Instant;
import java.util.Objects;

public record Signal(String id, Source source, Instant eventAt, Instant receivedAt,
                     Scope scope, Kind kind, long value, String reference,
                     long freshForSeconds, String thread) {
    public enum Source { METRICS, TEAMS, JIRA }

    public enum Kind {
        CONSUMERS(Source.METRICS, "consumers"),
        LAG(Source.METRICS, "messages"),
        HTTP_UP(Source.METRICS, "boolean"),
        DELAY_REPORTED(Source.TEAMS, "report"),
        DELAY_RESOLVED(Source.JIRA, "issue");

        final Source source;
        final String unit;

        Kind(Source source, String unit) {
            this.source = source;
            this.unit = unit;
        }
    }

    public Signal {
        Objects.requireNonNull(scope);
        if (!id.matches("[a-z0-9_-]{1,80}") || kind.source != source ||
                receivedAt.isBefore(eventAt) || freshForSeconds <= 0 || value < 0 ||
                (kind == Kind.HTTP_UP && value > 1) ||
                (source != Source.METRICS && value != 1) ||
                (source == Source.TEAMS && (thread == null || thread.isBlank())) ||
                reference == null || reference.isBlank()) {
            throw new IllegalArgumentException("Invalid signal");
        }
    }

    public String unit() {
        return kind.unit;
    }

    public boolean freshAt(Instant now) {
        return !eventAt.plusSeconds(freshForSeconds).isBefore(now);
    }
}
