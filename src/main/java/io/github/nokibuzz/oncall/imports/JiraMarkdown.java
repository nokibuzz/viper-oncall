package io.github.nokibuzz.oncall.imports;

import java.util.List;

final class JiraMarkdown {
    private JiraMarkdown() {}

    static String render(JiraReview.Review review) {
        var source = review.source();
        var out = new StringBuilder("# Jira incident and grooming review\n\n");
        out.append("%s · %s · %d issues across %d pages · %s%n%n".formatted(
                source.kind(),source.observedAt(),source.issuesRead(),source.pages(),
                source.complete() ? "Search completed" : "Partial search · scope limit reached"));
        out.append("## Incident queue\n\n");
        if (review.incidents().board().cases().isEmpty()) out.append("No mapped cases in this snapshot.\n\n");
        for (var card : review.incidents().board().cases()) {
            out.append("### ").append(plain(card.id())).append("\n\n")
                    .append(card.urgent() ? "**Urgent human review** · " : "")
                    .append(card.classification()).append(" · user impact unverified\n\n");
            line(out,card.nextCheck());
            for (var entry : card.history()) line(out,entry.at()+" · "+entry.source()+" · "+entry.text());
            review.incidents().caseReviews().stream().filter(item -> item.caseId().equals(card.id()))
                    .findFirst().ifPresent(item -> {
                        for (var reason : item.stopReasons()) line(out,reason.name());
                        var guide = item.trainingReference();
                        if (guide != null) line(out,"Training reference · " + guide.articleId() + " v" +
                                guide.revision()+" ¶"+guide.paragraph()+" · "+guide.quote());
                    });
            out.append('\n');
        }
        out.append("## Coverage and input gaps\n\n");
        for (var item : review.incidents().board().coverage()) {
            var scope = item.scope();
            line(out,scope.service()+" / "+scope.environment()+" / "+scope.region()+" · "+item.state()+
                    (item.lastRead()==null?"":" · last observation "+item.lastRead()));
        }
        for (var gap : review.reviewQueue()) {
            String hint = gap.urgentReview() ? "Urgent human review · " : "";
            line(out,hint+(gap.key()==null?"Snapshot":gap.key())+" · "+gap.reason());
        }
        for (var issue : review.incidents().issues()) line(out,"Input row "+issue.row()+" · "+issue.reason());
        out.append("\n## Grooming proposals\n\n");
        if (review.grooming().isEmpty()) out.append("No eligible backlog items in this snapshot.\n");
        for (var item : review.grooming()) {
            out.append("### ").append(plain(item.key()+" · "+item.title())).append("\n\n");
            line(out,item.storyPoints()==null ? item.decision().name() : item.storyPoints()+" story points proposed");
            line(out,item.reasoning());
            line(out,"Work objective · "+item.work().objective());
            section(out,"Suggested work",item.work().steps());
            section(out,"Acceptance criteria from the ticket",item.work().acceptanceCriteria());
            section(out,"Open questions",item.questions());
            out.append('\n');
        }
        return out.toString();
    }

    private static void section(StringBuilder out, String heading, List<String> values) {
        if (values.isEmpty()) return;
        out.append("\n**").append(heading).append("**\n\n");
        for (String value : values) line(out,value);
    }

    private static void line(StringBuilder out, String value) {
        out.append("- ").append(plain(value)).append('\n');
    }

    static String plain(String value) {
        return value.replaceAll("[\\p{Cc}\\p{Cf}]", " ").replace("&","&amp;")
                .replace("<","&lt;").replace(">","&gt;")
                .replaceAll("([\\\\`*_{}\\[\\]#|!])", "\\\\$1");
    }
}
