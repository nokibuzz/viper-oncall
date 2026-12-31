const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {resolve} = require('node:path');
const vm = require('node:vm');

const resources = resolve(__dirname, '../../main/resources');
const articles = JSON.parse(readFileSync(resolve(resources, 'knowledge.json'), 'utf8'));
const {knowledgeMatches, excerpt, assessCase} = vm.runInNewContext(
    readFileSync(resolve(resources, 'desk/assessment.js'), 'utf8') +
    '\n({ knowledgeMatches, excerpt, assessCase })'
);

test('ignores common question words and returns a specific source paragraph', () => {
    assert.equal(knowledgeMatches(articles, 'Kako da procenim kašnjenje?').length, 0);
    const first = knowledgeMatches(articles, 'Kako da proverim?').at(0);
    assert.equal(first, undefined);
    const [match] = knowledgeMatches(articles, 'Kako da proverim kašnjenje?');
    assert.equal(match.article.id, 'sample-delay');
    const passage = excerpt(match.article, 'dependency failures');
    assert.equal(passage.index, 1);
    assert.match(passage.body, /check active workers/);
});

test('distinguishes conflicting evidence, gaps and reported recovery', () => {
    const history = [{reference: 'dashboard-1', text: 'Probe passes'}];
    const card = {latest: {kind: 'DELAY'}, conflict: true, history};
    const coverage = {state: 'Review', evidence: 'dashboard-1'};
    assert.equal(assessCase(card, coverage).dashboard, history[0]);
    assert.match(assessCase(card, coverage).status, /Conflicting signals/);
    assert.match(assessCase(card, {state:'Unknown'}).status, /Incomplete/);
    assert.match(assessCase({...card, latest:{kind:'RECOVERED'}}, coverage).status, /verify user impact/);
});
