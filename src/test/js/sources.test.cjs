const test = require('node:test');
const assert = require('node:assert/strict');
const {logRequest, dashboard, parseRows} = require('../../../scripts/sources.cjs');

test('a rolling day crosses UTC midnight and keeps scope dimensions separate', () => {
    const end = new Date('2026-03-29T04:05:06Z');
    const req = logRequest('demo', {environment:'prod.west', service:'api'}, end);
    assert.equal(req.start, '2026-03-28T04:05:06.000Z');
    assert.equal(req.end, end.toISOString());
    assert.match(req.query, /^\{team="demo",environment="prod.west",service_name="api"\}/);
    assert.match(req.query, /stats by \(environment, service_name\)/);
    assert.doesNotMatch(req.query, /_msg/);
    assert.throws(() => logRequest('demo', {service:'x"} | union (*)'}));
    assert.throws(() => logRequest('demo', {team:'other'}));
});

test('a refused log token is named as such',()=>{
    assert.throws(()=>parseRows({isError:true,content:[{type:'text',text:'unexpected response status code 401: unauthorized'}]}),/^Error: HTTP 401$/);
});
test('a failed or malformed query cannot masquerade as zero traffic', () => {
    assert.throws(() => parseRows({isError:true, content:[{text:'401'}]}));
    assert.throws(() => parseRows({content:[{text:'{"events":"unknown"}'}]}));
    assert.deepEqual(parseRows({content:[{type:'text',text:'{"events":"12","environment":"prod","service_name":"api","_msg":"private"}\n'}]}),
        [{environment:'prod',service:'api',events:12}]);
});

test('Jira requires the requested identity and valid gadget metadata', async () => {
    const settings = {origin:'https://demo.atlassian.net',dashboard:'42'};
    const auth = {ATLASSIAN_EMAIL:'demo@example.org',JIRA_PAT:'example'};
    const get = async (url, opts) => {
        assert.equal(opts.redirect,'error');
        assert.equal(opts.method,'GET');
        assert.match(String(url), /^https:\/\/demo\.atlassian\.net\/rest\/api\/3\/dashboard\/42(\/gadget)?$/);
        return Response.json(String(url).endsWith('/gadget') ? {gadgets:[{id:1,title:'Queue'}]} : {id:'42'});
    };
    assert.equal((await dashboard(settings,auth,get)).gadgets.length,1);
    await assert.rejects(dashboard(settings,auth,async () => Response.json({id:'43'})));
    await assert.rejects(dashboard(settings,auth,async () => new Response('',{status:403})));
});
