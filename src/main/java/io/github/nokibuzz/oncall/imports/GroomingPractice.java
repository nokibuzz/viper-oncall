package io.github.nokibuzz.oncall.imports;

import io.github.nokibuzz.oncall.grooming.Grooming;
import io.github.nokibuzz.oncall.grooming.Ticket;

import java.time.Duration;
import java.time.Instant;
import java.util.*;

import static io.github.nokibuzz.oncall.imports.LearningReview.*;

final class GroomingPractice {
    record Past(String id, String sprint, String pattern, int initial, int agreed, String reason,
                Instant started, Instant finished, Integer loggedMinutes) {
        Past {
            identifier(sprint);
            identifier(pattern);
            if (initial < 0 || agreed < 0 || reason.isBlank() || (loggedMinutes != null && loggedMinutes < 0)
                    || finished.isBefore(started)) throw new IllegalArgumentException();
        }

        String summary() {
            long minutes = Duration.between(started,finished).toMinutes();
            return id+" · "+sprint+" · "+initial+" → "+agreed+" SP · proteklo "+minutes/60+" h "+minutes%60+
                    " min · upisano "+(loggedMinutes == null ? "nepoznato" : loggedMinutes+" min")+" · "+reason;
        }
    }

    record Target(Integer points) {
        Target { if (points != null && points < 0) throw new IllegalArgumentException(); }
    }
    record Exercise(String id, String pattern, Instant asOf, String type, String title, String description,
                    List<String> components, int subtasks, List<String> blockers, List<String> related,
                    Integer initial, Target expected) {
        Exercise {
            identifier(pattern);
            Objects.requireNonNull(asOf);
            if (subtasks < 0 || initial != null && initial < 0 || new HashSet<>(related).size()!=related.size())
                throw new IllegalArgumentException();
            related.forEach(LearningReview::identifier);
        }
    }

    static Section assess(List<Past> history, List<Exercise> tickets) {
        var questions = new ArrayList<String>();
        var checks = new ArrayList<Check>();
        boolean calibrated = false;
        for (var test : tickets) {
            var details = new ArrayList<String>();
            var draft = Grooming.review(new Ticket(test.id,test.id,"",test.type,"","",test.title,test.description,
                    test.components,Set.of(),test.blockers,test.subtasks,test.asOf,test.asOf));
            details.add(draft.work().objective()+" · "+test.pattern+" · "+test.asOf);
            details.add("Osnovna procena · "+sp(draft.storyPoints())+" · "+draft.reasoning());
            details.addAll(draft.work().steps());
            details.addAll(draft.questions());
            var comparable = new ArrayList<Past>();
            var missing = new LinkedHashSet<>(test.related);
            for (var item : history) {
                if (!item.finished.isBefore(test.asOf)) continue;
                boolean linked = missing.remove(item.id);
                boolean same = test.pattern.equals(item.pattern);
                if (linked || same) details.add((linked ? "Povezan" : "Istorija")+
                        (same ? " · isti obrazac · " : " · drugi obrazac · ")+item.summary());
                if (same) comparable.add(item);
            }
            Integer proposal = draft.storyPoints();
            if (!missing.isEmpty()) {
                details.add("Nedostaje raniji ishod za "+String.join(", ",missing)+". Da li menja obim?");
                proposal = null;
            } else if (proposal != null) {
                var points = comparable.stream().map(Past::agreed).distinct().toList();
                var sprints = comparable.stream().map(Past::sprint).distinct().toList();
                if (points.size()>1) {
                    proposal = null;
                    details.add("Prethodne ocene se razlikuju. Koja razlika u obimu ili zavisnostima je presudna?");
                } else if (sprints.size()>=2) {
                    proposal = points.getFirst();
                    calibrated = true;
                    details.add("Saglasne timske ocene za isti obrazac kroz "+sprints.size()+" sprinta.");
                } else {
                    details.add("Samo osnovna procena. Postoji li uporediv završen tiket iz drugog sprinta?");
                }
            }
            details.add("Početna ocena · "+(test.initial == null ? "nepoznata" : sp(test.initial))+
                    " · predlog · "+sp(proposal)+(proposal != null && test.initial != null
                    ? " (%+d SP)".formatted(proposal-test.initial) : ""));
            details.add(test.expected == null ? "Koju ocenu je tim usaglasio i zbog čega?" :
                    "Očekivano · "+sp(test.expected.points));
            checks.add(check(test.id,test,test.expected != null && Objects.equals(proposal,test.expected.points),false,details));
        }
        if (tickets.isEmpty()) questions.add("Koji odvojen tiket možemo da ocenimo bez uvida u konačnu odluku?");
        if (!calibrated) questions.add("Postoje li dve saglasne odluke iz različitih ranijih sprintova za isti obrazac rada?");
        return new Section("Grooming",checks,questions);
    }

    private static String sp(Integer points) { return points == null ? "bez ocene" : points+" SP"; }
}
