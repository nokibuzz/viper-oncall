'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {parsePage,capacityOf,sprintDates,noted,build,planningDesk,planningSource,demoPlanning,validate}=require('../../../scripts/im-lib/planning.cjs');

const timeZone='Europe/Belgrade',day=86400000,start=Date.parse('2026-03-23T09:00:00Z');
const settings={timeZone,focusFactor:0.7,scale:[1,2,3,5,8,13],blockedStatuses:['blocked']};
const html='<table><tr><td><p>Name</p></td><td>Start Date</td><td>End Date</td></tr>'+
    '<tr><td>Ada</td><td><time datetime="2026-03-25" /></td><td><time datetime="2026-03-27" /></td></tr><tr><td>Holiday - whole team</td><td><time datetime="2026-03-26" /></td><td><time datetime="2026-03-26" /></td></tr>'+
    '<tr><td>Quinn</td><td><time datetime="2026-03-24" /></td><td></td></tr></table>'+
    '<table><tr><th>Name</th><th>Role</th></tr><tr><td>Ada</td><td>Senior Developer</td></tr><tr><td>Boris</td><td>Developer</td></tr><tr><td>Quinn</td><td>Senior QA</td></tr></table>'+
    '<table><tr><th></th><th>Previous</th><th>This</th></tr><tr><td>Projected capacity (Story points)</td><td>30</td><td>12</td></tr></table>';
const target={id:2,name:'Sprint 2',state:'active',goal:'G',start,end:start+14*day};
const ticket=(key,extra={})=>({key,title:key,url:'https://demo.atlassian.net/browse/'+key,status:'Open',phase:'todo',owner:null,points:3,links:[],comments:[],sprintIds:[2],criteria:true,...extra});
const raw=extra=>({target,previous:{id:1,name:'Sprint 1'},sprints:[],inSprint:[],left:[],ready:[],page:null,results:[],gaps:[],...extra});
const plan=extra=>({capacity:{developers:2},remaining:{},picks:[],...extra});

test('capacity follows the formula, counts only developers and no holiday twice',()=>{
    // The end is the next planning day, also across the change to summer time.
    assert.equal(sprintDates(target.start,target.end,timeZone).length,10);
    const page=parsePage(html);
    assert.equal(page.projected,12);
    const found=capacityOf({target,page,focusFactor:0.7,timeZone});
    assert.deepEqual([found.days,found.holidays,found.developers,found.leave,found.points],[10,1,2,2,11]);
    assert.deepEqual([found.found.leave,capacityOf({target,page,focusFactor:0.7,timeZone},{leave:0}).points],[2,13]);
    assert.equal(capacityOf({target,page:null,focusFactor:0.7,timeZone}).points,0);
});

test('points left come from the carry over comment of this planning',()=>{
    const says=(text,at=start)=>noted({comments:[{text,at}]},target);
    assert.equal(says('Carry over → 1 - QA final validation only'),1);
    assert.equal(says('Carry over → QA only 0.5'),0.5);
    assert.equal(says('Carry over - 1 point'),1);
    assert.equal(says('Carry over'),undefined);
    assert.equal(says('Carry over → 5',start-14*day),undefined);
});

test('the plan separates carried, new and left out work and says what does not fit',()=>{
    const carried=ticket('A-1',{points:8,sprintIds:[1,2],comments:[{text:'Carry over → 2',at:start}]}),blocked=ticket('A-2',{status:'Blocked',phase:'work',sprintIds:[1]});
    const ready=[ticket('A-4',{points:null,criteria:false}),ticket('A-5',{points:21,links:[{phrase:'depends on',key:'B-1',status:'Open',done:false}]})];
    const built=build(raw({inSprint:[carried,ticket('A-3',{points:13})],left:[blocked],ready}),plan(),settings);
    assert.deepEqual(built.sums,{unfinished:8,remaining:2,room:12,added:13,committed:21,formula:20});
    assert.ok(built.checks.some(text=>text.includes('1 SP too much')) && built.checks.some(text=>text.startsWith('A-2')));
    assert.deepEqual(built.ready.map(one=>one.missing),[['no story points','no acceptance criteria'],['21 SP is over 13, split it','waits for B-1 (Open)']]);
    assert.equal(build(raw({inSprint:[carried],ready}),plan({picks:['A-5'],remaining:{'A-1':4}}),settings).sums.added,21);
    // Planning ahead: unfinished work of the running sprint comes along.
    const ahead=build(raw({target:{...target,state:'future'},left:[blocked]}),plan(),settings);
    assert.deepEqual([ahead.carried.length,ahead.left.length,ahead.sums.remaining],[1,0,3]);
});

test('choices are kept per sprint and unknown input is refused',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'plan-')),open=()=>planningDesk({source:demoPlanning(()=>start),file:join(dir,'p.json'),settings,browse:'https://demo.atlassian.net/issues/?jql=',clock:()=>start});
    try {
        const desk=open();
        await assert.rejects(desk.act('goal',{text:'x'}),/read the board first/);
        await desk.read();
        await desk.act('pick',{key:'DEMO-41',chosen:true});
        await desk.act('capacity',{field:'developers',value:2});
        await desk.act('goal',{text:'Reports'});
        await desk.act('finish',{});
        for(const [name,input] of [['pick',{key:'X-1',chosen:true}],['capacity',{field:'__proto__',value:1}],['capacity',{field:'focus',value:2}],['remaining',{key:'DEMO-20',value:'1'}]]) await assert.rejects(desk.act(name,input));
        const again=open();
        await again.read();
        const state=again.state();
        assert.equal(state.model.capacity.developers,2);
        assert.match(state.notes,/Reports[\s\S]*To add in Jira\n- DEMO-41/);
        assert.match(decodeURIComponent(state.pickedUrl),/key in \(DEMO-41\)$/);
        assert.equal(state.saved.url,'https://wiki.example.invalid/planning');
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('the running sprint is planned for two days, then the next one, and sections without a number are skipped',async()=>{
    const sprint=(id,name,state,from)=>({id,name,state,originBoardId:7,startDate:new Date(from).toISOString(),endDate:new Date(from+14*day).toISOString()});
    const asked=[],get=async(url,{method,body})=>{
        const path=url.replace('https://demo.atlassian.net','');
        if(path.endsWith('/configuration')) return Response.json({columnConfig:{columns:[{name:'To Do',statuses:[{id:'1'}]}]}});
        if(path.includes('/sprint?')) return Response.json({isLast:true,values:[sprint(1,'Sprint 1','closed',start-14*day),sprint(2,'Sprint 2','active',start),sprint(3,'Sprint 3','future',start+14*day),sprint(9,'Ready for Work','future',start)]});
        if(path.includes('sprintreport')) return new Response('',{status:500});
        assert.equal(path,'/rest/api/3/search/jql');
        asked.push(JSON.parse(body).jql);
        return Response.json({issues:[]});
    };
    const source=planningSource({planning:{readySprint:9,sprintField:'customfield_2'},board:{boardId:'7',project:'DEMO'},jira:{origin:'https://demo.atlassian.net'}},{ATLASSIAN_EMAIL:'a@example.org',JIRA_PAT:'p'},get);
    const first=await source.read({now:start+day});
    assert.equal(first.target.id,2);
    assert.match(first.gaps.join(),/Results of earlier sprints/);
    const later=await source.read({now:start+3*day});
    assert.deepEqual([later.target.id,later.previous.id],[3,2]);
    assert.equal((await source.read({now:start+3*day,wanted:2})).target.id,2);
    assert.ok(asked.some(jql=>jql.startsWith('sprint = 9 ')));
});

test('an invalid planning configuration stops at startup',()=>{
    const board={boardId:'7',project:'DEMO'};
    assert.equal(validate({readySprint:9,sprintField:'customfield_2'},board).focusFactor,0.7);
    for(const bad of [{},{readySprint:9,sprintField:'x'},{readySprint:9,sprintField:'customfield_2',focusFactor:2}]) assert.throws(()=>validate(bad,board),/Invalid planning/);
});
