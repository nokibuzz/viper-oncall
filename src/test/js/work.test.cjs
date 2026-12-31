'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,writeFileSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {records,ticketing,watch,relevant,report}=require('../../../scripts/im-lib/work.cjs');
const {store,upsert,parse}=require('../../../scripts/im-lib/knowledge.cjs');

const tickets={project:'DEMO',sprintField:'cf1',bug:{type:'Bug',sprint:1,impactField:'cf2',fields:{cf3:{value:'No'}}},
    sub:{type:'Sub'},release:{type:'Task',sprint:2,link:'Relates'}};
const form={title:'Lost amounts',description:'Cause: a\nFix: b',impact:'Low',version:'1.0.0'};
function servers(fail={}) {
    const calls=[],branches={master:'base'},ancestors={};
    let next=10;
    const get=async(url,{method,body})=>{
        const path=decodeURIComponent(url.replace(/^https:\/\/[^/]+/,'')),input=body && JSON.parse(body);
        if(method==='POST') calls.push([path,input]);
        const reply=(value,status=200)=>new Response(JSON.stringify(value),{status});
        if(fail.at && path.includes(fail.at) && method==='POST') { fail.at=null; return reply({errors:{x:'refused'}},400); }
        if(path.endsWith('/versions')) return reply([{name:'app-1.0.0'}]);
        if(path.endsWith('/myself')) return reply({accountId:'me'});
        if(path.endsWith('/issue')) return reply({key:'DEMO-'+next++},201);
        if(path.endsWith('/issueLink')) return new Response('',{status:201});
        const created=/branches\?branch=(.+)&ref=(.+)/.exec(path);
        if(created) { branches[created[1]]=created[2]; return reply({},201); }
        const name=/branches\/(.+)$/.exec(path)?.[1];
        if(name) return branches[name] ? reply({commit:{id:branches[name]}}) : reply({},404);
        const refs=/refs\[\]=(.+)&refs\[\]=(.+)/.exec(path);
        return reply({id:(ancestors[refs[2]] ?? []).includes(refs[1]) ? refs[1] : 'base'});
    };
    return {calls,branches,ancestors,get};
}
async function withFiles(run) {
    const dir=mkdtempSync(join(tmpdir(),'work-')),envFile=join(dir,'x.env');
    writeFileSync(envFile,'ATLASSIAN_EMAIL=a@example.org\nJIRA_PAT=p\nT=t\n');
    try { await run(dir,{tickets,jira:{origin:'https://jira.example',envFile},deploy:{url:'https://git.example/',envFile,tokenName:'T',services:'g'}}); }
    finally { rmSync(dir,{recursive:true,force:true}); }
}
test('tickets and branches are created in order and a retry creates nothing twice',()=>withFiles(async(dir,settings)=>{
    const server=servers({at:'issueLink'}),{create}=ticketing(settings,server.get),file=records(join(dir,'w'));
    const work={key:'k',component:'app',tests:[]},save=()=>file.save(work);
    await assert.rejects(create(work,form,save),/Jira HTTP 400 · x: refused/);
    const again=file.load().k;
    assert.deepEqual([again.bug,again.sub,again.release,again.linked],['DEMO-10','DEMO-11','DEMO-12',undefined]);
    await create(again,form,()=>file.save(again));
    const made=server.calls.filter(([path])=>path.endsWith('/issue')).map(([,{fields}])=>fields);
    assert.equal(made.length,3);
    assert.deepEqual([made[0].cf1,made[0].cf2,made[0].cf3,made[0].assignee,made[0].versions],[1,{value:'Low'},{value:'No'},{accountId:'me'},[{name:'app-1.0.0'}]]);
    assert.deepEqual([made[1].summary,made[1].parent],['app',{key:'DEMO-10'}]);
    assert.deepEqual([made[2].cf1,made[2].components],[2,[{name:'app'}]]);
    assert.deepEqual(server.branches,{master:'base','hotfix/DEMO-11':'base','release/DEMO-12':'base'});
    await assert.rejects(create({component:'app'},{...form,version:'9'},()=>{}),/does not exist in Jira/);
    const {origin}=new URL(settings.jira.origin);
    await assert.rejects(ticketing(settings,async url=>{ if(url.startsWith(origin)) throw Error(); return server.get(url,{method:'GET'}); })
        .create({component:'app'},form,()=>{}),/Jira did not answer/);
}));
test('a deployed version counts only when the commit of the fix is in its history',()=>withFiles(async(dir,settings)=>{
    const server=servers(),{create,includes}=ticketing(settings,server.get),work={component:'app'};
    await create(work,form,()=>{});
    await assert.rejects(includes(work,{version:'2',ref:'develop'}),/no commit on hotfix/);
    server.branches['hotfix/DEMO-11']='fix1';
    assert.equal(await includes(work,{version:'2',ref:'develop',sha:'dep'}),null);
    server.ancestors.dep=['fix1'];
    assert.match(await includes(work,{version:'2',ref:'develop',sha:'dep'}),/^hotfix\/DEMO-11 at fix1/);
    delete server.branches['hotfix/DEMO-11'];
    assert.ok(await includes(work,{version:'2',ref:'develop',sha:'dep'}));
    await assert.rejects(includes(work,{version:'2'}),/not known/);
}));
test('no log line means no model, and the stronger model runs only when the cheap one cannot decide',async()=>{
    const run=async(readings,verdicts)=>{
        let clock=0; const used=[],check={since:0,until:600000,steps:'s',environment:'test',version:'1'};
        await watch(check,{problem:'p',changes:'c',classes:['Worker'],models:[{model:'small'},{model:'big'},{model:'person only'}],save(){},
            now:()=>clock,wait:async ms=>{ clock+=ms; },read:async()=>{ const rows=readings.length>1 ? readings.shift() : readings[0]; if(!rows) throw Error(); return rows; },
            model:async(tier,system,prompt)=>{ used.push(tier.model); assert.doesNotMatch(prompt,/me@example/);
                return {costUsd:.01,inputTokens:1,outputTokens:1,result:{verdict:verdicts.shift(),reason:'r',evidence:[]}}; }});
        return [check.status,used,check.reason];
    };
    const line={_time:'t',level:'ERROR',logger_name:'a.Worker',_msg:'Retry me@example.org'};
    assert.deepEqual(await run([[]],[]),['inconclusive',[],'No test case was seen in the logs.']);
    assert.deepEqual((await run([[line],[line,line],[line,line]],['fixed'])).slice(0,2),['fixed',['small']]);
    assert.deepEqual((await run([[line]],['inconclusive','not fixed'])).slice(0,2),['not fixed',['small','big']]);
    assert.deepEqual((await run([null,[line]],['inconclusive','inconclusive'])).slice(0,2),['inconclusive',['small','big']]);
    assert.equal(relevant([line,{...line,level:'INFO',logger_name:'b.Other',_msg:'x'}],['Worker']).hits,1);
    assert.match(relevant([line,line],['Worker']).text,/2x ERROR Worker Retry <email>/);
    assert.match(report({title:'t',bugUrl:'https://b',releaseUrl:'https://r'},[{cause:'c',change:'d'}],{environment:'e',version:'1',at:0,reason:'ok'}),/Cause: c\nFix: d/);
});
test('known problems move to one page per component and nothing a person wrote is lost',async()=>{
    const old='<h2>'; let next=100;
    const pages={1:{title:'root',value:'',parent:'0',version:1},2:{title:'KB',parent:'1',version:3,
        value:'<p>Written by a person</p>'+old+'A</h2><p>Key: <code>panel:errors|app</code></p><p>Status: confirmed &middot; 2026-01-01</p><p>What: x<br />Cause: y</p>'+
            '<h2>Contacts</h2><p>Call Demo</p>'}};
    const order=[];
    const get=async(url,{method,body})=>{
        const id=/pages\/(\d+)/.exec(url)?.[1],input=body && JSON.parse(body);
        if(url.includes('/children')) return Response.json({results:Object.entries(pages).filter(([,one])=>one.parent===id).map(([key,one])=>({id:key,title:one.title}))});
        if(method==='POST') { pages[++next]={title:input.title,value:input.body.value,parent:input.parentId,version:1}; order.push(input.title); return Response.json({id:String(next)}); }
        if(method==='PUT') { assert.equal(input.version.number,pages[id].version+1); Object.assign(pages[id],{value:input.body.value,version:input.version.number}); order.push(input.title); }
        return Response.json({id,spaceId:'1',title:pages[id].title,version:{number:pages[id].version},body:{storage:{value:pages[id].value}}});
    };
    const kb=store({origin:'https://demo.atlassian.net',parentId:'1',title:'KB'},{ATLASSIAN_EMAIL:'d@example.org',JIRA_PAT:'p'},get);
    assert.deepEqual((await kb.read()).map(one=>[one.key,one.component]),[['panel:errors|app','app']]);
    await assert.rejects(kb.save({key:'panel:errors|app',title:'A',status:'draft',text:'z',date:'2026-01-02'}),/already confirmed/);
    assert.equal(order.length,0);
    const {entries,url}=await kb.save({key:'log:worker|X',title:'B',status:'draft',text:'What: `v`\n1. one',date:'2026-01-02'});
    assert.deepEqual(order,['Known problems – app','Known problems – worker','KB']);
    assert.match(url,/pageId=102$/);
    assert.deepEqual(entries.map(one=>[one.component,one.status]),[['app','confirmed'],['worker','draft']]);
    assert.match(pages[2].value,/^<p>Written by a person<\/p><h2>Overview<\/h2>/);
    assert.match(pages[2].value,/<h2>Contacts<\/h2><p>Call Demo<\/p>$/);
    assert.equal(parse(pages[2].value).length,0);
    assert.equal(parse(pages[102].value)[0].text,'What: v\n1. one');
    await kb.save({key:'log:worker|X',title:'B',status:'draft',text:'new',date:'2026-01-03'});
    assert.equal((await kb.read()).length,2);
    assert.equal(pages[2].value.match(/<h2>Overview/g).length,1);
    assert.equal(parse(upsert('',{key:'k',title:'t',status:'draft',text:'See https://x.example/a',date:'2026-01-01'}))[0].text,'See https://x.example/a');
});
