package io.github.nokibuzz.oncall.imports;

import java.io.IOException;
import java.nio.file.*;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.*;
import java.util.stream.Stream;

import static io.github.nokibuzz.oncall.imports.MaskedReplay.JSON;
import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

public final class LearningReview {
    static final String FILE = "learning.private.json";
    static final String LOG = "feedback.private.jsonl";
    record Input(int version, List<IncidentPractice.Lesson> lessons, List<IncidentPractice.Exercise> incidents,
                 List<GroomingPractice.Past> history, List<GroomingPractice.Exercise> tickets) {
        Input {
            if (version!=1 || lessons.size()>100 || incidents.size()>100 || history.size()>200 || tickets.size()>50)
                throw new IllegalArgumentException();
            var ids = new HashSet<String>();
            Stream.of(lessons.stream().map(IncidentPractice.Lesson::id),incidents.stream().map(IncidentPractice.Exercise::id),
                    history.stream().map(GroomingPractice.Past::id),tickets.stream().map(GroomingPractice.Exercise::id))
                    .flatMap(s -> s).forEach(id -> {
                        identifier(id);
                        if (!ids.add(id)) throw new IllegalArgumentException("Repeated ID");
                    });
        }
    }
    record Feedback(String id, String revision, boolean accepted, String note, Instant at) {}
    record Check(String id, String revision, boolean passed, boolean urgent, List<String> details) {}
    record Section(String title, List<Check> checks, List<String> questions) {}
    record Report(boolean demo, List<Section> sections, Map<String,Feedback> feedback) {
        boolean reviewed(Check check) {
            var answer = feedback.get(check.id);
            return !demo && answer != null && answer.accepted && answer.revision.equals(check.revision);
        }
        boolean ready(Section section) {
            return !demo && !section.checks.isEmpty() && section.questions.isEmpty() &&
                    section.checks.stream().allMatch(c -> c.passed && reviewed(c));
        }
    }

    static void identifier(String id) {
        if (!id.matches("[A-Za-z0-9_.-]{1,80}")) throw new IllegalArgumentException();
    }

    static Check check(String id, Object test, boolean passed, boolean urgent, List<String> details) {
        try {
            var hash = MessageDigest.getInstance("SHA-256").digest(JSON.writeValueAsBytes(List.of(test,passed,details)));
            return new Check(id,HexFormat.of().formatHex(hash,0,8),passed,urgent,List.copyOf(details));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static Report evaluate(Input input, boolean example, Map<String,Feedback> feedback) throws IOException {
        var sections = List.of(IncidentPractice.assess(input.lessons,input.incidents),
                GroomingPractice.assess(input.history,input.tickets));
        boolean demo = example || sections.stream().flatMap(s -> s.checks.stream()).anyMatch(c -> c.id.startsWith("DEMO-"))
                || input.history.stream().anyMatch(h -> h.id().startsWith("DEMO-"))
                || input.lessons.stream().anyMatch(l -> l.id().startsWith("DEMO-"));
        return new Report(demo,sections,feedback);
    }

    static void init(Path directory) throws IOException {
        Path parent = directory.getParent().toRealPath();
        if (parent.startsWith(Path.of("").toRealPath())) throw new IOException();
        Files.createDirectory(directory,PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rwx------")));
        for (String name : List.of(FILE,LOG))
            Files.createFile(directory.resolve(name),PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
        Files.writeString(directory.resolve(FILE),JSON.writerWithDefaultPrettyPrinter().writeValueAsString(
                new Input(1,List.of(),List.of(),List.of(),List.of()))+"\n");
        System.out.println("Kreirani su learning.private.json i feedback.private.jsonl. Pokreni ./oncall learn sa istim direktorijumom.");
    }

    static Report load(String argument) throws IOException {
        if (argument.equals("--example")) {
            try (var in = LearningReview.class.getResourceAsStream("/learning-example.json")) {
                return evaluate(MaskedReplay.read(in,Input.class),true,Map.of());
            }
        }
        var dir = Path.of(argument);
        if (!Files.isDirectory(dir,NOFOLLOW_LINKS) ||
                !Files.getPosixFilePermissions(dir).equals(PosixFilePermissions.fromString("rwx------")))
            throw new IOException();
        for (String name : List.of(FILE,LOG))
            if (!Files.isRegularFile(dir.resolve(name),NOFOLLOW_LINKS)) throw new IOException();
        var feedback = new HashMap<String,Feedback>();
        try (var log = JiraConfig.openPrivate(dir.resolve(LOG))) {
            var bytes = log.readNBytes(2_000_001);
            if (bytes.length>2_000_000) throw new IOException();
            for (var line : new String(bytes,java.nio.charset.StandardCharsets.UTF_8).lines().toList()) {
                var entry = JSON.readValue(line,Feedback.class);
                feedback.put(entry.id,entry);
            }
        }
        try (var in = JiraConfig.openPrivate(dir.resolve(FILE))) {
            return evaluate(MaskedReplay.read(in,Input.class),false,feedback);
        }
    }

    static void recordFeedback(String directory, String id, String revision, boolean accepted, String note) throws IOException {
        var report = load(directory);
        var check = report.sections.stream().flatMap(s -> s.checks.stream())
                .filter(c -> c.id.equals(id) && c.revision.equals(revision)).findFirst().orElseThrow();
        if (report.demo || accepted && !check.passed || note.length()>500 || !accepted && note.isBlank())
            throw new IllegalArgumentException();
        var result = new Feedback(id,revision,accepted,note,Instant.now());
        Files.writeString(Path.of(directory).resolve(LOG),JSON.writeValueAsString(result)+"\n",StandardOpenOption.APPEND,NOFOLLOW_LINKS);
    }

    public static void main(String[] args) {
        try {
            if (args.length==2 && args[0].equals("--init")) {
                init(Path.of(args[1]).toAbsolutePath().normalize());
                return;
            }
            if (args.length==4 && Set.of("--accept","--revise").contains(args[0])) {
                boolean accept = args[0].equals("--accept");
                if (!accept) System.err.println("Šta treba ispraviti? Unesi jedan red bez tajni, do 500 znakova.");
                recordFeedback(args[1],args[2],args[3],accept,accept ? "" : new java.io.BufferedReader(new java.io.InputStreamReader(System.in)).readLine());
                System.out.println("Ocena je sačuvana. Ponovi pregled.");
                return;
            }
            boolean html = args.length==2 && args[0].equals("--html");
            if (!html && args.length!=1) throw new IllegalArgumentException();
            var report = load(args[html ? 1 : 0]);
            System.out.print(LearningView.render(report,html));
            if (report.sections.stream().flatMap(s -> s.checks.stream()).anyMatch(c -> !c.passed)) System.exit(1);
        } catch (IOException | RuntimeException error) {
            System.err.println("Provera nije završena. Proveri README.md, putanju van paketa, dozvole 700/600, format i jedinstvene oznake. " +
                    "Za ocenu koristi trenutnu reviziju privatnog slučaja. Prihvatanje zahteva poklapanje.");
            System.exit(2);
        }
    }
}
