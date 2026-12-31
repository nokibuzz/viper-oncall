'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {join} = require('node:path');
const {makeState,review,acknowledge,snoozeUntil,ignored,unread,eye,shouldBeep,solution} = require('../../../scripts/im-lib/review.cjs');
const {problemKey} = require('../../../scripts/im-lib/analyze.cjs');
const {parse,upsert,overview} = require('../../../scripts/im-lib/knowledge.cjs');
const {trackResolved,withHistory,resolvedText,history} = require('../../../scripts/im-lib/resolved.cjs');
const t = Date.parse('2026-03-30T08:00:00Z'), hour = 3600000, key = 'panel:errors|api';
const settings = {timeZone:'Europe/Belgrade',workStart:'09:00',workEnd:'17:00',environments:[{name:'PROD',members:['live1.a']},{name:'NON-PROD',members:['test1.a']}]};
const signal = (environment,count,extra = {}) => ({id:'g/panel/errors/'+environment+'/api',revision:['panel'],issueKey:key,problem:'api · Errors',environment,
    component:'api',severity:'Unknown',reason:count+' in 24 h',count,usual:20,evidence:[],...extra});

async function desk(first) {
    const state = makeState();
    Object.assign(state,{knowledge:[],resolved:{}});
    const run = async (signals,now) => { await review(state,{Grafana:async () => ({signals,gaps:[],partial:false,links:[]})},settings,{scope:'signals',now}); trackResolved(state,problemKey,now); };
    await run(first,t);
    for (const card of state.cards) acknowledge(state,card.id);
    state.knowledge = [{key,status:'resolved',resolvedAt:new Date(t).toISOString(),date:'2026-03-30',text:'Cause: x.'}];
    trackResolved(state,problemKey,t);
    return {state,run,returned:() => state.resolved[key].returned};
}

test('old errors in the 24 hour count do not bring a resolved problem back, new ones do',async () => {
    const {state,run,returned} = await desk([signal('live1.a',1800)]);
    await run([signal('live1.a',1790)],t+hour);
    await run([signal('live1.a',300)],t+20*hour);
    await run([signal('live1.a',340)],t+21*hour);
    assert.equal(returned(),undefined);
    await run([signal('live1.a',360)],t+22*hour);
    assert.match(returned().why,/at least 60 new errors/);
    assert.deepEqual([returned().environment,unread(state)],['live1.a',true]);
    // It came back once. The next checks do not move that time.
    await run([signal('live1.a',900)],t+23*hour);
    assert.equal(returned().at,t+22*hour);
});
test('a resolved problem returns after it was gone, after a day, on a new environment, or with one critical error',async () => {
    let one = await desk([signal('live1.a',100)]);
    await one.run([],t+hour);
    assert.equal(one.returned(),undefined);
    await one.run([signal('live1.a',60)],t+2*hour);
    assert.match(one.returned().why,/gone and is reported again/);
    one = await desk([signal('live1.a',100)]);
    await one.run([signal('live1.a',90)],t+25*hour);
    assert.match(one.returned().why,/a day later/);
    one = await desk([signal('live1.a',100)]);
    await one.run([signal('live1.a',90),signal('test1.a',70)],t+hour);
    assert.equal(one.returned().environment,'test1.a');
    const rare = last => signal('live1.a',3,{always:true,last:new Date(last).toISOString()});
    one = await desk([rare(t-hour)]);
    await one.run([rare(t-hour)],t+hour);
    assert.equal(one.returned(),undefined);
    await one.run([rare(t+hour)],t+2*hour);
    assert.match(one.returned().why,/a new error at 2026-03-30 09:00 UTC/);
});
test('marking again starts over, and taking the flag back stops watching',async () => {
    const {state,run,returned} = await desk([signal('live1.a',100)]);
    await run([signal('live1.a',400)],t+hour);
    assert.ok(returned());
    state.knowledge[0].resolvedAt = new Date(t+2*hour).toISOString();
    await run([signal('live1.a',400)],t+2*hour);
    assert.equal(returned(),undefined);
    state.knowledge[0].status = 'draft';
    await run([signal('live1.a',400)],t+3*hour);
    assert.deepEqual(state.resolved,{});
});
test('the entry keeps the flag, the time and every earlier solution',() => {
    const record = {at:t,returned:{at:t+48*hour,environment:'live1.a',why:'it was gone and is reported again'}};
    const first = resolvedText('Cause: slow <client>.','Raised the\ntimeout','',undefined,t);
    assert.equal(first,'Cause: slow <client>.\nSolution: 2026-03-30 · Raised the timeout');
    const body = upsert('',{key,title:'api',status:'resolved',resolvedAt:new Date(t).toISOString(),text:first,date:'2026-03-30',seen:'api'});
    const [entry] = parse(body);
    assert.deepEqual([entry.status,entry.resolvedAt,entry.text],['resolved',new Date(t).toISOString(),first]);
    assert.match(overview('',[{...entry,component:'api',url:'https://x.invalid'}]),/0 open · 1 marked as resolved · 0 confirmed/);
    // A new draft with a new analysis does not lose what was tried before.
    const draft = withHistory('Cause: the network.',entry,record);
    assert.deepEqual(draft.split('\n').slice(1),['Solution: 2026-03-30 · Raised the timeout',
        'Returned: 2026-04-01 on live1.a, it was gone and is reported again. It was marked as resolved on 2026-03-30.']);
    assert.equal(withHistory(draft,{text:draft},undefined),draft);
    assert.match(history(entry,record),/earlier solution was right[\s\S]*Raised the timeout/);
    assert.equal(history(entry,{at:t}),'');
    assert.deepEqual([solution({},entry),solution({},entry,undefined,true)],['resolved','review']);
});
test('ignoring non-prod hides it from the list, the eye and the sound, never production or tickets',async () => {
    const {state,run} = await desk([signal('test1.a',100)]);
    state.knowledge = [];
    state.cards[0].readAt = null;
    const now = Date.now(), [card] = state.cards;
    state.snooze = {until:now+hour};
    assert.deepEqual([ignored(card,state,settings,now),unread(state,settings,now),shouldBeep(state,now,0,settings)],[true,false,false]);
    assert.notEqual(eye(state,settings,now),'open');
    assert.deepEqual([ignored(card,state,settings,now+hour),unread(state,settings,now+hour)],[false,true]);
    assert.equal(ignored({source:'Incident Board'},state,settings,now),false);
    assert.equal(ignored({source:'Grafana',environment:'live1.a'},state,settings,now),false);
    await run([signal('test1.a',100),signal('live1.a',100)],now);
    assert.equal(unread(state,settings,now),true);
});
test('the whole day ends at local midnight, also when the clock changes',() => {
    const zone = 'Europe/Belgrade', at = text => Date.parse(text);
    assert.deepEqual(['30m','1h','2h','','week'].map(span => snoozeUntil(span,t,zone)),[t+hour/2,t+hour,t+2*hour,null,null]);
    assert.equal(snoozeUntil('day',at('2026-03-30T08:12:34Z'),zone),at('2026-03-30T22:00:00Z'));
    assert.equal(snoozeUntil('day',at('2026-03-29T00:30:00Z'),zone),at('2026-03-29T22:00:00Z'));
    assert.equal(snoozeUntil('day',at('2026-10-25T00:30:00Z'),zone),at('2026-10-25T23:00:00Z'));
});
test('the demo desk hides non-prod on request and saves the flag',{timeout:20000},async () => {
    const child = spawn(process.execPath,[join(__dirname,'../../../scripts/im.cjs'),'--demo'],{stdio:['ignore','pipe','inherit']});
    try {
        const origin = await new Promise(done => { let text = ''; child.stdout.on('data',part => { text += part; const found = /http:\/\/127\.0\.0\.1:\d+/.exec(text); if (found) done(found[0]); }); });
        const read = async () => (await fetch(origin+'/api/state')).json();
        const post = (path,value) => fetch(origin+path,{method:'POST',headers:{origin},body:JSON.stringify(value)});
        let data = await read();
        while (data.busy || !data.cards.length) { await new Promise(done => setTimeout(done,50)); data = await read(); }
        const all = data.cards.length;
        assert.equal((await post('/api/snooze',{span:'forever'})).status,400);
        assert.equal((await post('/api/snooze',{span:'1h'})).status,200);
        data = await read();
        assert.deepEqual([data.cards.length,data.snooze.count,data.cards.some(card => card.environment === 'test.west')],[all-1,1,false]);
        await post('/api/snooze',{span:''});
        data = await read();
        assert.deepEqual([data.cards.length,data.snooze],[all,null]);
        const card = data.cards.find(one => one.environment === 'prod.west' && one.source === 'Grafana');
        assert.equal((await post('/api/knowledge?id='+card.id,{text:'Cause: demo.',note:'Demo solution',resolved:true})).status,200);
        data = await read();
        const same = data.cards.filter(one => one.key === card.key);
        assert.deepEqual(same.map(one => [one.solution,one.urgent,Boolean(one.readAt)]),[['resolved',false,true],['resolved',false,true]]);
        assert.match(same[0].known.text,/Solution: .* · Demo solution/);
        const ticket = data.cards.find(one => one.source === 'Incident Board');
        assert.equal((await post('/api/knowledge?id='+ticket.id,{text:'x',resolved:true})).status,400);
    } finally { child.kill(); }
});
