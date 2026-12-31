package io.github.nokibuzz.oncall.imports;

import io.github.nokibuzz.oncall.model.Scope;

import java.io.IOException;
import java.time.Instant;
import java.util.*;

import static io.github.nokibuzz.oncall.imports.MaskedReplay.*;
import static io.github.nokibuzz.oncall.imports.LearningReview.*;

final class IncidentPractice {
    enum Source {
        GRAFANA("Koji panel, interval i odstupanje zahtevaju proveru?"),
        ARGO("Kako razlikujemo očekivani deploy od degradacije?"),
        VICTORIA_LOGS("Koji obrazac greške je relevantan i kako proveravamo region?"),
        INCIDENT_BOARD("Koji status i prioritet zahtevaju hitnu proveru i ko preuzima slučaj?");

        final String question;
        Source(String question) { this.question = question; }
    }

    record Lesson(String id, Scope scope, Symptom symptom, String reference, String check, boolean confirmed) {
        Lesson {
            identifier(id);
            Objects.requireNonNull(scope);
            Objects.requireNonNull(symptom);
            if (reference.isBlank() || check.isBlank()) throw new IllegalArgumentException();
        }
    }
    record Reading(Source source, String ref, Instant at, Signal signal, Symptom symptom) {}
    record Expected(boolean open, boolean urgent, boolean conflict, String coverage, String lesson) {}
    record Exercise(String id, Scope scope, Instant asOf, List<Reading> readings, Expected expected) {}

    static Section assess(List<Lesson> lessons, List<Exercise> incidents) throws IOException {
        var checks = new ArrayList<Check>();
        var questions = new ArrayList<String>();
        var sources = EnumSet.noneOf(Source.class);
        var references = new HashSet<String>();
        boolean urgent = false, green = false, gap = false, conflict = false, cited = false;
        for (var test : incidents) {
            var events = new ArrayList<Observation>();
            var mappings = new LinkedHashSet<Mapping>();
            var symptoms = EnumSet.noneOf(Symptom.class);
            var details = new ArrayList<String>();
            details.add(test.scope.service()+" / "+test.scope.environment()+" / "+test.scope.region()+" · "+test.asOf);
            for (var item : test.readings) {
                if (item.at.isAfter(test.asOf) || !references.add(item.source+"/"+item.ref))
                    throw new IllegalArgumentException("Invalid time or reused observation");
                var origin = new Origin(item.source.name(), test.scope);
                mappings.add(new Mapping(origin, test.scope));
                events.add(new Observation(item.ref, origin, item.ref, item.signal == Signal.GREEN_CHECK ? null : test.id,
                        item.signal, item.symptom, item.at, item.at));
                if (item.symptom != null) symptoms.add(item.symptom);
                sources.add(item.source);
                details.add(item.source+" / "+item.ref+" · "+item.at+" · "+item.signal+
                        (item.symptom == null ? "" : " · "+item.symptom));
            }
            // Even a completely missing sample must leave its monitored scope visible.
            if (events.isEmpty()) mappings.add(new Mapping(new Origin("inventory",test.scope),test.scope));
            var replay = replay(new Bundle(1,test.asOf,List.copyOf(mappings),events));
            var card = replay.board().cases().stream().findFirst().orElse(null);
            var coverage = replay.board().coverage().getFirst().state();
            var matches = lessons.stream().filter(l -> l.confirmed && l.scope.equals(test.scope)
                    && symptoms.size()==1 && symptoms.contains(l.symptom)).toList();
            Lesson lesson = matches.size()==1 ? matches.getFirst() : null;
            var actual = new Expected(card != null,card != null && card.urgent(),card != null && card.conflict(),
                    coverage,lesson == null ? null : lesson.id);
            if (actual.urgent) details.add("HITNO · Dežurni odmah proverava uticaj i eskalaciju.");
            if (actual.conflict) details.add("Prijava i zelena provera se razilaze. Kome operacija i dalje ne uspeva?");
            if (coverage.equals("Unknown")) details.add("Nema sveže zelene provere. Ko može da potvrdi stanje?");
            if (card != null) {
                details.add(card.classification()+" · Uticaj na korisnike je nepotvrđen. "+card.nextCheck());
                if (lesson != null) details.add("Timska provera · "+lesson.check+" · "+lesson.reference);
                else if (symptoms.size()>1 || matches.size()>1)
                    details.add("Više simptoma ili uputstava. Koja provera je primenljiva?");
                else details.add("Koju proveru i verziju uputstva tim potvrđuje za ovaj simptom?");
            }
            details.add("Dobijeno · "+describe(actual));
            details.add(test.expected == null ? "Koji ishod očekuješ za ovaj presek?" : "Očekivano · "+describe(test.expected));
            checks.add(check(test.id, test, actual.equals(test.expected), actual.urgent, details));
            urgent |= actual.urgent;
            conflict |= actual.conflict;
            gap |= coverage.equals("Unknown") && card == null;
            green |= coverage.equals("Green check") && !actual.open;
            cited |= lesson != null;
        }
        for (var source : Source.values()) if (!sources.contains(source)) questions.add(source+" · "+source.question);
        if (!urgent) questions.add("Koji primer zahteva hitnu ljudsku proveru?");
        if (!conflict) questions.add("Imamo li prijavu uz zelenu proveru?");
        if (!green) questions.add("Kako izgleda zdrava kontrola bez prijave?");
        if (!gap) questions.add("Kako izgleda presek bez svežih podataka?");
        if (!cited) questions.add("Koji nezavisan slučaj proverava potvrđeno uputstvo za isti servis, okruženje, region i simptom?");
        return new Section("Incidenti", checks, questions);
    }

    private static String describe(Expected outcome) {
        return "slučaj "+yes(outcome.open)+" · hitno "+yes(outcome.urgent)+" · sukob "+yes(outcome.conflict)
                +" · "+outcome.coverage+" · uputstvo "+Objects.toString(outcome.lesson,"—");
    }

    private static String yes(boolean value) { return value ? "da" : "ne"; }
}
