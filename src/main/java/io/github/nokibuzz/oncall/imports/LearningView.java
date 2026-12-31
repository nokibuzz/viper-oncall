package io.github.nokibuzz.oncall.imports;

import static io.github.nokibuzz.oncall.imports.LearningReview.*;

final class LearningView {
    private static final String HEAD = """
            <!doctype html><html lang="sr-Latn"><meta charset="utf-8">
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
            <title>Spremnost za probu</title>
            <style>
            body{background:#f1f5f7;color:#183342;font:16px/1.5 system-ui;margin:36px auto;padding:0 18px;max-width:860px;overflow-wrap:anywhere}
            h1,h2{letter-spacing:-.03em;margin-bottom:6px}h2{margin-top:32px}p{margin:6px 0}
            strong{color:#125e55}details{background:white;border:1px solid #ccdbe0;border-radius:12px;margin:12px 0;padding:14px 18px}
            summary{cursor:pointer;font-weight:600}.ask{color:#864412}.meta{font-size:.9em;color:#435f70}
            </style><body>
            """;
    private final boolean html;
    private final StringBuilder out = new StringBuilder();

    private LearningView(boolean html) { this.html = html; }

    static String render(Report report, boolean html) {
        var view = new LearningView(html);
        if (html) view.out.append(HEAD);
        view.line("h1","Spremnost za probu");
        view.line("meta",report.demo() ? "DEMO · Sintetički primeri se ne računaju u spremnost tima." :
                "Lokalni testovi · Ocena važi samo za provereni uzorak. Nema praćenja uživo.");
        for (var section : report.sections()) view.section(report,section);
        view.line("h2","Sprint pregled · kasnije");
        view.line("meta","Odvojena provera tiketa i otvorenih MR-ova. Odluka o release-u ostaje na timu.");
        if (html) view.out.append("</body></html>\n");
        return view.out.toString();
    }

    private void section(Report report, Section section) {
        var checks = section.checks();
        long passed = checks.stream().filter(Check::passed).count();
        long approved = checks.stream().filter(report::reviewed).count();
        String status = report.demo() ? "DEMO" : report.ready(section) ? "Proveren uzorak" :
                checks.isEmpty() ? "Bez primera" : "Učenje u toku";
        line("h2",section.title()+" · "+status);
        line("strong","Poklapanja "+passed+"/"+checks.size()+" · Potvrđeno "+approved+"/"+checks.size());
        for (var question : section.questions()) line("ask","• "+question);
        for (var item : checks) {
            var answer = report.feedback().get(item.id());
            boolean stale = answer != null && !answer.revision().equals(item.revision());
            String verdict = report.demo() ? "demo" : stale ? "ponovi ocenu" : answer==null ? "čeka ocenu" :
                    answer.accepted() ? "potvrđeno" : "za doradu";
            if (html) out.append(item.passed() && !item.urgent() ? "<details>" : "<details open>");
            line("summary",(item.urgent() ? "HITNO · " : "")+item.id()+" · "+(item.passed() ? "poklapanje" : "proveri ishod")+" · "+verdict);
            for (String detail : item.details()) line("p",detail);
            if (answer != null && !answer.note().isBlank())
                line("ask",(stale ? "Prethodna primedba · " : "Primedba · ")+answer.note());
            if (!report.demo()) {
                String args = " \"$LAB\" "+item.id()+" "+item.revision();
                if (item.passed()) line("meta","./oncall learn --accept"+args);
                line("meta","./oncall learn --revise"+args);
            }
            if (html) out.append("</details>");
        }
    }

    private void line(String tag, String text) {
        String safe = text.replaceAll("[\\p{Cc}\\p{Cf}]"," ");
        if (!html) {
            if (tag.startsWith("h") || tag.equals("summary")) out.append('\n');
            out.append(safe).append('\n');
            return;
        }
        String element = tag.equals("meta") || tag.equals("ask") ? "p" : tag;
        out.append("<").append(element).append(" class=\"").append(tag).append("\">")
                .append(safe.replace("&","&amp;").replace("<","&lt;").replace(">","&gt;"))
                .append("</").append(element).append(">\n");
    }
}
