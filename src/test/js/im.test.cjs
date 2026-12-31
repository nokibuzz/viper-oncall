'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {eye, tone, see, dismiss, visible, environmentLines, overnight, due, review, makeState, acknowledge, unread, lookup, shouldBeep} = require('../../../scripts/im-lib/review.cjs');
const {migrate} = require('../../../scripts/im-lib/migrate.cjs');
const {jiraBoard, confluenceIndex} = require('../../../scripts/im-lib/sources.cjs');
const t = Date.parse('2026-03-30T08:00:00Z');
const day = 86400000;
const config = {timeZone:'Europe/Belgrade',workStart:'09:00',workEnd:'17:00',staleDays:5,
    waitingStatuses:['pending confirmation','pending rfc','pending 3rd party','done'],criticalPriorities:['highest']};
const issue = (key, extra={})=>({key,title:'Synthetic incident',status:'Open',statusId:'1',closed:false,
    created:t-10*day,updated:t-day,statusSince:t-6*day,assigned:true,severity:'Medium',...extra});

test('full review checks Confluence, skips paused sources and leaves Jira polling independent',async()=>{
    const state=makeState();
    const sources={Confluence:async()=>({links:[{title:'IM',url:'https://demo.atlassian.net/wiki/pages/viewpage.action?pageId=42'}]}),
        Grafana:async()=>assert.fail('paused'), 'Incident Board':async()=>({issues:[]})};
    await review(state,sources,{...config,pausedSources:['Grafana']},{now:t,scope:'board'});
    assert.equal(state.coverage.Confluence.status,'not configured');
    assert.equal(state.last.sourceReads,1);
    await review(state,sources,{...config,pausedSources:['Grafana']},{now:t,scope:'all'});
    assert.equal(state.coverage.Confluence.links[0].title,'IM');
    assert.equal(state.coverage.Grafana.status,'paused');
    assert.equal(state.last.sourceReads,2);
});

test('Confluence uses Jira credentials and lists only current child pages',async()=>{
    const auth = {ATLASSIAN_EMAIL:'demo@example.org',JIRA_PAT:'fixture'};
    const get=async (url,options)=>{
        assert.equal(options.headers.authorization,'Basic '+Buffer.from('demo@example.org:fixture').toString('base64'));
        assert.equal(options.redirect,'error');
        return Response.json(url.endsWith('/42') ? {id:'42',title:'IM'} :
            {results:[{id:'43',title:'Runbook',status:'current'},{id:'44',title:'Draft',status:'draft'}]});
    };
    const result=await confluenceIndex({origin:'https://demo.atlassian.net',parentId:'42'},auth,get);
    assert.deepEqual(result.links.map(x=>x.title),['IM','Runbook']);
    await assert.rejects(confluenceIndex({origin:'https://demo.atlassian.net',parentId:'42'},auth,
        async()=>new Response('',{status:403})),/HTTP 403/);
});

test('overnight cutoff follows local time across daylight saving and the weekend',()=>{
    assert.equal(new Date(overnight(t,config.timeZone)).toISOString(),'2026-03-29T14:00:00.000Z');
    assert.equal(new Date(overnight(Date.parse('2026-10-25T10:00:00Z'),config.timeZone)).toISOString(),
        '2026-10-24T14:00:00.000Z');
});
test('checks run at their intervals and missed work is coalesced after sleep',()=>{
    const m=60000, intervals={board:30*m,signals:60*m,all:120*m};
    const times={board:t,signals:t,all:t};
    for (const [minutes,expected] of [[29,null],[30,'board'],[60,'both'],[120,'all'],[300,'all'],[480,null]])
        assert.equal(due(times,t+minutes*m,intervals,config),expected);
    assert.equal(due(times,t+6*day,intervals,config),null); // Sunday
});
test('reports new unassigned, overdue eligible and changed issues independently of a missing source',async()=>{
    const state=makeState();
    const rows=[
        issue('NEW-1',{assigned:false,created:t-60,statusSince:t-60,updated:t-60,severity:'Unknown'}),
        issue('OLD-2',{updated:t-60}), // comment does not reset time in status
        issue('OLD-3',{status:'Pending Confirmation'}),
        issue('OLD-4',{status:'Pending RFC'}),
        issue('OLD-5',{closed:true,assigned:false}),
        issue('OLD-6',{statusSince:t-5*day}),
        issue('OLD-7',{status:'Done'}),
        issue('NEW-8',{statusSince:t-1,updated:t-1}),
        issue('OLD-9',{statusSince:undefined,severity:'Highest'})
    ];
    const sources={'Incident Board':async()=>({issues:rows}),
        VictoriaLogs:async()=>{throw Error('down');}};
    const r=await review(state,sources,config,{now:t});
    assert.deepEqual(r.map(e=>e.identity),['NEW-1','OLD-2','NEW-8','OLD-9']);
    assert.equal(r[0].severity,'Unknown');
    assert.equal(r[1].reasons[0],'Same status for over 5 days');
    assert.equal(state.coverage.VictoriaLogs.status,'unavailable');
    assert.equal(state.cursors.VictoriaLogs,undefined);
    assert.equal(state.last.costUsd,0);
    assert.equal(state.last.modelCalls,0);
});
test('duplicate run stays acknowledged and new evidence requires another acknowledgement',async()=>{
    const state=makeState();
    const logEvent={service:'demo-worker',thread:'listener',category:'UNKNOWN',signals:['processing'],
        times:[new Date(t-1000).toISOString()]};
    const sources={VictoriaLogs:async()=>({partial:false,reports:[{environment:'prod.west',events:[logEvent]}]})};
    const [first]=await review(state,sources,config,{now:t,scope:'signals'});
    assert.equal(first.action,'Inform the IM. Review the log around this time.');
    assert.equal(unread(state),true);
    assert.equal(shouldBeep(state,t+9999,t),false);
    assert.equal(shouldBeep(state,t+10000,t),true);
    assert.equal(acknowledge(state,first.id,t+1),true);
    assert.equal(unread(state),false);
    assert.equal(shouldBeep(state,t+20000,t),false);
    assert.deepEqual(await review(state,sources,config,{now:t+1000,scope:'signals'}),[]);
    assert.equal(unread(state),false);
    // New evidence adds a shutdown to the same observation.
    logEvent.signals=['processing','shutdown'];
    logEvent.times=[...logEvent.times,new Date(t).toISOString()];
    const [second]=await review(state,sources,config,{now:t+5000,scope:'signals'});
    assert.notEqual(first.id,second.id);
    assert.equal(unread(state),true);
});
test('partial Victoria result preserves the last successful cursor',async()=>{
    const state=makeState();
    state.cursors.VictoriaLogs=t-1000;
    await review(state,{VictoriaLogs:async()=>({reports:[],partial:true})},config,{now:t,scope:'signals'});
    assert.equal(state.coverage.VictoriaLogs.status,'partial');
    assert.equal(state.cursors.VictoriaLogs,t-1000);
});
test('known runbooks require a single exact match and retain the revision',()=>{
    const card={identity:'sample',scope:['worker','prod.west','NULL_MAPPING']};
    const runbook={scope:card.scope,url:'https://example.org/runbook',check:'Verify producer schema.',version:'3'};
    assert.equal(lookup(card,[runbook]).version,'3');
    assert.equal(lookup(card,[{...runbook,scope:['worker','test','NULL_MAPPING']}]),null);
    assert.equal(lookup(card,[runbook,runbook]),null);
});
test('read-only board query and real last transition are used for stale age',async()=>{
    const sample={key:'DEMO-1',fields:{summary:'Demo incident',status:{id:'3',name:'Open'},assignee:null,
        created:new Date(t-10*day).toISOString(),updated:new Date(t-1000).toISOString()}};
    const transition=t-6*day;
    const fetch=async (url,options)=>{
        assert.equal(options.redirect,'error');
        if(url.endsWith('/search/jql')){
            const body=JSON.parse(options.body);
            assert.equal(body.jql,'filter = 42 ORDER BY updated DESC');
            assert.ok(body.fields.includes('assignee'));
            return Response.json({isLast:true,issues:[sample]});
        }
        assert.equal(options.method,'GET');
        return Response.json({startAt:0,total:2,values:[
            {created:new Date(transition).toISOString(),items:[{field:'status',to:'3'}]},
            {created:new Date(t-1000).toISOString(),items:[{field:'summary'}]}
        ]});
    };
    const result=await jiraBoard({origin:'https://demo.atlassian.net',filterId:'42'},
        {ATLASSIAN_EMAIL:'demo@example.org',JIRA_PAT:'fixture'}, {...config,now:t,since:t-day},fetch);
    assert.equal(result.issues[0].statusSince,transition);
    assert.equal(result.issues[0].assigned,false);
    assert.equal(result.partial,false);
});
test('each environment keeps its own status and cursor, new ones start at the overnight cutoff',async()=>{
    const state=makeState();
    state.cursors['VictoriaLogs/prod.west']=t-3600000;
    const starts={};
    const sources={VictoriaLogs:async({sinceFor})=>{
        for(const name of ['prod.west','test.west','test.east']) starts[name]=sinceFor(name);
        return {partial:true,reports:[{environment:'prod.west',events:[]},
            {environment:'test.west',failed:'timeout',events:[]},{environment:'test.east',truncated:true,events:[]}]};
    }};
    await review(state,sources,config,{now:t,scope:'signals'});
    assert.equal(starts['prod.west'],t-3600000-600000);
    assert.equal(starts['test.west'],overnight(t,config.timeZone));
    const {status,environments}=state.coverage.VictoriaLogs;
    assert.equal(status,'partial');
    assert.deepEqual(Object.values(environments).map(e=>e.status),['checked','unavailable','partial']);
    assert.equal(environments['test.west'].reason,'timeout');
    assert.equal(state.cursors['VictoriaLogs/prod.west'],t);
    assert.equal(state.cursors['VictoriaLogs/test.west'],undefined);
    assert.equal(state.cursors['VictoriaLogs/test.east'],undefined);
    assert.deepEqual(environmentLines(environments),
        ['PROD · west checked','TEST · west unavailable (timeout) · east partial']);
    await review(state,{VictoriaLogs:async()=>{throw new TypeError('fetch failed');}},config,{now:t+1,scope:'signals'});
    assert.equal(state.coverage.VictoriaLogs.reason,'network');
    assert.equal(state.coverage.VictoriaLogs.environments['prod.west'].status,'unavailable');
    assert.equal(state.cursors['VictoriaLogs/prod.west'],t);
});
test('waiting and closed tickets leave the list and dismissal lasts until the status changes',async()=>{
    const state=makeState();
    let rows=[issue('A-1',{assigned:false}),issue('A-2',{assigned:false}),issue('A-3',{assigned:false,component:'billing'})];
    const sources={'Incident Board':async()=>({issues:rows,partial:false})};
    const run=at=>review(state,sources,config,{now:at,scope:'board'});
    const shown=()=>state.cards.filter(visible).map(c=>c.identity);
    const first=await run(t);
    assert.equal(first[2].component,'billing');
    assert.equal(dismiss(state,first[1].id),true);
    assert.equal(dismiss(state,'missing'),false);
    rows=[{...rows[0],status:'Pending 3rd party',statusId:'9'},rows[1],{...rows[2],closed:true}];
    assert.deepEqual(await run(t+1),[]);
    assert.deepEqual(shown(),[]);
    assert.equal(unread(state),false);
    rows=[issue('A-1',{assigned:false}),{...rows[1],statusId:'2'}];
    await run(t+2);
    assert.deepEqual(shown().sort(),['A-1','A-2']);
    // A partial read proves nothing about a missing ticket.
    rows=[];
    await review(state,{'Incident Board':async()=>({issues:[],partial:true})},config,{now:t+3,scope:'board'});
    assert.equal(shown().length,2);
});
test('the eye follows place and urgency and closes only when everything was read',async()=>{
    const state=makeState();
    assert.equal(eye(state,config),'unknown');
    const event={service:'worker',thread:'t',category:'UNKNOWN',signals:['processing'],times:[new Date(t-1000).toISOString()]};
    const read=(prodStatus,reports)=>review(state,{VictoriaLogs:async()=>({partial:false,reports:[
        {environment:'prod.west',events:reports[0],failed:prodStatus},{environment:'test.west',events:reports[1]}]})},
        config,{now:t,scope:'signals'});
    await read(undefined,[[],[]]);
    assert.equal(eye(state,config),'closed');
    const [low]=await read(undefined,[[],[event]]);
    assert.deepEqual([tone(low,state,config),eye(state,config)],['other','open']);
    const [high]=await read(undefined,[[{...event,service:'other'}],[]]);
    assert.deepEqual([tone(high,state,config),eye(state,config)],['prod','prod']);
    const [stopped]=await read(undefined,[[{...event,service:'third',signals:['shutdown']}],[]]);
    assert.deepEqual([tone(stopped,state,config),eye(state,config)],['prod-high','urgent']);
    const ticket=severity=>tone({source:'Incident Board',severity},state,config);
    assert.deepEqual(['Highest','High','Unknown'].map(ticket),['prod-high','ticket','ticket']);
    // Seen stops the pulse and nothing else.
    assert.deepEqual([see(state,stopped.id,t+1),see(state,'missing')],[true,false]);
    assert.deepEqual([stopped.seenAt,stopped.readAt,eye(state,config)],[t+1,null,'urgent']);
    for(const card of [low,high,stopped]) acknowledge(state,card.id);
    assert.equal(eye(state,config),'closed');
    // Production that could not be read is not reported as quiet.
    await read('timeout',[[],[]]);
    assert.equal(eye(state,config),'unknown');
});
test('saved Serbian state moves to English without ticket cards returning as new',async()=>{
    const state=makeState();
    const sources={'Incident Board':async()=>({issues:[issue('A-1',{assigned:false,statusSince:t-10*day})]})};
    await review(state,sources,config,{now:t,scope:'board'});
    const current=state.cards[0];
    const old={...current,id:'old',readAt:t,action:'Dodeli vlasnika i proveri uticaj.',
        reasons:['Bez vlasnika','Isti status duže od 5 dana'],
        revision:['Bez vlasnika','Isti status duže od 5 dana',...current.revision.slice(2)]};
    const saved={...state,version:1,cards:[old],drafts:{old:'draft'},coverage:{'Incident Board':{status:'provereno'}}};
    const moved=migrate(saved);
    assert.equal(moved.cards[0].id,current.id);
    assert.equal(moved.cards[0].action,current.action);
    assert.equal(moved.drafts[current.id],'draft');
    assert.equal(moved.coverage['Incident Board'].status,'checked');
    assert.deepEqual(await review(moved,sources,config,{now:t+1,scope:'board'}),[]);
});
