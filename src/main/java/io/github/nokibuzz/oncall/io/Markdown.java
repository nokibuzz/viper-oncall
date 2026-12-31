package io.github.nokibuzz.oncall.io;

import io.github.nokibuzz.oncall.model.CaseReport;
import io.github.nokibuzz.oncall.model.Signal;

import java.util.List;
import java.util.stream.Collectors;

public final class Markdown {
    private Markdown() {}

    public static String render(List<CaseReport> cases) {
        var out = new StringBuilder("# ViperOnCall · Synthetic replay\n\n");
        if (cases.isEmpty()) out.append("No matching cases. Coverage has not been established.\n");
        for (var card : cases) {
            var scope = card.scope();
            out.append("## %s / %s / %s · %s\n\n".formatted(
                    scope.service(), scope.environment(), scope.region(), card.status()));
            out.append(card.relevance()).append(". User impact is ")
                    .append(card.impact().name().toLowerCase(java.util.Locale.ROOT)).append(".\n\n");
            for (var kind : Signal.Kind.values()) {
                var series = card.evidence().stream().filter(s -> s.kind() == kind).toList();
                if (series.isEmpty()) continue;
                String label = switch (kind) {
                    case CONSUMERS -> "Active consumers";
                    case LAG -> "Consumer lag (messages)";
                    case HTTP_UP -> "HTTP health";
                    case DELAY_REPORTED -> "Delay reported in Teams";
                    case DELAY_RESOLVED -> "Prior resolution in Jira";
                };
                String values = series.stream().map(s -> switch (kind) {
                    case HTTP_UP -> s.value() == 1 ? "green" : "red";
                    case DELAY_REPORTED, DELAY_RESOLVED -> s.eventAt().toString();
                    default -> Long.toString(s.value());
                }).collect(Collectors.joining(" → "));
                String links = series.stream().map(s -> "[" + s.id() + "](#" + s.id() + ")")
                        .collect(Collectors.joining(" "));
                out.append("- **%s** · %s · %s\n".formatted(label, values, links));
            }
            out.append("\n");
            if (card.stalled()) out.append("Lag is rising with zero consumers at both recent samples. ");
            if (card.httpConflict()) out.append("HTTP is green despite the delay signal. ");
            if (card.possibleRecurrence()) out.append("Possible recurrence after a prior resolution. ");
            out.append("Cause and priority remain unconfirmed.\n\n");
            for (String gap : card.gaps()) out.append("- ").append(gap).append("\n");
            if (!card.gaps().isEmpty()) out.append("\n");
            out.append("**%s** — %s\n\n".formatted(card.verifier(), card.nextCheck()));
            out.append("### Evidence in UTC\n\n");
            for (Signal s : card.evidence()) {
                String ref = s.reference().matches("demo/lag\\.jsonl#L[1-9][0-9]*")
                        ? "[" + s.source() + "](../" + s.reference() + ")" : s.source().name();
                out.append("- <a id=\"%s\"></a>%s · %s · `%s` %d %s\n".formatted(
                        s.id(), s.eventAt(), ref, s.kind(), s.value(), s.unit()));
            }
            out.append("\n");
        }
        return out.toString();
    }
}
