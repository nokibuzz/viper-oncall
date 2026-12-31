package io.github.nokibuzz.oncall.imports;

import io.github.nokibuzz.oncall.model.Scope;
import io.github.nokibuzz.oncall.shift.Shift;

import java.io.IOException;
import java.time.Instant;
import java.util.*;
import java.util.function.Function;
import java.util.stream.Collectors;

import static io.github.nokibuzz.oncall.imports.MaskedReplay.*;

public final class PilotReview {
    record Reference(String articleId, int revision, int paragraph) {}
    record CaseLabel(String caseId, String evidenceId, String classification,
                     boolean conflict, String userImpact, Reference reference) {}
    record CoverageLabel(Scope scope, String state) {}
    record Checkpoint(Instant asOf, List<String> acceptedEvidence, int duplicates, int deferred,
                      List<Issue> issues, List<CaseLabel> cases, List<CoverageLabel> coverage) {}
    record Expectations(int version, List<Checkpoint> checkpoints) {
        Expectations {
            if (version != 1 || checkpoints == null || checkpoints.isEmpty())
                throw new IllegalArgumentException("Expected at least one version 1 checkpoint");
            Instant previous = null;
            for (var checkpoint : checkpoints) {
                if (checkpoint.asOf == null || (previous != null && !checkpoint.asOf.isAfter(previous)))
                    throw new IllegalArgumentException("Checkpoints must be chronological");
                previous = checkpoint.asOf;
            }
        }
    }
    record Difference(String field, Object expected, Object actual) {}
    record Result(Instant asOf, boolean passed, List<Difference> differences, Report replay) {}
    record Review(int passed, int total, List<Result> checkpoints) {}

    private PilotReview() {}

    static Review compare(Bundle bundle, Expectations expectations) throws IOException {
        List<Result> results = new ArrayList<>();
        int passed = 0;
        for (var expected : expectations.checkpoints) {
            var report = replay(new Bundle(bundle.version(), expected.asOf, bundle.mappings(), bundle.observations()));
            var differences = differences(expected, report);
            if (differences.isEmpty()) passed++;
            results.add(new Result(expected.asOf, differences.isEmpty(), differences, report));
        }
        return new Review(passed, results.size(), List.copyOf(results));
    }

    private static List<Difference> differences(Checkpoint expected, Report report) {
        var differences = new ArrayList<Difference>();
        compareByKey(differences, "evidence", expected.acceptedEvidence,
                report.evidence().stream().map(Evidence::eventId).toList(), Function.identity());
        check(differences, "duplicates", expected.duplicates, report.duplicates());
        check(differences, "deferred", expected.deferred, report.deferred());
        compareByKey(differences, "issue", expected.issues, report.issues(), issue -> Integer.toString(issue.row()));
        Map<String, Shift.Card> cards = report.board().cases().stream()
                .collect(Collectors.toMap(Shift.Card::id, Function.identity()));
        List<CaseLabel> cases = report.caseReviews().stream().map(review -> {
            var card = cards.get(review.caseId());
            var citation = review.trainingReference();
            var reference = citation == null ? null :
                    new Reference(citation.articleId(), citation.revision(), citation.paragraph());
            return new CaseLabel(card.id(), review.evidenceId(), card.classification(),
                    card.conflict(), review.userImpact(), reference);
        }).toList();
        compareByKey(differences, "case", expected.cases, cases, CaseLabel::caseId);
        List<CoverageLabel> coverage = report.board().coverage().stream()
                .map(reading -> new CoverageLabel(reading.scope(), reading.state())).toList();
        compareByKey(differences, "coverage", expected.coverage, coverage, item ->
                String.join(":", item.scope.service(), item.scope.environment(), item.scope.region()));
        return List.copyOf(differences);
    }

    private static <T> void compareByKey(List<Difference> differences, String field,
                                         List<T> expected, List<T> actual, Function<T, String> key) {
        Map<String, T> expectedByKey = expected.stream().collect(Collectors.toMap(key, Function.identity()));
        Map<String, T> actualByKey = actual.stream().collect(Collectors.toMap(key, Function.identity()));
        var keys = new TreeSet<>(expectedByKey.keySet());
        keys.addAll(actualByKey.keySet());
        for (String id : keys) check(differences, field + "/" + id, expectedByKey.get(id), actualByKey.get(id));
    }

    private static void check(List<Difference> differences, String field, Object expected, Object actual) {
        if (!Objects.equals(expected, actual)) differences.add(new Difference(field, expected, actual));
    }

    public static void main(String[] args) {
        try {
            Review review;
            if (Arrays.equals(args, new String[]{"--example"})) {
                try (var bundle = PilotReview.class.getResourceAsStream("/masked-replay-example.json");
                     var labels = PilotReview.class.getResourceAsStream("/pilot-expectations-example.json")) {
                    review = compare(read(bundle), read(labels, Expectations.class));
                }
            } else if (args.length == 2) {
                try (var bundle = openExternal(args[0]); var labels = openExternal(args[1])) {
                    review = compare(read(bundle), read(labels, Expectations.class));
                }
            } else {
                System.err.println("Usage: scripts/oncall pilot <bundle.json expectations.json | --example> [-o]");
                System.exit(2);
                return;
            }
            System.out.println(JSON.writerWithDefaultPrettyPrinter().writeValueAsString(review));
            if (review.passed != review.total) System.exit(1);
        } catch (IOException | RuntimeException failure) {
            System.err.println("Pilot failed. Check both external paths and the version 1 input formats.");
            System.exit(2);
        }
    }
}
