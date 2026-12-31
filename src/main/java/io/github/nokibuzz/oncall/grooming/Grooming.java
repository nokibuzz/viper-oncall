package io.github.nokibuzz.oncall.grooming;

import java.util.*;
import java.util.regex.Pattern;

public final class Grooming {
    private static final Pattern CRITERIA = Pattern.compile(
            "^(?:#+\\s*)?(acceptance criteria|criteria for acceptance|kriterijumi prihvatanja|test criteria)(?:\\s*:\\s*(.*)|\\s*)$",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern NEXT_SECTION = Pattern.compile("^(?:#+\\s+.*|[\\p{L}][\\p{L} /-]{1,28}:)$");

    public enum Decision { PROPOSE_ESTIMATE, NEEDS_CLARIFICATION, SPLIT_FIRST }
    public record Draft(String objective, List<String> steps, List<String> acceptanceCriteria) {}
    public record Review(String key, String title, Decision decision, Integer storyPoints, String reasoning,
                         Draft work, List<String> questions) {}

    private Grooming() {}

    public static Review review(Ticket ticket) {
        var criteria = new ArrayList<String>();
        String objective = "";
        boolean readingCriteria = false;
        for (String rawLine : ticket.description().split("\\R")) {
            String line = rawLine.strip();
            if (line.isEmpty()) continue;
            var heading = CRITERIA.matcher(line);
            if (heading.matches()) {
                readingCriteria = true;
                if (criteria.size() < 12 && heading.group(2) != null && !heading.group(2).isBlank())
                    criteria.add(limit(heading.group(2),240));
            } else if (readingCriteria && NEXT_SECTION.matcher(line).matches()) {
                readingCriteria = false;
            } else if (readingCriteria) {
                String criterion = line.replaceFirst("^(?:[-*•]\\s+|\\d+[.)]\\s+)", "").strip();
                if (!criterion.isEmpty() && criteria.size() < 12) criteria.add(limit(criterion,240));
            } else if (objective.isEmpty() && !NEXT_SECTION.matcher(line).matches()) objective = limit(line,280);
        }

        boolean bug = ticket.type().equalsIgnoreCase("Bug") || ticket.labels().contains("bug");
        var questions = new ArrayList<String>();
        if (ticket.title().isBlank() || objective.isEmpty()) questions.add("What behavior should change and what is in scope?");
        if (criteria.isEmpty()) questions.add("Which observable outcomes will prove completion?");
        if (!ticket.blockers().isEmpty()) questions.add("Which dependencies must finish first? " + String.join(", ",ticket.blockers()));
        if (ticket.type().isBlank()) questions.add("Which kind of work is this?");

        var steps = new ArrayList<String>();
        steps.add(bug ? "Reproduce the reported behavior and add a regression test." : "Confirm scope and implement the described change.");
        if (!ticket.components().isEmpty())
            steps.add("Review the affected components · " + String.join(", ",ticket.components()));
        steps.add(criteria.isEmpty() ? "Agree on acceptance tests with the requester." : "Verify each acceptance criterion and record the outcome.");
        var draft = new Draft(objective.isEmpty() ? ticket.title() : objective, List.copyOf(steps), List.copyOf(criteria));
        if (!questions.isEmpty()) return new Review(ticket.key(), ticket.title(), Decision.NEEDS_CLARIFICATION, null,
                "Scope, acceptance evidence or dependencies need review before estimating.", draft, List.copyOf(questions));
        if (ticket.components().size() >= 4 || ticket.subtasks() >= 5)
            return new Review(ticket.key(),ticket.title(),Decision.SPLIT_FIRST,null,
                    "The ticket spans at least four components or five subtasks. Review smaller work items.",draft,
                    List.of("Can the work be split into independently verifiable changes?"));

        int effort = (bug ? 2 : 1) + Math.max(0,ticket.components().size()-1)
                + (ticket.subtasks() >= 2 ? 1 : 0) + (criteria.size() >= 4 ? 1 : 0);
        int points = switch (effort) { case 1 -> 2; case 2 -> 3; case 3 -> 5; default -> 8; };
        String reasoning = "%s with %d listed component(s), %d subtask(s) and %d acceptance check(s)."
                .formatted(bug ? "Defect requiring regression verification" : "Scoped implementation",
                        ticket.components().size(),ticket.subtasks(),criteria.size());
        return new Review(ticket.key(), ticket.title(), Decision.PROPOSE_ESTIMATE, points, reasoning, draft, List.of());
    }

    private static String limit(String text, int max) {
        if (text.length() <= max) return text;
        int end = Character.isHighSurrogate(text.charAt(max-1)) ? max-1 : max;
        return text.substring(0,end) + "…";
    }
}
