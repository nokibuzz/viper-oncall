package io.github.nokibuzz.oncall.model;

import java.util.List;

public record CaseReport(Scope scope, String relevance, Impact impact, List<Signal> evidence,
                         boolean stalled, boolean httpConflict, boolean possibleRecurrence,
                         List<String> gaps, Status status, String nextCheck, String verifier) {
    public enum Impact { UNKNOWN }
    public enum Status { CHECK_NEEDED }

    public CaseReport {
        evidence = List.copyOf(evidence);
        gaps = List.copyOf(gaps);
    }
}
