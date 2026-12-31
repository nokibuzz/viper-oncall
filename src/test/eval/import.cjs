const {execFileSync, spawnSync} = require('node:child_process');
const {readFileSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');

module.exports = function evaluateImport(classpath, temp) {
    const options = ['-cp', 'target/classes:' + classpath, 'io.github.nokibuzz.oncall.imports.MaskedReplay'];
    const execute = file => JSON.parse(execFileSync('java', [...options, file], {encoding:'utf8', timeout:5000}));
    const source = JSON.parse(readFileSync('src/main/resources/masked-replay-example.json', 'utf8'));
    function input(name, json) {
        const file = join(temp, name);
        writeFileSync(file, JSON.stringify(json), {mode:0o600});
        return file;
    }

    const original = execute('--example');
    const replay = execute(input('example.masked.json', source));
    const earlier = execute(input('earlier.masked.json', {...source, asOf:'2026-01-10T10:07:00Z'}));
    const invalid = structuredClone(source);
    invalid.observations[0].description = 'masked-fixture-free-text';
    const rejected = spawnSync('java', [...options, input('invalid.masked.json', invalid)],
        {encoding:'utf8', timeout:5000});
    const inside = spawnSync('java', [...options, 'src/main/resources/masked-replay-example.json'],
        {encoding:'utf8', timeout:5000});
    const production = original.board.cases.find(c=>c.scope.environment==='prod');
    const before = earlier.board.cases.find(c=>c.scope.environment==='prod');
    const late = original.evidence.find(e=>e.eventId==='tracker:ticket-1');
    const prodReview = original.caseReviews.find(review=>review.caseId===production?.id);
    const unmatchedSource = structuredClone(source);
    for (const observation of unmatchedSource.observations)
        if (observation.symptom==='DELAY') observation.symptom='OTHER';
    const unmatched = execute(input('unknown-symptom.masked.json', unmatchedSource));
    const pilotOptions = ['-cp', 'target/classes:' + classpath, 'io.github.nokibuzz.oncall.imports.PilotReview'];
    const runPilot = (...files) => spawnSync('java', [...pilotOptions, ...files], {encoding:'utf8', timeout:5000});
    const pilotExample = runPilot('--example');
    const pilotResult = JSON.parse(pilotExample.stdout);
    const labels = JSON.parse(readFileSync('src/main/resources/pilot-expectations-example.json', 'utf8'));
    const bundleFile = input('pilot-bundle.masked.json', source);
    const matching = runPilot(bundleFile, input('pilot-labels.masked.json', labels));
    labels.checkpoints[2].cases[0].conflict = false;
    const mismatch = runPilot(bundleFile, input('pilot-mismatch.masked.json', labels));
    const mismatchResult = JSON.parse(mismatch.stdout);
    const invalidLabels = runPilot(bundleFile, input('pilot-invalid.masked.json', {version:1,checkpoints:[]}));
    const checks = [
        ['pilot-three-checkpoints', {exit:0,passed:3,total:3,matchesExternal:true}, {
            exit:pilotExample.status,passed:pilotResult.passed,total:pilotResult.total,
            matchesExternal:matching.status===0 && matching.stdout===pilotExample.stdout
        }],
        ['pilot-detects-wrong-expectation', {exit:1,passed:2,fields:['case/IMPORT:sync-worker:prod:west:queue-1']}, {
            exit:mismatch.status,passed:mismatchResult.passed,
            fields:mismatchResult.checkpoints[2].differences.map(difference=>difference.field)
        }],
        ['pilot-rejects-empty-plan', {exit:2,hasReport:false}, {
            exit:invalidLabels.status,hasReport:Boolean(invalidLabels.stdout)
        }],
        ['cited-training-guidance', {
            article:'sample-delay',revision:1,paragraph:1,impact:'UNVERIFIED',evidenceId:'alerts:alert-1',quoteMatches:true
        }, {
            article:prodReview?.trainingReference?.articleId,revision:prodReview?.trainingReference?.revision,
            paragraph:prodReview?.trainingReference?.paragraph,impact:prodReview?.userImpact,
            evidenceId:prodReview?.evidenceId,
            quoteMatches:prodReview?.trainingReference?.quote.startsWith('Compare incoming and completed jobs')
        }],
        ['withhold-irrelevant-guidance', true, unmatched.caseReviews.every(review=>review.trainingReference===null)],
        ['example-matches-external', true, JSON.stringify(replay)===JSON.stringify(original)],
        ['separate-scopes-with-shared-key', ['prod:west','test:west'],
            original.board.cases.map(c=>c.scope.environment+':'+c.scope.region).sort()],
        ['duplicates-and-future-receipts', {duplicates:1,deferred:1,accepted:4}, {
            duplicates:original.duplicates,deferred:original.deferred,accepted:original.evidence.length}],
        ['same-source-id-uses-first-receipt', '2026-01-10T10:05:00Z',
            original.evidence.find(e=>e.eventId==='alerts:alert-1')?.receivedAt],
        ['ambiguous-and-unmapped-rows', [
            {row:6,reason:'MISSING_MAPPING'}, {row:7,reason:'AMBIGUOUS_MAPPING'},
            {row:9,reason:'CONFLICTING_EVENT_ID'}, {row:10,reason:'CONFLICTING_EVENT_ID'}
        ], original.issues],
        ['late-ticket-after-cutoff', {
            before:false, after:true, latest:'alerts:alert-1', source:'tracker', reference:'ref-ticket-1',
            occurredAt:'2026-01-10T10:03:00Z', receivedAt:'2026-01-10T10:08:00Z'
        }, {
            before:before?.needsReply, after:production?.needsReply, latest:production?.latest.id,
            source:late?.source, reference:late?.reference, occurredAt:late?.occurredAt, receivedAt:late?.receivedAt
        }],
        ['green-check-cannot-override-ticket', {conflict:true,state:'CHECK_NEEDED',outcome:null}, {
            conflict:production?.conflict,state:production?.classification,outcome:production?.outcome}],
        ['reject-free-text-and-checkout-file', {invalid:2,inside:2,leaked:false,partialOutput:false}, {
            invalid:rejected.status,inside:inside.status,leaked:rejected.stderr.includes('masked-fixture-free-text'),
            partialOutput:Boolean(rejected.stdout || inside.stdout)}]
    ];
    return checks.map(([id,expected,actual])=>({id,suite:'import',
        passed:JSON.stringify(expected)===JSON.stringify(actual),expected,actual}));
};
