package io.github.nokibuzz.oncall.imports;

import io.github.nokibuzz.oncall.knowledge.KnowledgeBase;
import io.github.nokibuzz.oncall.model.Scope;
import io.github.nokibuzz.oncall.shift.Shift;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.*;

public final class MaskedReplay {
    private static final int MAX_BYTES = 2_000_000;
    static final JsonMapper JSON = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .enable(DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .enable(tools.jackson.databind.cfg.EnumFeature.FAIL_ON_NUMBERS_FOR_ENUMS)
            .build();

    record Origin(String source, Scope scope) {
        Origin {
            identifier(source);
            Objects.requireNonNull(scope);
        }
    }
    record Mapping(Origin from, Scope to) {
        Mapping {
            Objects.requireNonNull(from);
            Objects.requireNonNull(to);
        }
    }
    enum Signal {
        TICKET(Shift.Kind.REPORT, "Ticket reports"),
        CRITICAL_TICKET(Shift.Kind.CRITICAL, "Ticket flagged for urgent human review reports"),
        ALERT(Shift.Kind.ALERT, "Masked alert reports"),
        GREEN_CHECK(Shift.Kind.GREEN, "Health check passed");

        final Shift.Kind kind;
        final String label;

        Signal(Shift.Kind kind, String label) {
            this.kind = kind;
            this.label = label;
        }
    }
    enum Symptom {
        DELAY("processing delay"), ACCESS("access trouble"), ERRORS("increased errors"), OTHER("an issue");

        final String label;
        Symptom(String label) { this.label = label; }
    }
    record Observation(String id, Origin origin, String reference, String caseKey, Signal signal,
                       Symptom symptom, Instant occurredAt, Instant receivedAt) {
        Observation {
            identifier(id);
            identifier(reference);
            Objects.requireNonNull(origin);
            Objects.requireNonNull(signal);
            Objects.requireNonNull(occurredAt);
            Objects.requireNonNull(receivedAt);
            if (receivedAt.isBefore(occurredAt)) throw new IllegalArgumentException();
            if (signal == Signal.GREEN_CHECK) {
                if (caseKey != null || symptom != null) throw new IllegalArgumentException();
            } else {
                identifier(caseKey);
                Objects.requireNonNull(symptom);
            }
        }

        String eventKey() { return origin.source + ":" + id; }

        boolean sameEvidence(Observation other) {
            return origin.equals(other.origin) && reference.equals(other.reference)
                    && Objects.equals(caseKey, other.caseKey) && signal == other.signal
                    && symptom == other.symptom && occurredAt.equals(other.occurredAt);
        }

        Shift.Event event(Scope scope) {
            String caseId = caseKey == null ? null : String.join(":", "IMPORT", scope.service(),
                    scope.environment(), scope.region(), caseKey);
            String detail = symptom == null ? signal.label : signal.label + " " + symptom.label;
            return new Shift.Event(eventKey(), occurredAt, scope, caseId, signal.kind,
                    origin.source + " / " + reference, detail);
        }
    }
    record Bundle(Integer version, Instant asOf, List<Mapping> mappings, List<Observation> observations) {
        Bundle {
            if (!Objects.equals(version, 1)) throw new IllegalArgumentException();
            Objects.requireNonNull(asOf);
            mappings = List.copyOf(mappings);
            observations = List.copyOf(observations);
        }
    }
    record Issue(int row, String reason) {}
    record Evidence(String eventId, String source, String reference, Instant occurredAt, Instant receivedAt) {}
    record Citation(String articleId, int revision, int paragraph, String source, String quote) {}
    enum StopReason { MULTIPLE_REPORTED_SYMPTOMS }
    record CaseReview(String caseId, String evidenceId, String userImpact, Citation trainingReference,
                      List<StopReason> stopReasons) {}
    record Report(int input, int duplicates, int deferred, List<Issue> issues, List<Evidence> evidence,
                  List<CaseReview> caseReviews, Shift.Board board) {}
    private record Row(int number, Observation observation) {}

    private MaskedReplay() {}

    private static void identifier(String value) {
        if (value == null || !value.matches("[A-Za-z0-9_.-]{1,80}")) throw new IllegalArgumentException();
    }

    static Report replay(Bundle bundle) throws IOException {
        Map<Origin, Set<Scope>> mappings = new HashMap<>();
        for (Mapping entry : bundle.mappings)
            mappings.computeIfAbsent(entry.from, ignored -> new HashSet<>()).add(entry.to);

        Map<String, List<Row>> visible = new LinkedHashMap<>();
        int deferred = 0;
        for (int index = 0; index < bundle.observations.size(); index++) {
            Observation observation = bundle.observations.get(index);
            if (observation.receivedAt.isAfter(bundle.asOf)) deferred++;
            else visible.computeIfAbsent(observation.eventKey(), ignored -> new ArrayList<>())
                    .add(new Row(index + 1, observation));
        }

        List<Issue> issues = new ArrayList<>();
        List<Row> ordered = new ArrayList<>();
        int duplicates = 0;
        for (List<Row> group : visible.values()) {
            Row firstReceipt = group.stream().min(Comparator.comparing(row -> row.observation.receivedAt)).orElseThrow();
            if (group.stream().anyMatch(row -> !firstReceipt.observation.sameEvidence(row.observation))) {
                for (Row row : group) issues.add(new Issue(row.number, "CONFLICTING_EVENT_ID"));
            } else {
                ordered.add(firstReceipt);
                duplicates += group.size() - 1;
            }
        }

        ordered.sort(Comparator.comparing((Row row) -> row.observation.occurredAt)
                .thenComparing(row -> row.observation.receivedAt)
                .thenComparing(row -> row.observation.eventKey()));
        List<Scope> inventory = bundle.mappings.stream().map(Mapping::to).distinct().toList();
        Shift shift = new Shift(inventory, "masked replay");
        List<Evidence> evidence = new ArrayList<>();
        Map<String, Symptom> symptoms = new HashMap<>();
        Map<String, EnumSet<Symptom>> caseSymptoms = new HashMap<>();
        for (Row row : ordered) {
            var observation = row.observation;
            var targets = mappings.getOrDefault(observation.origin, Set.of());
            if (targets.size() != 1) {
                issues.add(new Issue(row.number, targets.isEmpty() ? "MISSING_MAPPING" : "AMBIGUOUS_MAPPING"));
                continue;
            }
            var event = observation.event(targets.iterator().next());
            shift.accept(event);
            if (observation.symptom != null) {
                symptoms.put(event.id(), observation.symptom);
                if (observation.symptom != Symptom.OTHER) {
                    caseSymptoms.computeIfAbsent(event.caseId(), ignored -> EnumSet.noneOf(Symptom.class))
                            .add(observation.symptom);
                }
            }
            evidence.add(new Evidence(observation.eventKey(), observation.origin.source,
                    observation.reference, observation.occurredAt, observation.receivedAt));
        }
        issues.sort(Comparator.comparingInt(Issue::row));
        Shift.Board board = shift.view(bundle.asOf);
        var articles = KnowledgeBase.bundledArticles();
        var reviews = board.cases().stream().map(card -> {
            String eventId = card.latest().id();
            var reported = caseSymptoms.get(card.id());
            if (reported != null && reported.size() > 1) {
                return new CaseReview(card.id(), eventId, "UNVERIFIED", null,
                        List.of(StopReason.MULTIPLE_REPORTED_SYMPTOMS));
            }
            return new CaseReview(card.id(), eventId, "UNVERIFIED",
                    trainingReference(symptoms.get(eventId), articles), List.of());
        }).toList();
        return new Report(bundle.observations.size(), duplicates, deferred, List.copyOf(issues),
                List.copyOf(evidence), reviews, board);
    }

    private static Citation trainingReference(Symptom symptom, List<KnowledgeBase.Article> articles) {
        String id = switch (symptom) {
            case ACCESS -> "sample-access";
            case DELAY -> "sample-delay";
            case ERRORS, OTHER -> null;
            case null -> null;
        };
        return articles.stream().filter(article -> article.id().equals(id)).findFirst()
                .map(article -> new Citation(article.id(), article.revision(), 1, article.source(),
                        article.body().strip().split("\\R\\s*\\R", 2)[0])).orElse(null);
    }

    static Bundle read(InputStream input) throws IOException {
        return read(input, Bundle.class);
    }

    static <T> T read(InputStream input, Class<T> type) throws IOException {
        byte[] bytes = input.readNBytes(MAX_BYTES + 1);
        if (bytes.length > MAX_BYTES) throw new IOException();
        return JSON.readValue(bytes, type);
    }

    public static void main(String[] args) {
        if (args.length != 1) {
            System.err.println("Usage: scripts/oncall replay-file <external-bundle.json | --example> [-o]");
            System.exit(2);
        }
        try (InputStream input = open(args[0])) {
            System.out.println(JSON.writerWithDefaultPrettyPrinter().writeValueAsString(replay(read(input))));
        } catch (IOException | RuntimeException e) {
            System.err.println("Replay failed. Check the external file location, size, and version 1 bundle format.");
            System.exit(2);
        }
    }

    private static InputStream open(String argument) throws IOException {
        if (argument.equals("--example")) return MaskedReplay.class.getResourceAsStream("/masked-replay-example.json");
        return openExternal(argument);
    }

    static InputStream openExternal(String argument) throws IOException {
        Path root = Path.of("").toRealPath();
        Path requested = Path.of(argument).toAbsolutePath().normalize();
        if (requested.startsWith(root)) throw new IOException();
        Path file = requested.toRealPath();
        if (file.startsWith(root) || !Files.isRegularFile(file)) throw new IOException();
        return Files.newInputStream(file);
    }
}
