'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {findCommand,analyze,seenIn,problemKey,redact,logQuery,runModel}=require('../../../scripts/im-lib/analyze.cjs');
const {parse,upsert,store}=require('../../../scripts/im-lib/knowledge.cjs');

const card=(environment,extra={})=>({identity:'x',problem:'worker · '+environment,scope:['worker',environment,'UNKNOWN'],
    errors:['TimeoutException'],evidence:['thread-1','2026-01-01T10:00:00.000Z'],...extra});
const reply=confidence=>({costUsd:0.01,inputTokens:10,outputTokens:5,result:{summary:'s',cause:'c',steps:['a'],
    verify:'v',missing:[],ourSide:'yes',confidence}});
const settings={extreme:{cli:'codex',model:'strong'}};
async function run(entries,confidences,extra={}) {
    const used=[];
    const result=await analyze({card:card('prod.a'),entries,settings,collect:async()=>'password=hunter2',
        model:async(tier,system,prompt)=>{
            assert.ok(!prompt.includes('hunter2'));
            used.push(tier.model);
            return reply(confidences.shift());
        },...extra});
    return {result,used};
}

test('the same error is one problem across environments, unknown errors are not merged',()=>{
    assert.equal(problemKey(card('prod.a')),problemKey(card('test.b')));
    assert.notEqual(problemKey(card('prod.a',{errors:[]})),problemKey(card('test.b',{errors:[]})));
    assert.notEqual(problemKey(card('prod.a',{errors:['StreamsException']})),problemKey(card('test.b',{errors:['StreamsException']})));
    assert.equal(problemKey(card('prod.a',{errors:['StreamsException','TimeoutException']})),problemKey(card('prod.a')));
});
test('model level follows the knowledge base and the strongest level needs a person',async()=>{
    const key=problemKey(card('prod.a'));
    const entry={key,title:'t',text:'known fix',status:'confirmed'};
    const known=await run([entry],[]);
    assert.deepEqual([known.used,known.result.costUsd,known.result.text],[[],0,'known fix']);
    assert.deepEqual((await run([],['low'])).used,['sonnet']);
    assert.deepEqual((await run([{...entry,status:'draft'}],['high'])).used,['haiku']);
    const low=await run([{...entry,status:'draft'}],['low','low']);
    assert.deepEqual(low.used,['haiku','sonnet']);
    assert.equal(low.result.costUsd,0.02);
    const stronger=await run([],['high'],{stronger:true,level:1});
    assert.deepEqual([stronger.used,stronger.result.canEscalate],[['strong'],false]);
});
test('secrets and personal values are masked before a model sees them',()=>{
    const masked=redact('Authorization: Bearer abcdefgh12345678 {"customerId":"998877","email":"a.b@example.org"} '+
        'https://user:pw@example.org/x?token=zzz 10.1.2.3 4111 1111 1111 1111 NullPointerException');
    for(const value of ['abcdefgh12345678','998877','a.b@example.org','user:pw','zzz','10.1.2.3','4111'])
        assert.ok(!masked.includes(value),value);
    assert.ok(masked.includes('NullPointerException'));
    const packages='jackson-databind@2.10.5 netty-codec@4.1.130.Final axios@1.12.2';
    assert.equal(redact(packages),packages);
    assert.equal(redact('offset=12345678 account 12345678'),'offset=12345678 account <number>');
});
test('log evidence is bounded to one scope and a short window',()=>{
    const q=logQuery('demo',card('prod.a'));
    assert.match(q.query,/environment="prod.a"\} service_name:="worker" thread_name:="thread-1"/);
    assert.equal(q.start,'2026-01-01T09:59:30.000Z');
    assert.throws(()=>logQuery('demo',card('.*"')));
    // A thread name ending in a number must not be read as a time, on old or new cards.
    assert.equal(logQuery('demo',card('prod.a',{evidence:['app-StreamThread-1','2026-01-01T10:00:00.000Z']})).start,
        '2026-01-01T09:59:30.000Z');
});
test('models run without tools',async()=>{
    let seen;
    await runModel({cli:'claude',model:'haiku'},'sys','prompt',async(command,args,input)=>{
        seen={command,args,input};
        return JSON.stringify({structured_output:reply('high').result,total_cost_usd:0.01,usage:{}});
    });
    assert.equal(seen.command,'claude');
    assert.equal(seen.args[seen.args.indexOf('--tools')+1],'');
    assert.ok(seen.args.includes('--strict-mcp-config'));
});
test('knowledge entries round trip and a draft never replaces a confirmed one',()=>{
    const entry={key:'log:a|X',title:'Title <1>',status:'confirmed',text:'Line one\nLine two',date:'2026-01-01'};
    const page=upsert('<p>intro</p>',entry);
    assert.deepEqual(parse(page),[{key:'log:a|X',title:'Title <1>',status:'confirmed',date:'2026-01-01',seen:'',text:'Line one\nLine two'}]);
    assert.throws(()=>upsert(page,{...entry,status:'draft'}));
    assert.equal(parse(upsert(page,{...entry,key:'jira:A-1',status:'draft'})).length,2);
});
test('the knowledge page is created once, then updated with the next version',async()=>{
    let page;
    const calls=[];
    const get=async(url,options)=>{
        calls.push(options.method);
        if(url.includes('/children')) return Response.json({results:page?[{id:'9',title:'KB'}]:[]});
        if(options.method==='GET') return Response.json(url.includes('/pages/9') ?
            {id:'9',version:{number:page.version},body:{storage:{value:page.value}}} : {spaceId:'1'});
        const body=JSON.parse(options.body);
        page={value:body.body.value,version:body.version?.number ?? 1};
        return Response.json({id:'9'});
    };
    const kb=store({origin:'https://demo.atlassian.net',parentId:'42',title:'KB',single:true},
        {ATLASSIAN_EMAIL:'demo@example.org',JIRA_PAT:'fixture'},get);
    await kb.save({key:'k1',title:'one',status:'draft',text:'a',date:'2026-01-01'});
    await kb.save({key:'k2',title:'two',status:'draft',text:'b',date:'2026-01-01'});
    assert.equal(page.version,2);
    assert.deepEqual((await kb.read()).map(e=>e.key),['k1','k2']);
    assert.equal(calls.filter(m=>m==='POST').length,1);
});
test('a saved entry states how many similar events share the problem',()=>{
    const cards=[card('prod.a'),card('prod.a'),card('test.b'),card('test.b',{errors:['PSQLException']})];
    assert.equal(seenIn(cards,problemKey(card('prod.a'))),'worker · prod.a (2 similar events), worker · test.b (1 event)');
    const page=upsert('',{key:'k',title:'t',status:'draft',text:'What: x',date:'2026-01-01',seen:'worker · prod.a (2 similar events)'});
    assert.match(page,/Seen in: worker/);
    assert.equal(parse(page)[0].text,'What: x');
});
test('a ticket from a playbook reporter starts with the cheap model and sees the playbook',async()=>{
    const entries=[{key:'playbook:scan',title:'Dependency updates',status:'draft',text:'bump the parent version',reporter:'scanner'}];
    const used=[];
    await analyze({card:{identity:'A-1',problem:'A-1 · finding',reporter:'scanner'},entries,settings,collect:async()=>'x',
        model:async(tier,system,prompt)=>{ used.push(tier.model); assert.match(prompt,/bump the parent version/); return reply('high'); }});
    assert.deepEqual(used,['haiku']);
});
test('a client outside PATH is still found and a missing one is named',async()=>{
    const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=require('node:fs');
    const {join}=require('node:path');
    const home=mkdtempSync(join(require('node:os').tmpdir(),'im-home-'));
    try {
        mkdirSync(join(home,'.local','bin'),{recursive:true});
        writeFileSync(join(home,'.local','bin','im-fake-client'),'#!/bin/sh\n',{mode:0o755});
        assert.equal(findCommand('im-fake-client','/usr/bin',home),join(home,'.local','bin','im-fake-client'));
        assert.equal(findCommand('im-absent-client','/usr/bin',home),null);
    } finally { rmSync(home,{recursive:true,force:true}); }
    await assert.rejects(analyze({card:card('prod.a'),entries:[],settings:{styleFile:'/nonexistent/style.md'},
        collect:async()=>'x',model:async()=>reply('high')}),error=>error.reason==='style file not found');
});
