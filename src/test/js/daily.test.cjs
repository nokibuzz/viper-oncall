'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync,statSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {lastDaily,build,minutes,message,dailyDesk,obstacle}=require('../../../scripts/im-lib/daily.cjs');
const {dailySource,demoDaily,validate}=require('../../../scripts/im-lib/daily-source.cjs');

const {teamsChannel,card}=require('../../../scripts/im-lib/teams.cjs');

const hour=3600000,day=24*hour,now=Date.parse('2026-03-31T08:00:00Z'); // Tuesday 10:00 in Belgrade
const settings={timeZone:'Europe/Belgrade',time:'10:00',blockedStatuses:['blocked'],readyStatuses:['pending go live'],quietDays:3};
const since=now-day;
const ticket=(key,extra={})=>({key,title:'Synthetic '+key,url:'https://demo.atlassian.net/browse/'+key,type:'Story',sub:false,status:'In Progress',phase:'work',owner:'Ada',
    points:3,created:now-9*day,updated:now,statusSince:now-hour,moves:[],comments:[],links:[],components:[],...extra});
const says=(text,at,by='Ada',mentions=[])=>({text,at,by,byId:by,mentions});
const raw=extra=>({sprint:null,sprintTickets:[],outside:[],releases:[],waiting:[],incidents:[],closedIncidents:[],people:[],gaps:[],...extra});
const model=(tickets,extra={})=>build(raw({sprintTickets:tickets,...extra}),{...settings,now,since});
const asked=built=>built.questions.map(one=>one.id);

test('changes count from the previous working day, or from the last finished daily after a holiday',()=>{
    const at=text=>Date.parse(text);
    assert.equal(lastDaily(now,settings),at('2026-03-30T08:00:00Z'));
    // Monday looks back to Friday, which is before the change to summer time.
    assert.equal(lastDaily(at('2026-03-30T08:00:00Z'),settings),at('2026-03-27T09:00:00Z'));
    assert.equal(lastDaily(at('2026-03-31T13:00:00Z'),settings),at('2026-03-31T08:00:00Z'));
    assert.equal(lastDaily(now,settings,[now-4*day,now-hour]),now-4*day);
    assert.equal(lastDaily(now,settings,[now-20*day]),at('2026-03-30T08:00:00Z'));
});

test('a blocker comes from the status, a link, a flag or a comment that nobody moved past',()=>{
    const kinds=extra=>model([ticket('A-1',extra)]).families[0].story.blockers.map(one=>one.kind);
    const comment=says('Unable to test, the service is unreachable.',now-5*hour);
    assert.deepEqual(kinds({status:'Blocked',statusSince:now-4*hour,comments:[comment]}),['status']);
    assert.deepEqual(kinds({statusSince:now-6*hour,comments:[comment]}),['comment']);
    assert.deepEqual(kinds({statusSince:now-hour,comments:[comment]}),[]);
    assert.deepEqual(kinds({flagged:true}),['flag']);
    const link={phrase:'02 depends on',key:'B-1',status:'Open',done:false};
    // The same ticket in a link and in a comment is one blocker.
    assert.deepEqual(kinds({links:[link],mentioned:[{key:'B-1',status:'Open',done:false}]}),['link']);
    assert.deepEqual(kinds({links:[{...link,done:true}]}),[]);
    assert.deepEqual(kinds({status:'Closed',phase:'done',links:[link]}),[]);
    for(const text of ['No longer blocked','Unblocked now','It is not blocked']) assert.equal(obstacle.test(text),false,text);
    for(const text of ['Blocked until backfill','can\'t deploy','Čekamo pristup','ne radi okruženje']) assert.equal(obstacle.test(text),true,text);
});

test('each ticket gets at most one question and a blocked story speaks for its sub-tasks',()=>{
    const old=now-20*day, sub=(key,extra)=>ticket(key,{sub:true,type:'Sub-task',parent:{key:'A-1'},owner:null,statusSince:old,...extra});
    assert.deepEqual(asked(model([ticket('A-1',{status:'Blocked',statusSince:old}),sub('A-2')])),['reason:A-1']);
    assert.deepEqual(asked(model([ticket('A-1',{statusSince:old}),sub('A-2')])),['quiet:A-1']);
    assert.deepEqual(asked(model([ticket('A-1',{status:'Open',phase:'todo'}),sub('A-2',{statusSince:now})])),['start:A-1']);
    assert.deepEqual(asked(model([ticket('A-1'),sub('A-2',{phase:'done'})])),['finish:A-1']);
    assert.deepEqual(asked(model([ticket('A-1',{points:null})])),['points:A-1']);
    // A sub-task without an owner belongs to the owner of the story.
    assert.equal(model([ticket('A-1'),sub('A-2')]).families[0].subs[0].person,'Ada');
    assert.deepEqual(asked(model([],{outside:[ticket('A-3'),ticket('A-4',{owner:null,status:'Blocked'})]})),['sprint:A-3']);
    // A blocked sub-task is a question on the main ticket.
    const part=model([ticket('A-1',{contains:'14 sub-RFCs'}),sub('A-2',{status:'Blocked',owner:'Mina'})]), note=message(part,{answers:{},questions:[],tasks:[],release:{items:{}}},'x');
    assert.deepEqual(asked(part),['blocker:A-1']);
    assert.match(note.parts[0].list[0],/^⛔ A-1 · Synthetic A-1 \(14 sub-RFCs\) · Ada\nPart of it: Status Blocked/);
    assert.ok(!JSON.stringify(note).includes('A-2'));
    assert.deepEqual(asked(model([ticket('A-5',{phase:'todo',status:'Open'})])),['idle:Ada']);
});

test('one written update per story replaces the round, and waiting incidents ask what they wait for',()=>{
    const sub=ticket('A-2',{sub:true,parent:{key:'A-1'},owner:'Mina',statusSince:now-20*day});
    assert.deepEqual(asked(model([ticket('A-1'),sub])),['update:A-1']);
    assert.deepEqual(asked(model([ticket('A-1',{comments:[says('Carried over.',now-hour,'Boris')]})])),['update:A-1']);
    const told=model([ticket('A-1'),{...sub,statusSince:now-hour,comments:[says('Mapping done, tests next. id=customer=123',now-hour,'Mina')]}]);
    assert.deepEqual(asked(told),[]);
    const empty={answers:{},questions:[],tasks:[],release:{items:{}}}, stories=message(told,empty,'x','reply').parts.find(one=>one.title==='Updates');
    assert.match(stories.list[0],/A-1 · Ada, Mina · Synthetic A-1\nMapping done, tests next/);
    const waits=(key,extra)=>ticket(key,{title:'Report',status:'Pending 3rd party',statusSince:now-20*day,...extra}), robot={...says('Assigned',now-hour,'Robot'),app:true};
    const built=build(raw({incidents:[waits('I-1',{comments:[robot]}),waits('I-2'),waits('I-3',{owner:null}),waits('I-4',{comments:[says('They answer on Friday.',now-hour)]}),waits('I-5',{status:'Open'})]}),{...settings,now,since,waitingStatuses:['pending 3rd party'],waitDays:5});
    assert.deepEqual(asked(built),['waits:I-1','waits:I-3']);
    assert.match(built.questions[0].text,/Same for I-2\./);
    // The numbers of tickets are not masked in what people should write.
    const same=build(raw({incidents:[waits('HELP-988201'),waits('HELP-988202')]}),{...settings,now,since,waitingStatuses:['pending 3rd party'],waitDays:5});
    assert.match(message(same,{...empty,sentAt:now,asked:same.questions},'x','reply').parts[0].list[0].list[0],/^⏳ HELP-988201 · Report\nComment: what it waits for.* Same for HELP-988202\.$/);
    assert.deepEqual(message(built,empty,'x').parts.find(one=>one.title==='Please answer in the ticket').list.map(one=>one.who),['Ada','Team']);
});

test('a tester is asked on the own sub-task, in work or still to do',()=>{
    const tests=(story,extra)=>model([ticket('A-1',{comments:[says('Built.',now-hour)],...story}),ticket('A-2',{title:'[api] Test the solution',sub:true,parent:{key:'A-1'},owner:'Mina',...extra})]).questions.map(one=>[one.id,one.who,one.text]);
    assert.deepEqual(tests(),[['test:A-2','Mina','Testing: done, left, bugs?']]);
    assert.deepEqual(tests({},{phase:'todo',status:'Open'}).filter(([id])=>id.startsWith('test')),[['test:A-2','Mina','Still Open. Not started, or move to In Progress?']]);
    // An answer such as "not started" counts for a few days.
    assert.deepEqual(tests({},{phase:'todo',status:'Open',comments:[says('Not started.',now-day-hour,'Mina')]}).filter(([id])=>id.startsWith('test')),[]);
    assert.deepEqual(tests({status:'Blocked'}).map(([id,who])=>[id,who]),[['reason:A-1','Ada'],['test:A-2','Mina']]);
    // One question is enough when the same person has the story, and a tester does not answer for the developer.
    assert.deepEqual(tests({comments:[]},{owner:'Ada'}).map(([id])=>id),['update:A-1']);
    assert.deepEqual(tests({comments:[]},{comments:[says('Half done.',now-hour,'Mina')]}).map(([id])=>id),['update:A-1']);
});

test('the second message lists answers and what is open, once, and only after the first',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'daily-')),sent=[],local=text=>Date.parse('2026-03-31T'+text+':00+02:00');
    let at=local('08:59'), tickets=[ticket('A-1'),ticket('A-3',{owner:'Mina'})];
    const open=()=>dailyDesk({source:{read:async()=>raw({sprintTickets:tickets})},file:join(dir,'d.json'),settings:{...settings,time:'09:30',sendAt:'09:00',replyAt:'09:30'},teams:async(note,kind)=>{ sent.push([kind,note]); },clock:()=>at});
    try {
        const desk=open();
        assert.equal(await desk.tick(),false);
        at=local('09:00');
        assert.equal(await desk.tick(),true);
        assert.equal(await desk.tick(),false);
        assert.ok(!sent[0][1].parts.some(one=>one.title==='Updates'));
        tickets=[ticket('A-1',{comments:[says('Export works, tests next.',local('09:10'))]}),ticket('A-3',{owner:'Mina'})];
        at=local('09:30');
        // A restart between the messages keeps the questions.
        const again=open();
        assert.equal(await again.tick(),true);
        assert.equal(await again.tick(),false);
        assert.deepEqual(sent.map(([kind])=>kind),['ask','reply']);
        const reply=sent[1][1];
        assert.match(reply.title,/1 still open/);
        assert.deepEqual([reply.asked,reply.parts.find(one=>one.title.startsWith('Still open')).list],[['Mina'],[{who:'Mina',list:['✍️ A-3 · Synthetic A-3\nComment: what is done, what is next, what you need.']}]]);
        assert.match(reply.parts.find(one=>one.title==='Updates').list[0],/\nExport works, tests next\.$/);
        // Nobody was asked, so there is nothing to reply to.
        rmSync(join(dir,'d.json'));
        assert.equal(await open().tick(),false);
        assert.equal(sent.length,2);
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a question to a person stays open until that person writes',()=>{
    const question=says('@Mina is the index needed?',now-2*hour,'Ada',[{id:'Mina',name:'Mina'}]);
    const open=model([ticket('A-1',{comments:[question]})]).questions;
    assert.equal(open[0].who,'Mina');
    assert.deepEqual(asked(model([ticket('A-1',{comments:[question,says('Yes.',now-hour,'Mina')]})])),[]);
});

test('incidents and releases show what changed and what is not ready',()=>{
    const task=ticket('A-9',{title:'[api, worker] Reports',status:'Open',phase:'todo',links:[{phrase:'relates to',key:'A-1',status:'In Progress',done:false},{phrase:'relates to',key:'A-7',status:'Pending Go Live',done:false}]});
    const built=build(raw({releases:[task],waiting:[ticket('A-7',{status:'Pending Go Live'}),ticket('A-8',{status:'Pending Go Live'}),ticket('A-6',{type:'Release Request'})],
        incidents:[ticket('I-1',{created:now-hour}),ticket('I-2',{moves:[{from:'Open',to:'In Progress',at:now-hour}]}),ticket('I-3')],closedIncidents:[ticket('I-4')]}),{...settings,now,since},{api:'1.2.0'});
    assert.deepEqual(Object.fromEntries(Object.entries(built.incidents).map(([name,list])=>[name,list.map(one=>one.key)])),{fresh:['I-1'],changed:['I-2'],other:['I-3'],closed:['I-4']});
    assert.deepEqual(built.releases.map(one=>[one.key,one.warnings]),[['A-9',['A-1 is In Progress']],['A-8',['no release ticket']],['A-6',[]]]);
    assert.deepEqual(built.releases[0].running,['api 1.2.0']);
});

async function withDesk(run,source=demoDaily(()=>now)) {
    const dir=mkdtempSync(join(tmpdir(),'daily-')),file=join(dir,'daily.json');
    let at=now;
    const open=()=>dailyDesk({source,file,settings,clock:()=>at});
    try { await run(open(),{open,file,move:value=>{ at=value; }}); } finally { rmSync(dir,{recursive:true,force:true}); }
}
test('decisions are kept, own questions return until confirmed and the notes list everything',()=>withDesk(async(desk,{open,file,move})=>{
    await assert.rejects(desk.act('answer',{id:'x',value:'open'}),/read the board first/);
    await desk.read();
    const id=desk.state().model.questions.find(one=>one.key==='DEMO-22').id;
    await desk.act('answer',{id,value:'open',note:'Ask the platform team'});
    await desk.act('ask',{text:'Who joins the demo?',who:'Mina'});
    await desk.act('release',{key:'DEMO-30',today:true,note:'After lunch'});
    await desk.act('release',{owner:'Boris'});
    await desk.act('task',{key:'DEMO-21',title:'Add a test',description:'',person:'Ada'});
    const {notes,record}=desk.state();
    for(const text of ['Unable to test','→ Ask the platform team','Add a test (under DEMO-20)','New: DEMO-1','Resolved or handed over: DEMO-4','Release owner: Boris','→ After lunch']) assert.ok(notes.includes(text),text);
    assert.equal(record.tasks[0].from,'DEMO-21');
    assert.equal(statSync(file).mode & 0o777,0o600);
    await desk.act('finish',{});
    for(const [name,input] of [['answer',{id:'other',value:'open'}],['release',{key:'DEMO-99'}],['release',{owner:'Nobody'}],['task',{key:'DEMO-20',title:'a\nb'}],['ask',{text:' '}]]) await assert.rejects(desk.act(name,input));
    assert.equal(await desk.act('constructor',{}),false);
    move(now+day);
    const next=open();
    await next.read();
    const state=next.state();
    assert.equal(state.model.since,now);
    assert.deepEqual(state.record.questions.map(one=>one.text),['Who joins the demo?']);
    assert.equal(state.model.questions.find(one=>one.id===id).before.note,'Ask the platform team');
    assert.equal(state.record.release.owner,undefined);
}));

const daily={boardId:'7',project:'DEMO',pointsField:'customfield_1',releaseSprint:9,releaseStatuses:['Pending Go Live'],closedIncidentsJql:'project = HELP AND statusCategory = Done',notesParentId:'70'};
const env={ATLASSIAN_EMAIL:'demo@example.org',JIRA_PAT:'fixture'};
function server({fail,page}={}) {
    const calls=[],status=(id,name,key)=>({id,name,statusCategory:{key}});
    const issue={key:'DEMO-1',fields:{summary:'Story',status:status('2','Doing','indeterminate'),assignee:{displayName:'Ada',accountId:'ada'},issuetype:{name:'Story'},created:'2026-03-20T08:00:00Z',updated:'2026-03-31T07:00:00Z',
        customfield_1:5,issuelinks:[],comment:{total:1,comments:[{created:'2026-03-31T07:00:00Z',author:{displayName:'Ada',accountId:'ada'},body:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'See HELP-3 and UTF-8'}]}]}}]}},
        changelog:{total:1,histories:[{created:'2026-03-31T06:00:00Z',author:{displayName:'Ada'},items:[{field:'status',fromString:'Open',toString:'Doing'}]}]}};
    const get=async(url,{method='GET',body})=>{
        const path=url.replace('https://demo.atlassian.net',''),input=body && JSON.parse(body),reply=value=>Response.json(value);
        calls.push([method,path,input]);
        if(fail?.(path,input)) return new Response('{"errorMessages":["refused"]}',{status:400});
        if(path.endsWith('/configuration')) return reply({columnConfig:{columns:[{name:'To Do',statuses:[{id:'1'}]},{name:'Doing',statuses:[{id:'2'}]},{name:'Done',statuses:[{id:'3'}]}]}});
        if(path.includes('/sprint?')) return reply({values:[{id:5,name:'Sprint 5',startDate:'2026-03-30T08:00:00Z',endDate:'2026-04-10T08:00:00Z',originBoardId:7}]});
        if(path.endsWith('/search/jql')) return reply({issues:input.jql.startsWith('sprint in') ? [issue] : []});
        if(path.includes('/issue/HELP-3')) return reply({fields:{status:status('1','Open','new')}});
        if(path.includes('/issue/')) return new Response('{}',{status:404});
        if(path.endsWith('/issue')) return reply({key:'DEMO-2'});
        if(path.includes('/children')) return reply({results:page ? [{id:'71',title:'Daily notes – Sprint 5'}] : []});
        if(path.startsWith('/wiki/api/v2/pages/71?')) return reply({id:'71',version:{number:3},body:{storage:{value:page}}});
        if(path.endsWith('/pages/70')) return reply({spaceId:'s'});
        return reply({id:'71'});
    };
    return {calls,source:dailySource({daily,jira:{origin:'https://demo.atlassian.net',filterId:'8'}},env,get)};
}
test('reading joins the board, its columns, the history and tickets named in comments, and never writes',async()=>{
    const {calls,source}=server({fail:(path,input)=>input?.jql?.startsWith('filter')});
    const read=await source.read({now,since});
    const [one]=read.sprintTickets;
    assert.deepEqual([one.phase,one.column,one.points,one.statusSince,one.moves[0].from],['work','Doing',5,Date.parse('2026-03-31T06:00:00Z'),'Open']);
    assert.deepEqual(one.mentioned.map(other=>other.key),['HELP-3']);
    // One unavailable part is named and the rest is still shown.
    assert.match(read.gaps.join(),/Open incidents could not be read: HTTP 400/);
    assert.ok(calls.every(([method,path])=>method==='GET' || path.endsWith('/search/jql')));
    await assert.rejects(server({fail:(path,input)=>input?.jql?.startsWith('sprint in')}).source.read({now,since}));
});

test('the main ticket of a sub-task is read when it is not on the board, with its number of sub-tasks',async()=>{
    const jqls=[], issue=(key,extra)=>({key,fields:{summary:key,status:{id:'2',name:'Doing',statusCategory:{key:'indeterminate'}},issuetype:{name:'RFC'},created:'2026-03-20T08:00:00Z',updated:'2026-03-31T07:00:00Z',...extra}});
    const source=dailySource({daily,jira:{origin:'https://demo.atlassian.net'}},env,async(url,{body})=>{
        const path=new URL(url).pathname, jql=body && JSON.parse(body).jql;
        if(path.endsWith('/configuration')) return Response.json({columnConfig:{columns:['1','2','3'].map(id=>({name:id,statuses:[{id}]}))}});
        if(path.endsWith('/sprint')) return Response.json({values:[{id:5,name:'S',startDate:'2026-03-30T08:00:00Z',endDate:'2026-04-10T08:00:00Z'}]});
        jqls.push(jql);
        const subtasks=['Sub-RFC','Sub-RFC'].map(name=>({fields:{issuetype:{name}}}));
        return Response.json({issues:jql.startsWith('project = DEMO AND status in (2)') ? [issue('DEMO-9',{issuetype:{name:'Sub-RFC',subtask:true},parent:{key:'DEMO-8',fields:{summary:'Main'}}})] : jql==='key in (DEMO-8)' ? [issue('DEMO-8',{subtasks})] : []});
    });
    const built=build(await source.read({now,since}),{...settings,now,since});
    assert.deepEqual(built.families.map(({story})=>[story.key,story.contains]),[['DEMO-8','2 sub-RFCs']]);
    assert.deepEqual(asked(built),['owner:DEMO-8']);
});

test('a task becomes a sub-task and notes replace only their own day',async()=>{
    const {calls,source}=server({page:'<p>Intro by a person</p><h2>2026-03-31</h2><p>old</p><h2>2026-03-30</h2><p>kept</p>'});
    assert.equal((await source.create({parent:'DEMO-1',title:'T',description:'D',ownerId:'ada'})).key,'DEMO-2');
    assert.deepEqual(calls[0][2].fields.parent,{key:'DEMO-1'});
    const built=build(raw({sprintTickets:[ticket('DEMO-1',{title:'<b>',status:'Blocked'})]}),{...settings,now,since});
    await source.save(minutes(built,{answers:{},questions:[],tasks:[],release:{items:{}}},'2026-03-31'),'Sprint 5');
    const {body,version}=calls.at(-1)[2];
    assert.equal(version.number,4);
    assert.match(body.value,/^<p>Intro by a person<\/p><h2>2026-03-31<\/h2><h3>Stories<\/h3>.*browse\/DEMO-1".*&lt;b&gt;.*<h2>2026-03-30<\/h2><p>kept<\/p>$/);
    assert.ok(!body.value.includes('old'));
});

test('the channel message is by story, masks quotes and is sent once at its time',async()=>{
    const day0={answers:{},questions:[],tasks:[],release:{items:{}}};
    const built=model([ticket('A-1',{status:'Blocked',statusSince:now-hour,comments:[says('Unable to test https://x.example/a?customer=123',now-hour)]}),ticket('A-2',{sub:true,parent:{key:'A-1'},owner:'Mina'})]);
    const {parts}=message(built,day0,'2026-03-31'), later=message(built,day0,'2026-03-31','reply').parts;
    // A story without an update is not repeated in the second message.
    assert.equal(parts[0].title,'Blockers');
    assert.ok(!later.some(one=>one.title==='Updates'));
    assert.match(parts[0].list[0],/^⛔ A-1 · Synthetic A-1 · Ada\nUnable to test/);
    assert.match(parts[1].list[0].list[0],/^🚧 A-1 · Synthetic A-1\nDoes the blocker/);
    assert.ok(!JSON.stringify(parts).includes('customer=123'));
    const sent=[],dir=mkdtempSync(join(tmpdir(),'daily-'));
    let at=now-2*hour;
    try {
        const desk=dailyDesk({source:demoDaily(()=>now),file:join(dir,'d.json'),settings:{...settings,sendAt:'09:55'},teams:async one=>{ sent.push(one); throw Error('HTTP 500'); },clock:()=>at});
        assert.equal(await desk.tick(),false);
        at=now;
        await assert.rejects(desk.tick());
        assert.equal(await desk.tick(),false);
        assert.equal(sent.length,1);
        at=Date.parse('2026-04-04T08:00:00Z'); // Saturday
        assert.equal(await desk.tick(),false);
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a bug is marked in the channel message',()=>{
    const {parts}=message(model(['A-1','A-2'].map((key,index)=>ticket(key,{type:index ? 'Story' : 'Bug',comments:[says('Built.',now-hour)]}))),{answers:{},questions:[],tasks:[],release:{items:{}}},'2026-03-31','reply'), stories=parts.find(one=>one.title==='Updates');
    assert.match(stories.list[0],/^🛠️ 🐞 A-1 /);
    assert.match(stories.list[1],/^🛠️ A-2 /);
    assert.equal(stories.legend,'🛠️ in progress  🐞 bug');
    // The answers find the thread by a text that stands in the title of the questions.
    const both=['ask','reply'].map(kind=>message(model([ticket('A-1')]),{answers:{},questions:[],tasks:[],release:{items:{}}},'2026-03-31',kind));
    assert.ok(both[0].title.includes(both[1].thread));
    assert.equal(card(both[1],'https://demo.atlassian.net/browse/').attachments[0].content.fallbackText,'Daily 2026-03-31');
});

test('Teams gets an adaptive card and only a Teams address is accepted',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'teams-')),envFile=join(dir,'x.env'),calls=[],urls=[];
    writeFileSync(envFile,'GOOD=https://prod-1.westeurope.logic.azure.com/workflows/x?sig=s\nBAD=https://logic.azure.com.example.org/x\n');
    try {
        const channel=urlName=>teamsChannel({envFile,urlName},'https://demo.atlassian.net',async(url,options)=>{ urls.push(url); calls.push(JSON.parse(options.body)); return new Response('',{status:202}); });
        await channel('GOOD')({title:'Daily',parts:[{title:'Stories',list:['AB-1 [x](https://bad.example) *b* https://demo.atlassian.net/browse/AB-2']}]});
        const text=calls[0].attachments[0].content.body[2].text;
        assert.ok(text.includes('[AB-1](https://demo.atlassian.net/browse/AB-1)') && text.includes('\\[x\\]') && text.endsWith(' [AB-2](https://demo.atlassian.net/browse/AB-2)'));
        for(const name of ['BAD','MISSING']) await assert.rejects(channel(name)({title:'',parts:[]}),/webhook address/);
        assert.equal(calls.length,1);
        // The answers go to the workflow that replies in the thread.
        writeFileSync(envFile,'GOOD=https://a.logic.azure.com/x\nTHREAD=https://b.logic.azure.com/x\n');
        const both=teamsChannel({envFile,urlName:'GOOD',replyUrlName:'THREAD'},'https://demo.atlassian.net',async url=>{ urls.push(url); return new Response('',{status:202}); });
        await both({title:'',parts:[]},'ask');
        await both({title:'',parts:[]},'reply');
        assert.deepEqual(urls.slice(1),['https://a.logic.azure.com/x','https://b.logic.azure.com/x']);
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('only allowed people who are asked something are mentioned, once',()=>{
    const note={title:'Daily',asked:['Ada Lovelace','Zoë Boole','Team'],parts:[{title:'Blockers',list:['AB-1 · Ada Lovelace · x']},{title:'Please confirm',list:[{who:'Ada Lovelace',list:['AB-1 · x\na','AB-2 · b']},{who:'Zoë Boole',list:['AB-3 · c']},{who:'Team',list:['AB-4 · d']},'and 2 more']}]};
    const content=settings=>card(note,'https://demo.atlassian.net/browse/',settings).attachments[0].content, ids=one=>one.msteams.entities?.map(({mentioned})=>mentioned.id);
    const all=content({domain:'example.org'});
    assert.deepEqual(ids(all),['ada.lovelace@example.org','zoe.boole@example.org']);
    assert.equal(JSON.stringify(all.body).split('<at>Ada Lovelace</at>').length,2);
    const at=all.body.findIndex(one=>one.text==='👤 <at>Ada Lovelace</at>');
    assert.match(all.body[at+1].text,/^\[AB-1\].* · x$/);
    assert.ok(all.body[at+2].text==='a' && all.body[at+2].isSubtle);
    assert.match(all.body[at+3].text,/^\[AB-2\].* · b$/);
    assert.ok(all.body.some(one=>one.text==='👤 Team') && all.body.at(-1).text==='and 2 more');
    assert.deepEqual(ids(content({domain:'example.org',only:['Ada Lovelace']})),['ada.lovelace@example.org']);
    assert.equal(ids(content()),undefined);
    assert.equal(content().fallbackText,undefined);
    assert.throws(()=>teamsChannel({envFile:'x',urlName:'Y',mentions:{domain:'a b'}},'https://demo.atlassian.net'),/Invalid Teams/);
});

test('an invalid configuration stops at startup',()=>{
    assert.equal(validate({boardId:'1',project:'DEMO'}).time,'10:00');
    for(const bad of [{},{boardId:'1',project:'x y'},{boardId:'1',project:'DEMO',time:'25:00'},{boardId:'1',project:'DEMO',releaseSprint:'9'},{boardId:'1',project:'DEMO',teams:{sendAt:'09:30',replyAt:'09:00'}}]) assert.throws(()=>validate(bad),/Invalid daily/);
});
