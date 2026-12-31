'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {grafana}=require('../../../scripts/im-lib/grafana.cjs');
const {filterOf,countQuery,linesQuery,breakdownQueries,worth}=require('../../../scripts/im-lib/panels.cjs');
const {groupsOf,groupIndex,place,validate}=require('../../../scripts/im-lib/environments.cjs');
const {review,makeState,solution,tone,see,eye,acknowledge,dismiss,restore,recover,hiddenTickets}=require('../../../scripts/im-lib/review.cjs');
const {problemKey,related,seenIn}=require('../../../scripts/im-lib/analyze.cjs');

const environments=[{name:'PROD',members:['live1.a','live1.b']},{name:'NON-PROD',members:['test1.a','stage1.a']}];
const settings={timeZone:'Etc/UTC',environments,criticalPriorities:[]};
const reply=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const panel='{team="t", environment=~"${environment}"} ("A | B" OR `x|y`) | stats by (_time:${step}) count()';
function fake({rules=[],series=[],detail={}},calls=[]) {
    return async()=>({close:async()=>{},callTool:async({name,arguments:args})=>{
        calls.push([name,args.operation].filter(Boolean).join(' '));
        if(name==='get_datasource') return reply({name:'metrics'});
        if(name==='get_dashboard_panel_queries') return reply([{title:'Errors',query:panel}]);
        if(name==='query_prometheus') return reply({data:series});
        return reply(args.operation==='get' ? detail[args.rule_uid] ?? {} : rules);
    }});
}
const config={name:'prod',environment:'PROD',webUrl:'https://grafana.example.invalid',alertFolder:'team'};
const row=(environment,hits)=>({environment,service_name:'api',hits:String(hits)});

test('firing rules carry their reason and rules failing on one data source are one problem',async()=>{
    const calls=[];
    const down={data:[{datasourceUid:'d1'},{datasourceUid:'-100'}],last_error:'[x.y] failed: Get "http://10.0.0.1/q": i/o timeout'};
    const data=await grafana([{...config,checks:[{title:'Down',datasource:'d',expr:'up==0'}]}],fake({rules:[
        {uid:'a',title:'Lag',state:'firing',health:'ok',labels:{service:'api'},annotations:{message:'See https://wiki.example.invalid/x now'}},
        {uid:'b',title:'One',state:'firing',health:'error'},{uid:'c',title:'Two',state:'normal',health:'error'},
        {uid:'q',title:'QA lag',state:'normal',health:'error',labels:{environment:'nonprod'}},
        {uid:'d',title:'Quiet',state:'normal',health:'ok'}],series:[{metric:{app:'worker'}}],
        detail:{a:{alerts:[{state:'Alerting',activeAt:'2026-01-01T10:00:00Z',labels:{topic:'orders'}}]},b:down,c:down,q:down}},calls));
    const [alert,broken,test,check]=data.signals;
    assert.equal(data.signals.length,4);
    assert.match(alert.reason,/since 2026-01-01 10:00 UTC/);
    assert.equal(alert.runbook,'https://wiki.example.invalid/x');
    assert.ok(alert.evidence.includes('topic orders'));
    assert.match(broken.problem,/2 alert rules cannot read "metrics"/);
    assert.match(broken.evidence[0],/i\/o timeout/);
    assert.ok(!broken.evidence[0].includes('10.0.0.1'));
    assert.equal(test.environment,'nonprod');
    assert.equal(check.environment,'PROD');
    assert.ok(calls.every(call=>/^(alerting_manage_rules (list|get)|query_prometheus|get_datasource)$/.test(call)));
});
test('a panel keeps its own filter and is only counted',()=>{
    assert.equal(filterOf(panel),'{team="t", environment=~"${environment}"} ("A | B" OR `x|y`)');
    assert.equal(countQuery(filterOf(panel),['live1.a','test1.a']),'{team="t", environment=~"live1\\\\.a|test1\\\\.a"} ("A | B" OR `x|y`)'+
        ' | stats by (environment, service_name) count() as hits, max(_time) as last | sort by (hits desc) | limit 500');
    assert.match(linesQuery(filterOf(panel),'live1.a','api'),/^\{[^}]*\} service_name:="api" \(\("A \| B" OR `x\|y`\)\) \| fields/);
    assert.match(breakdownQueries(filterOf(panel),'live1.a','api')[0][1],/service_name:="api" .*stats by \(_time:1h\)/);
    assert.throws(()=>countQuery(filterOf(panel),['x"} or {']),/Unsupported/);
    assert.throws(()=>countQuery(filterOf(panel),[]),/Unsupported/);
    assert.throws(()=>countQuery('{a="${other}", environment=~"${environment}"}',['live1.a']),/Unsupported/);
    assert.throws(()=>linesQuery(filterOf(panel),'live1.a','x" or *'),/Invalid/);
    assert.deepEqual([worth('any',1,900),worth('any',0,0),worth('rise',49,0),worth('rise',50,20),worth('rise',90,50)],[true,false,false,true,false]);
});
test('panel counts become signals only when they are worth a look, and gaps are reported',async()=>{
    const panels=[{title:'Errors',label:'Logged errors'},{title:'Gone',rule:'any'}];
    const run=count=>grafana([{...config,dashboard:'d',panels}],fake({}),{groups:environments,now:1e12,count});
    const good=await run(async jobs=>{
        assert.equal(jobs.length,2);
        assert.equal(jobs[0].end-jobs[0].start,86400000);
        assert.equal(jobs[1].end,jobs[0].start);
        return [{rows:[row('live1.a',500),row('test1.a',60)]},{rows:[row('live1.a',700),row('test1.a',420)]}];
    });
    assert.deepEqual(good.signals.map(s=>[s.problem,s.environment,s.count]),[['api · Logged errors','live1.a',500]]);
    assert.equal(good.signals[0].surge,true);
    assert.match(good.signals[0].reason,/500 in 24 h, usual day 100/);
    assert.match(good.signals[0].link,/var-environment=live1\.a%7Clive1\.b$/);
    assert.match(good.gaps[0].text,/"Gone": not on the dashboard/);
    const bad=await run(async()=>[{failed:'timeout'},{rows:[]}]);
    assert.deepEqual(bad.signals,[]);
    assert.ok(bad.gaps.some(gap=>/timeout/.test(gap.text)));
});
test('one unreachable Grafana leaves the other one and is named as a gap',async()=>{
    const open=one=>one.name==='test' ? Promise.reject(Error('Grafana HTTP 401')) : fake({})();
    const data=await grafana([config,{...config,name:'test',environment:'NON-PROD'}],open);
    assert.deepEqual(data.gaps.map(gap=>gap.text),['test: HTTP 401']);
    assert.equal(data.partial,true);
    await assert.rejects(grafana([config],()=>Promise.reject(Error('down'))),/down/);
});
test('production comes first, then tickets, then the other environments',()=>{
    assert.deepEqual(['live1.b',undefined,'stage1.a','NON-PROD','nonprod','other'].map(e=>place(environments,e)),[
        {group:'PROD',rank:0},{group:'Tickets',rank:1},{group:'NON-PROD',site:'STAGE1',rank:101},
        {group:'NON-PROD',rank:199},{group:'NON-PROD',rank:199},{group:'OTHER',rank:9999}]);
    assert.equal(groupIndex(environments,'live1.new'),0);
    assert.deepEqual(groupsOf({},{'prod.x':1,'test.x':1,'prod.y':1}).map(g=>[g.name,g.members.length]),[['PROD',2],['TEST',1]]);
    assert.throws(()=>validate([{name:'PROD',members:['a|b']}]));
});
test('a Grafana card has the tone of production, leaves when resolved and returns unread',async()=>{
    const state=makeState();
    let signals=[{id:'prod/panel/errors/live1.a/api',revision:['panel'],issueKey:'panel:errors|api',problem:'api · Errors',environment:'live1.a',
        component:'api',severity:'Unknown',reason:'10 in 24 h',count:10,evidence:[]}], gaps=[];
    const sources={Grafana:async()=>({signals,gaps,partial:gaps.length>0,links:[]})};
    const run=()=>review(state,sources,settings,{scope:'signals'});
    const [card]=await run();
    assert.deepEqual([tone(card,state,settings),eye(state,settings),problemKey(card)],['prod','prod','panel:errors|api']);
    see(state,card.id);
    acknowledge(state,card.id);
    assert.equal(eye(state,settings),'closed');
    const before=signals;
    signals=[{...before[0],count:15,reason:'15 in 24 h'}];
    await run();
    assert.deepEqual([card.reasons[0],card.readAt===null],['15 in 24 h',false]);
    signals=[{...before[0],count:20}];
    await run();
    // News again, so it is unseen again as well.
    assert.deepEqual([card.readAt,card.seenAt],[null,undefined]);
    acknowledge(state,card.id);
    // An unread production source hides nothing and does not close the eye.
    signals=[]; gaps=[{prefix:'prod/',environment:'PROD',text:'prod: timeout'}];
    await run();
    assert.deepEqual([card.hiddenAt,eye(state,settings)],[undefined,'unknown']);
    gaps=[{prefix:'test/',environment:'NON-PROD',text:'test: timeout'}];
    await run();
    assert.ok(card.hiddenAt);
    assert.equal(eye(state,settings),'closed');
    signals=before; gaps=[];
    assert.deepEqual(await run(),[]);
    assert.deepEqual([card.hiddenAt,card.readAt],[undefined,null]);
});
test('urgency follows what fails now, and the place only chooses the color',()=>{
    const of=(environment,more)=>tone({source:'Grafana',severity:'Unknown',environment,revision:['panel'],...more},makeState(),settings);
    assert.deepEqual([of('live1.a'),of('test1.a')],['prod','other']);
    for(const more of [{surge:true},{clients:{stopped:1}},{revision:['firing']},{severity:'P1',revision:['firing']},{severity:'High'}])
        assert.deepEqual([of('live1.a',more),of('test1.a',more)],['prod-high','other-high']);
    // A stated low severity wins over the firing state.
    assert.equal(of('live1.a',{severity:'P4',revision:['firing']}),'prod');
});
test('a shutdown can be settled only while all clients run, and returns after a new one',async()=>{
    const clients={datasource:'d',expr:'q',component:'svc',environment:'env',running:'2'};
    const states=(...rows)=>rows.map(([state,value])=>({metric:{svc:'api',env:'live1.a',state},value:[1,String(value)]}));
    const state=makeState();
    let series=states(['2',4]), last='2026-01-01T10:00:00Z', hits=1;
    const sources={Grafana:({now})=>grafana([{...config,dashboard:'d',panels:[{title:'Errors',rule:'any',clients}]}],fake({series}),
        {groups:environments,now,count:async()=>[{rows:[{...row('live1.a',hits),last},{...row('test1.a',1),last}]},{rows:[]}]})};
    const run=now=>review(state,sources,settings,{scope:'signals',now});
    const t=Date.parse('2026-01-01T12:00:00Z');
    await run(t);
    const card=state.cards.find(one=>one.environment==='live1.a'), other=state.cards.find(one=>one.environment==='test1.a');
    assert.match(card.reasons[0],/all 4 clients RUNNING now/);
    assert.match(recover(state,other.id,t),/not known/);
    assert.match(recover(state,card.id,t+21*60000),/old/);
    assert.equal(recover(state,card.id,t),null);
    await run(t+1);
    assert.ok(card.recovered);
    assert.deepEqual(hiddenTickets(state).map(one=>one.key),[card.identity]);
    assert.equal(restore(state,card.identity),true);
    assert.equal(recover(state,card.id,t+1),null);
    // The count stays the same when an old event leaves the day, so the time decides.
    last='2026-01-01T12:30:00Z';
    await run(t+2);
    assert.deepEqual([card.recovered,card.readAt],[undefined,null]);
    assert.equal(recover(state,card.id,t+2),null);
    series=states(['2',3],['5',1]);
    await run(t+3);
    assert.deepEqual([card.recovered,card.readAt],[undefined,null]);
    assert.match(card.reasons[0],/1 of 4 clients NOT RUNNING now/);
    assert.match(recover(state,card.id,t+3),/still a problem/);
    series=[];
    await run(t+4);
    assert.equal(card.clients,null);
    assert.match(recover(state,card.id,t+4),/not known/);
});
test('a shutdown that is over is not listed, a stopped client or another error is',async()=>{
    const clients={datasource:'d',expr:'q',component:'svc',environment:'env',running:'2',stop:'STOP'};
    const states=(...rows)=>rows.map(([state,value])=>({metric:{svc:'api',env:'live1.a',state},value:[1,String(value)]}));
    const state=makeState();
    let series=states(['2',4]), last='2026-01-01T10:00:00Z', hits=2, stops='1';
    const sources={Grafana:({now})=>grafana([{...config,dashboard:'d',panels:[{title:'Errors',rule:'any',clients}]}],fake({series}),
        {groups:environments,now,count:async jobs=>{
            assert.match(jobs[0].query,/count\(\) if \("STOP"\) as stops/);
            return [{rows:[{...row('live1.a',hits),last,stops},{...row('test1.a',2),last,stops}]},{rows:[]}];
        }})};
    const run=now=>review(state,sources,settings,{scope:'signals',now});
    // Where the client states are not known the card stays.
    assert.deepEqual((await run(1)).map(card=>card.environment),['test1.a']);
    const card=state.cards.find(one=>one.environment==='live1.a');
    assert.ok(card.recovered);
    restore(state,card.identity);
    await run(2);
    assert.equal(card.recovered,undefined);
    last='2026-01-01T11:00:00Z';
    await run(3);
    assert.ok(card.recovered);
    series=states(['2',3],['5',1]);
    await run(4);
    assert.deepEqual([card.recovered,card.readAt],[undefined,null]);
    assert.match(card.action,/restarts the service in Argo/);
    series=states(['2',4]);
    await run(5);
    assert.ok(card.recovered);
    // One error did not stop a client.
    last='2026-01-01T12:00:00Z'; hits=3;
    await run(6);
    assert.deepEqual([card.recovered,card.readAt],[undefined,null]);
});
test('with logs on demand earlier log cards leave the list',async()=>{
    const state=makeState();
    state.cards.push({id:'x',source:'VictoriaLogs',readAt:null});
    await review(state,{},{...settings,scanLogs:false},{scope:'signals'});
    assert.ok(state.cards[0].hiddenAt);
    assert.equal(state.coverage.VictoriaLogs.status,'on demand');
});
test('a hidden ticket can be shown again',async()=>{
    const state=makeState();
    const issue={key:'A-1',title:'T',status:'Open',statusId:'1',closed:false,assigned:false,severity:'Low',created:1,updated:1};
    const run=()=>review(state,{'Incident Board':async()=>({issues:[issue]})},{...settings,staleDays:5},{scope:'board'});
    const [card]=await run();
    dismiss(state,card.id);
    assert.deepEqual(hiddenTickets(state),[{key:'A-1',problem:'A-1 · T'}]);
    assert.equal(restore(state,'A-2'),false);
    assert.equal(restore(state,'A-1'),true);
    await run();
    assert.deepEqual([card.hiddenAt,hiddenTickets(state).length],[undefined,0]);
});
test('panel problems reuse entries of the same service and list where they were seen',()=>{
    const entries=[{key:'log:api|X'},{key:'log:other|X'},{key:'panel:errors|api'},{key:'jira:A-1'}];
    assert.deepEqual(related('panel:kafka|api',entries).map(e=>e.key),['log:api|X','panel:errors|api']);
    assert.equal(seenIn([{source:'Grafana',issueKey:'panel:errors|api',component:'api',environment:'test1.a',count:3}],'panel:errors|api'),
        'api · test1.a (3 similar events)');
});
test('a problem needs a solution until something better than a guess is known',()=>{
    assert.equal(solution({},undefined,undefined),'needs');
    assert.equal(solution({},undefined,{status:'done',confidence:'low'}),'needs');
    assert.equal(solution({},undefined,{status:'done',text:'Confidence: low'}),'needs');
    assert.equal(solution({},undefined,{status:'failed'}),'needs');
    assert.equal(solution({},undefined,{status:'done',confidence:'medium'}),'review');
    assert.equal(solution({},{status:'draft'}),'review');
    assert.equal(solution({playbook:'Page'}),'review');
    assert.equal(solution({},{status:'confirmed'}),'known');
});
