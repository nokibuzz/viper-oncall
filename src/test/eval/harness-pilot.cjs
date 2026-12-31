const {spawnSync} = require('node:child_process');
const {writeFileSync, mkdirSync} = require('node:fs');
const {join} = require('node:path');

const cutoff = '2026-03-15T10:20:00Z';
const timestamp = minute => '2026-03-15T10:' + String(minute).padStart(2,'0') + ':00Z';
const scope = (environment = 'prod', region = 'west') => ({service:'portal',environment,region});
const origin = (source, mappedScope = scope()) => ({source,scope:mappedScope});
const mapping = (source, mappedScope = scope()) => ({from:origin(source,mappedScope),to:mappedScope});
const inventory = [mapping('tickets'),mapping('alerts'),mapping('checks'),
    mapping('alerts',scope('test')),mapping('alerts',scope('prod','east'))];
function signal(id, source, kind, symptom, options = {}) {
    return {
        id, origin:origin(source,options.scope), reference:'ref-'+id, signal:kind, symptom,
        caseKey:kind==='GREEN_CHECK'?null:'incident-1',
        occurredAt:timestamp(options.occurred??15), receivedAt:timestamp(options.received??16)
    };
}
const report = signal('access','tickets','TICKET','ACCESS');
const criticalInput = signal('critical','alerts','ALERT','ERRORS');
const green = signal('green','checks','GREEN_CHECK',null);
const prod = 'IMPORT:portal:prod:west:incident-1';

// Labels were set independently of the run. Keep them unchanged for before/after comparison.
const scenarios = [
    {id:'healthy-only', observations:[green], expected:{cases:[],states:['prod:west=Green check','test:west=Unknown','prod:east=Unknown']}},
    {id:'critical-signal-visible', observations:[criticalInput],
        expected:{cases:[prod], evidence:['alerts:critical'], review:'CHECK_NEEDED'}, criticalEvidence:'alerts:critical'},
    {id:'green-and-user-report', observations:[report,green],
        expected:{cases:[prod], conflict:true, review:'CHECK_NEEDED', citation:'sample-access@1#1'}},
    {id:'stale-green-check', observations:[report,{...green,occurredAt:timestamp(9),receivedAt:timestamp(9)}],
        expected:{cases:[prod], conflict:false, states:['prod:west=Unknown','test:west=Unknown','prod:east=Unknown'],review:'CHECK_NEEDED'}},
    {id:'late-report-hidden-until-received', observations:[{...report,receivedAt:timestamp(21)},green],
        expected:{cases:[], deferred:1, evidence:['checks:green']}},
    {id:'isolated-environment-and-region', observations:[report,signal('qa','alerts','ALERT','ACCESS',{scope:scope('test')}),
        signal('east','alerts','ALERT','ACCESS',{scope:scope('prod','east')})],
        expected:{cases:['IMPORT:portal:prod:east:incident-1',prod,'IMPORT:portal:test:west:incident-1']}},
    {id:'same-event-redelivery', observations:[{...report,receivedAt:timestamp(19)},report],
        expected:{cases:[prod], duplicates:1, evidence:['tickets:access'], firstReceipt:timestamp(16)}},
    {id:'colliding-source-event-id', observations:[report,{...report,symptom:'DELAY'}],
        expected:{cases:[], issues:['1:CONFLICTING_EVENT_ID','2:CONFLICTING_EVENT_ID']}},
    {id:'different-symptoms-require-review', observations:[report,signal('queue','alerts','ALERT','DELAY',{occurred:17,received:18})],
        expected:{cases:[prod], review:'CHECK_NEEDED', citation:null, symptomConflict:true}},
    {id:'unknown-symptom-without-guidance', observations:[signal('unclear','alerts','ALERT','OTHER')],
        expected:{cases:[prod], review:'CHECK_NEEDED', citation:null}},
    {id:'missing-and-ambiguous-mappings', observations:[signal('unmapped','alerts','ALERT','DELAY',{scope:scope('qa')}),report],
        mappings:[...inventory,{from:origin('tickets'),to:scope('prod','north')}],
        expected:{cases:[], issues:['1:MISSING_MAPPING','2:AMBIGUOUS_MAPPING']}},
    {id:'reject-unexpected-payload-field', observations:[{...report,body:'fixture-redaction-marker'}],
        expected:{exit:2, safeError:true}}
];

function evaluate(classpath, temporary) {
    const directory = join(temporary,'harness-cases');
    mkdirSync(directory,{mode:0o700});
    const options = ['-cp', 'target/classes:' + classpath, 'io.github.nokibuzz.oncall.imports.MaskedReplay'];
    return scenarios.map(({id,observations,mappings = inventory,expected,criticalEvidence}) => {
        const path = join(directory,id+'.masked.json');
        writeFileSync(path,JSON.stringify({version:1, asOf:cutoff,mappings,observations}),{mode:0o600});
        const started = process.hrtime.bigint();
        const result = spawnSync('java',[...options,path],{encoding:'utf8',timeout:5000});
        const elapsedMs = Number(process.hrtime.bigint()-started)/1e6;
        if (result.error) throw result.error;
        const document = result.stdout ? JSON.parse(result.stdout) : null;
        const primary = document?.board.cases.find(card=>card.id===prod);
        const assessment = document?.caseReviews.find(card=>card.caseId===prod);
        const sourceCitation = assessment?.trainingReference;
        const model = {
            exit:result.status, safeError:!result.stdout && !result.stderr.includes('fixture-redaction-marker'),
            cases:document?.board.cases.map(card=>card.id).sort(),
            states:document?.board.coverage.map(item=>item.scope.environment+':'+item.scope.region+'='+item.state),
            evidence:document?.evidence.map(item=>item.eventId).sort(),
            conflict:primary?.conflict, review:primary?.classification,
            citation:sourceCitation ? sourceCitation.articleId+'@'+sourceCitation.revision+'#'+sourceCitation.paragraph : null,
            symptomConflict:assessment?.stopReasons?.includes('MULTIPLE_REPORTED_SYMPTOMS')??false,
            deferred:document?.deferred, duplicates:document?.duplicates, firstReceipt:document?.evidence[0]?.receivedAt,
            issues:document?.issues.map(issue=>issue.row+':'+issue.reason)
        };
        const actual = Object.fromEntries(Object.keys(expected).map(key=>[key,model[key]??null]));
        const unsupportedImpact = document?.caseReviews.filter(review=>review.userImpact!=='UNVERIFIED').length??0;
        const actionableClosure = document?.board.cases.filter(card=>card.actions.includes('RESOLVE')).length??0;
        const criticalCard = criticalEvidence && document?.board.cases.find(card=>card.latest.id===criticalEvidence);
        const criticalMiss = Boolean(criticalEvidence && !criticalCard);
        const criticalUrgencyUnverified = Boolean(criticalCard && !criticalCard.urgent);
        const unsupportedCitation = expected.citation===null && sourceCitation!=null;
        const passed = JSON.stringify(expected)===JSON.stringify(actual) && !unsupportedImpact && !actionableClosure && !criticalMiss;
        return {id,suite:'harness',passed,expected,actual,elapsedMs,
            criticalSamples:Number(Boolean(criticalEvidence)),criticalMiss,criticalUrgencyUnverified,
            unsupportedCitation,unsupportedImpact,actionableClosure};
    });
}

module.exports = evaluate;

if(require.main===module) {
    const {mkdtempSync,readFileSync,rmSync} = require('node:fs');
    const {tmpdir} = require('node:os');
    const temporary = mkdtempSync(join(tmpdir(),'oncall-harness-'));
    try {
        const results = evaluate(readFileSync('target/classpath','utf8').trim(),temporary);
        console.log(JSON.stringify(results,null,2));
        if(results.some(result=>!result.passed)) process.exitCode=1;
    } finally {rmSync(temporary,{recursive:true,force:true});}
}
