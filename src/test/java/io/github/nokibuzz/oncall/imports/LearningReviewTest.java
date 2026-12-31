package io.github.nokibuzz.oncall.imports;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.Map;

import static io.github.nokibuzz.oncall.imports.LearningReview.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import static org.junit.jupiter.api.Assertions.*;

class LearningReviewTest {
    private String sample() throws IOException {
        try (var input = getClass().getResourceAsStream("/learning-example.json")) {
            return new String(input.readAllBytes(),UTF_8).replace("DEMO-","EX-");
        }
    }

    private Report run(String data) throws IOException {
        return evaluate(MaskedReplay.JSON.readValue(data,Input.class),false,Map.of());
    }

    @Test void demoCannotQualifyAndEmptyWorkspaceHasSpecificQuestions(@TempDir Path parent) throws Exception {
        var demo = load("--example");
        assertTrue(demo.demo());
        assertTrue(demo.sections().stream().noneMatch(demo::ready));
        Path dir = parent.resolve("trial");
        init(dir);
        var empty = load(dir.toString());
        assertTrue(empty.sections().stream().noneMatch(empty::ready));
        var report = LearningView.render(empty,false);
        for (var name : IncidentPractice.Source.values()) assertTrue(report.contains(name.name()));
        assertThrows(IOException.class,() -> init(dir));
        Files.setPosixFilePermissions(dir.resolve(FILE),PosixFilePermissions.fromString("rw-r--r--"));
        assertThrows(IOException.class,() -> load(dir.toString()));
    }

    @Test void explicitReviewOnlyCountsForTheSameRevision(@TempDir Path parent) throws Exception {
        Path dir = parent.resolve("trial");
        init(dir);
        Files.writeString(dir.resolve(FILE),sample());
        var current = load(dir.toString());
        for (var section : current.sections()) {
            assertFalse(current.ready(section));
            for (var item : section.checks()) recordFeedback(dir.toString(),item.id(),item.revision(),true,"");
        }
        var approved = load(dir.toString());
        assertTrue(approved.sections().stream().allMatch(approved::ready));
        var first = approved.sections().getFirst().checks().getFirst();
        recordFeedback(dir.toString(),first.id(),first.revision(),false,"<script>alert(1)</script>");
        var revised = load(dir.toString());
        assertFalse(revised.ready(revised.sections().getFirst()));
        String html = LearningView.render(revised,true);
        assertFalse(html.contains("<script>"));
        assertTrue(html.contains("&lt;script&gt;"));
        recordFeedback(dir.toString(),first.id(),first.revision(),true,"");
        Files.writeString(dir.resolve(FILE),sample().replace("guide-v2","guide-v3"));
        var changed = load(dir.toString());
        assertFalse(changed.ready(changed.sections().getFirst()));
        assertTrue(changed.ready(changed.sections().getLast()));
        assertTrue(LearningView.render(changed,false).contains("ponovi ocenu"));
        assertThrows(RuntimeException.class,() -> recordFeedback(dir.toString(),first.id(),first.revision(),true,""));
    }

    @Test void missingOrMismatchedExpectationsCannotBeApproved(@TempDir Path parent) throws Exception {
        var dir = parent.resolve("trial");
        init(dir);
        Files.writeString(dir.resolve(FILE),sample().replace("\"urgent\":true","\"urgent\":false")
                .replace("{\"points\":5}","null"));
        var report = load(dir.toString());
        for (var section : report.sections()) {
            var check = section.checks().getFirst();
            assertFalse(check.passed());
            assertThrows(IllegalArgumentException.class,() -> recordFeedback(dir.toString(),check.id(),check.revision(),true,""));
        }
        assertTrue(LearningView.render(report,false).contains("predlog · 5 SP"));
    }

    @Test void conflictingSymptomsUnconfirmedOrWrongScopeCannotSupplyACheck() throws Exception {
        for (String data : new String[]{sample().replace("\"confirmed\":true","\"confirmed\":false"),
                sample().replaceFirst("\"west\"","\"east\""),
                sample().replaceFirst("\"DELAY\"}","\"ERRORS\"}")}) {
            var report = run(data);
            var first = report.sections().getFirst().checks().getFirst();
            assertFalse(first.passed());
            assertTrue(first.urgent());
            assertFalse(String.join(" ",first.details()).contains("guide-v2"));
        }
    }

    @Test void repeatedEvidenceAndTrainTestOverlapAreRejected() throws Exception {
        assertThrows(IllegalArgumentException.class,() -> run(sample().replace("metric-2","metric-1")));
        assertThrows(RuntimeException.class,() -> run(sample().replace("EX-T1","EX-H1")));
        assertThrows(IllegalArgumentException.class,() -> run(sample().replace("10:06:00Z","10:11:00Z")));
    }

    @Test void historyOnlyUsesEarlierComparableDecisionsAndNeverConvertsTimeToPoints() throws Exception {
        String original = sample();
        var newTime = run(original.replace("180","1200"));
        assertTrue(newTime.sections().getLast().checks().getFirst().passed());
        String later = LearningView.render(run(original.replace("2026-01-24","2026-03-24")),false);
        assertFalse(later.contains("Dodatni regresioni"));
        assertTrue(later.contains("predlog · 2 SP"));
        var conflicting = run(original.replaceFirst("\"agreed\":5","\"agreed\":8"));
        assertTrue(LearningView.render(conflicting,false).contains("Prethodne ocene se razlikuju"));
        assertFalse(conflicting.sections().getLast().checks().getFirst().passed());
        var absent = run(original.replace("[\"EX-H1\"]","[\"OTHER\"]"));
        assertTrue(LearningView.render(absent,false).contains("Nedostaje raniji ishod za OTHER"));
        assertFalse(absent.sections().getLast().checks().getFirst().passed());
    }
}
