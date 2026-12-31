const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {mkdtemp, readFile, rm, writeFile} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createInterface} = require('node:readline');
const vm = require('node:vm');
const evaluateImport = require('./import.cjs');
const evaluateHarnessPilot = require('./harness-pilot.cjs');
const evaluateJiraReview = require('./jira-review.cjs');
const evaluateLearning = require('./learning.cjs');
const evaluateSprint = require('./sprint-review.cjs');

async function address(server) {
    const lines = createInterface({input: server.stdout});
    for await (const line of lines) {
        const port = /^Synthetic shift · http:\/\/127\.0\.0\.1:(\d+)$/.exec(line)?.[1];
        if (port) return 'http://127.0.0.1:' + port;
    }
    throw new Error('Evaluation server did not start');
}

async function evaluate(origin, scenarios) {
    const request = async (path, options) => {
        const response = await fetch(origin + path, {...options, signal: AbortSignal.timeout(5000)});
        if (!response.ok) throw new Error(path + ' returned HTTP ' + response.status);
        return response;
    };
    const source = await (await request('/assessment.js')).text();
    const {assessCase, selectEvidence, knowledgeMatches, excerpt, sameScope} = vm.runInNewContext(
        source + '\n({assessCase, selectEvidence, knowledgeMatches, excerpt, sameScope})');
    const articles = await (await request('/api/knowledge', {headers: {'X-Client':'desk'}})).json();
    const shift = async () => (await request('/api/shift')).json();
    const replay = [await shift()];
    async function command(path, revision) {
        await request('/api/' + path, {method:'POST', headers: {Origin:origin, 'X-Revision':revision}});
        return shift();
    }
    let sample = await command('case/IM-44/INCIDENT', replay[0].revision);
    sample = await command('case/IM-41/BUG', sample.revision);
    sample = await command('case/IM-42/INCIDENT', sample.revision);
    const decisions = new Map();
    while (sample.remaining) {
        sample = await command('step', sample.revision);
        replay.push(sample);
        if (replay.length === 4) {
            sample = await command('case/IM-41/HANDOFF', sample.revision);
            decisions.set('test-handoff',sample);
        }
        if (replay.length === 7) {
            sample = await command('case/IM-42/RESOLVE', sample.revision);
            decisions.set('access-resolved',sample);
        }
    }

    const results = [];
    function score(suite, test, expected, actual, baseline) {
        results.push({id:test.id, suite, passed:JSON.stringify(expected) === JSON.stringify(actual),
            expected, actual, ...(baseline===undefined ? {} : {baseline})});
    }
    for (const test of scenarios.replay) {
        const board = (test.after ? decisions.get(test.after) : replay[test.step]).board;
        const chosen = selectEvidence(board, test.question, test.context);
        const card = chosen.cases.find(c => c.id === test.target);
        const reading = card ? chosen.coverage.find(r => sameScope(r.scope, card.scope)) : chosen.coverage[0];
        const assessment = card && assessCase(card, reading);
        const observed = {
            cases: Array.from(chosen.cases, c=>c.id).sort(),
            kind:card?.latest.kind, assessment:assessment?.status, coverage:reading?.state,
            dashboard:assessment?.dashboard?.reference ?? null, urgent:card?.urgent,
            notice:board.notices.filter(n=>n.caseId===test.target).length===1,
            latestNotice:board.notices.find(n=>n.id===card?.latest.id)?.text,
            classification:card?.classification,
            outcome:card?.outcome,
            environment:card?.scope.environment,
            canResolve:card?.actions.includes('RESOLVE'),
            canHandoff:card?.actions.includes('HANDOFF'),
            dailyContains:test.dailyContains && board.daily.includes(test.dailyContains)?test.dailyContains:undefined
        };
        const keys = Object.keys(observed).filter(key => Object.hasOwn(test,key));
        score('replay',test,Object.fromEntries(keys.map(k=>[k,test[k]])),
            Object.fromEntries(keys.map(k=>[k,observed[k] ?? null])));
    }

    const titleOnly = articles.map(a=>({...a, keywords:'', collection:'', body:'', source:'', owner:''}));
    for (const test of scenarios.knowledge) {
        const match = knowledgeMatches(articles,test.query,test.collection)[0]?.article;
        const titleMatch = knowledgeMatches(titleOnly.filter((a,index)=>!test.collection ||
            articles[index].collection===test.collection),test.query)[0]?.article;
        const expected = {article:test.article};
        const actual = {article:match?.id ?? null};
        const baseline = {article:titleMatch?.id ?? null};
        if (test.paragraph) {
            expected.paragraph = test.paragraph;
            actual.paragraph = match ? excerpt(match,test.query)?.index + 1 : null;
            baseline.paragraph = titleMatch ? 1 : null;
        }
        score('knowledge',test,expected,actual,baseline);
    }
    return results;
}

async function main() {
    const scenarios = JSON.parse(await readFile(join(__dirname,'scenarios.json'),'utf8'));
    const classpath = (await readFile('target/classpath','utf8')).trim();
    const directory = await mkdtemp(join(tmpdir(),'oncall-eval-'));
    const server = spawn('java',['-cp','target/classes:'+classpath,
        'io.github.nokibuzz.oncall.shift.BoardServer'],{
        env:{...process.env, ONCALL_PORT:'0', ONCALL_DATA_DIR:directory},
        stdio:['ignore','pipe','inherit']
    });
    const exited = once(server,'close');
    try {
        const results = await evaluate(await address(server),scenarios);
        results.push(...evaluateImport(classpath,directory), ...evaluateHarnessPilot(classpath,directory),
            ...evaluateJiraReview(classpath), ...evaluateSprint(classpath), ...evaluateLearning(classpath));
        const passed = results.filter(r=>r.passed).length;
        const metrics = {total:results.length, passed};
        for (const suite of ['replay','knowledge','import','harness','jiraReview','sprintReview','learning']) {
            const cases = results.filter(r=>r.suite===suite);
            metrics[suite] = {total:cases.length, passed:cases.filter(r=>r.passed).length};
        }
        const harness = results.filter(result=>result.suite==='harness');
        for (const metric of ['criticalSamples','criticalMiss','criticalUrgencyUnverified',
            'unsupportedCitation','unsupportedImpact','actionableClosure']) {
            metrics.harness[metric] = harness.reduce((total,result)=>total+Number(result[metric]),0);
        }
        const knowledge = results.filter(r=>r.suite==='knowledge');
        const exact = (left,right)=>JSON.stringify(left)===JSON.stringify(right);
    const citations = knowledge.filter(r=>Object.hasOwn(r.expected,'paragraph'));
    metrics.knowledge.citations = {passed:citations.filter(r=>r.passed).length,total:citations.length};
        metrics.knowledge.titleAndFirstParagraphBaseline = knowledge.filter(r=>exact(r.expected,r.baseline)).length;
        for (const result of results.filter(r=>!r.passed)) {
            console.error(result.id, 'expected', JSON.stringify(result.expected), 'received', JSON.stringify(result.actual));
        }
        await writeFile('target/eval-report.json',JSON.stringify({metrics,results},null,2)+'\n');
        console.log(JSON.stringify(metrics,null,2));
        console.log('Report written to target/eval-report.json');
        if (passed!==results.length) process.exitCode=1;
    } finally {
        server.kill();
        await exited;
        await rm(directory,{recursive:true,force:true});
    }
}

main().catch(error=>{console.error(error.message); process.exitCode=1;});
