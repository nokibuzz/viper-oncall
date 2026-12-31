'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync,writeFileSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {missingParts,relate,targetOf,similarTo,promptOf,groom,commentOf,validate,groomingSource,groomingDesk,hashOf}=require('../../../scripts/im-lib/grooming.cjs');

const origin='https://demo.atlassian.net',settings=validate({});
const ticket=(key,title,extra={})=>({key,title,points:null,type:'Story',status:'Open',url:origin+'/browse/'+key,description:'',labels:[],components:[],links:[],comments:[],...extra});
const answer=extra=>({summary:'S',known:['K'],criteria:['C'],questions:[{who:'product',question:'Which format?',suggestion:'CSV',before:false}],dependencies:[],done:[],split:['One','Two'],similar:['AB-1','ZZ-9'],points:3,reason:'R.',confidence:'medium',...extra});
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));

test('a link is read only from the configured Jira',()=>{
    const jql=value=>targetOf(value,origin).jql;
    assert.equal(targetOf(origin+'/jira/software/c/projects/AB/boards/7/backlog?selectedIssue=AB-1',origin).board,'7');
    assert.equal(targetOf(origin+'/secure/RapidBoard.jspa?rapidView=7',origin).board,'7');
    assert.equal(jql(origin+'/browse/AB-1'),'key = AB-1 OR parent = AB-1');
    assert.equal(jql(origin+'/issues/?filter=12'),'filter = 12');
    assert.equal(jql(origin+'/issues/?jql=project%20%3D%20AB%20ORDER%20BY%20created'),'project = AB');
    assert.equal(jql('AB-1, AB-2'),'key in (AB-1,AB-2)');
    for(const bad of ['',null,'text','https://example.org/browse/AB-1',origin+'/wiki/x']) assert.throws(()=>targetOf(bad,origin),error=>Boolean(error.reason));
});

test('similar finished tickets come first and the ticket itself is not an example',()=>{
    const finished=[ticket('AB-1','Rename a column'),ticket('AB-2','Export the monthly report'),ticket('AB-3','Export report as file')];
    assert.deepEqual(similarTo(finished[2],finished,1).map(one=>one.key),['AB-2']);
    assert.deepEqual(similarTo(ticket('AB-9','x'),[]),[]);
});

test('the prompt hides the current points, the own comment and personal data',()=>{
    const prompt=promptOf(ticket('AB-5','T',{points:13,description:'Mail ada@example.org',comments:[{text:'AI groomed: old proposal'},{text:'Use CSV'}]}),[ticket('AB-1','E',{points:2})],[ticket('AB-1','E',{points:2})]);
    assert.match(prompt,/AB-1 \| 2 SP/);
    assert.match(prompt,/Comment: Use CSV/);
    assert.doesNotMatch(prompt,/13|old proposal|ada@/);
});

test('the proposal keeps only real examples and a split only for large tickets',async()=>{
    const finished=[ticket('AB-1','Export',{points:2})],ask=extra=>groom(ticket('AB-5','Export'),finished,settings,async()=>({costUsd:0.1,result:answer(extra)}));
    const small=await ask();
    assert.deepEqual([small.similar.map(one=>one.key),small.split],[['AB-1'],[]]);
    assert.equal((await ask({points:5})).split.length,2);
    await assert.rejects(ask({points:4}),/no usable estimate/);
    const comment=commentOf(small),body=JSON.stringify(comment);
    assert.match(comment.content[0].content[0].text,/^AI groomed/);
    assert.match(body,/Proposed estimate: 3 SP \(medium confidence\).*AB-1 \(2 SP\)/);
    assert.match(body,/Product owner: Which format\? Suggestion: CSV/);
});

test('questions for before the meeting are kept apart and comparing keeps only real tickets',async()=>{
    const one=await groom(ticket('AB-5','T'),[],settings,async()=>({costUsd:0,result:answer({questions:[{who:'tech',question:'Which source?',suggestion:'',before:true},{who:'product',question:'Which format?',suggestion:'',before:false}]})}));
    assert.match(JSON.stringify(commentOf(one)),/Find out before the grooming.*Which source.*Decide in the grooming.*Which format/);
    let tier;
    const found=await relate([ticket('AB-1','A'),ticket('AB-2','B')],settings,async one=>{ tier=one; return {costUsd:0,result:{merge:[{keep:'AB-1',into:['AB-1','AB-2','ZZ-1'],reason:'R'},{keep:'ZZ-1',into:['AB-1'],reason:'R'}],order:[{key:'ZZ-1',reason:'R'}],conflicts:[{keys:['AB-2','ZZ-1'],problem:'P'}],unready:[{key:'AB-1',reason:'R'},{key:'ZZ-1',reason:'R'}]}}; });
    assert.equal(tier,settings.stronger);
    assert.deepEqual([found.merge,found.order,found.conflicts,found.unready],[[{keep:'AB-1',into:['AB-2'],reason:'R'}],[],[{keys:['AB-2'],problem:'P'}],[{key:'AB-1',reason:'R'}]]);
});

test('skills reach the model without their header and a missing one is named',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'groom-')),file=join(dir,'SKILL.md');
    try {
        writeFileSync(file,'---\nname: x\n---\nAsk one question.');
        let seen;
        const run=skillFiles=>groom(ticket('AB-5','T'),[],validate({skillFiles}),async(tier,system)=>{ seen=system; return {costUsd:0,result:answer()}; });
        await run([file]);
        assert.match(seen,/Ask one question/);
        assert.doesNotMatch(seen,/name: x/);
        await assert.rejects(run([join(dir,'none')]),/skill file/);
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a failed label is retried without a second comment, and a new analysis updates the same comment',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'groom-')),written=[];
    let broken=true,now=1,one=ticket('AB-5','T');
    const source={read:async()=>({name:'N',tickets:[one],finished:[],recent:[]}),comment:async(key,body,id)=>{ written.push(id); return '77'; },mark:async()=>{ if(broken) throw Object.assign(Error('x'),{reason:'HTTP 400'}); }};
    const open=()=>groomingDesk({source,file:join(dir,'g.json'),settings,model:async tier=>({costUsd:0,result:answer({summary:tier.model})}),clock:()=>now++});
    try {
        let desk=open();
        await desk.read({link:origin+'/browse/AB-5'});
        await assert.rejects(desk.act('write',{key:'AB-5'}),/analyse the ticket first/);
        await assert.rejects(desk.act('analyse',{keys:['AB-6']}),/unknown ticket/);
        await desk.act('analyse',{keys:['AB-5']});
        await settle();
        await assert.rejects(desk.act('write',{key:'AB-5'}),/x/);
        assert.equal(desk.state().tickets[0].labelled,false);
        broken=false;
        await desk.act('write',{key:'AB-5'});
        assert.deepEqual(written,[undefined]);
        desk=open();
        await desk.read();
        assert.deepEqual([desk.state().tickets[0].upToDate,desk.state().tickets[0].labelled],[true,true]);
        await desk.act('analyse',{keys:['AB-5'],stronger:true});
        await settle();
        assert.equal(desk.state().tickets[0].result.summary,settings.stronger.model);
        await desk.act('write',{key:'AB-5'});
        assert.deepEqual(written,[undefined,'77']);
        one={...one,comments:[{text:'Answer: CSV'}]};
        await desk.read();
        await assert.rejects(desk.act('write',{key:'AB-5'}),/changed after the analysis/);
        assert.equal(hashOf(one),hashOf({...one,comments:[...one.comments,{text:'AI groomed: x'}]}));
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('a board opens its grooming section and writing touches only the comment and the label',async()=>{
    const calls=[],get=async(url,{method,body})=>{
        const path=url.replace(origin,'');
        if(path.includes('/sprint?')) return Response.json({isLast:true,values:[{id:4,name:'Ready for Work',originBoardId:7},{id:9,name:'Ready for Grooming',originBoardId:7}]});
        if(path.endsWith('/configuration')) return Response.json({columnConfig:{columns:[{name:'To Do',statuses:[{id:'1'}]}]}});
        calls.push([method,path,JSON.parse(body)]);
        if(path.endsWith('/search/jql')) return Response.json({issues:[]});
        return path.endsWith('/comment') ? Response.json({id:'5'},{status:201}) : new Response(null,{status:204});
    };
    const source=groomingSource({grooming:{},board:{boardId:'7',project:'AB',pointsField:'customfield_1'},jira:{origin}},{ATLASSIAN_EMAIL:'a@example.org',JIRA_PAT:'x'},get);
    assert.equal((await source.read(origin+'/jira/software/projects/AB/boards/7')).name,'Ready for Grooming');
    assert.match(calls[0][2].jql,/^\(sprint = 9\) AND statusCategory != Done/);
    assert.equal(await source.comment('AB-5',{type:'doc'}),'5');
    await source.mark('AB-5');
    assert.match(calls[2][2].jql,/statusCategoryChangedDate >= "-60d"/);
    assert.deepEqual(calls.slice(3),[['POST','/rest/api/3/issue/AB-5/comment',{body:{type:'doc'}}],['PUT','/rest/api/3/issue/AB-5',{update:{labels:[{add:'AI-groomed'}]}}]]);
});

test('an invalid grooming configuration stops at startup',()=>{
    for(const bad of [{label:'AI groomed'},{scale:[]},{skillFiles:'x'},{model:{}},{exampleDays:0},{template:['']}]) assert.throws(()=>validate(bad),/Invalid grooming/);
});

test('the story template is checked without a model, and an empty section counts as missing',()=>{
    const template=['Story Description','Acceptance Criteria'],check=text=>missingParts(text,template);
    assert.deepEqual(check('🧑 Story Description\nAs a user\n📌 Acceptance Criteria\nIt works'),[]);
    assert.deepEqual(check('Story Description: as a user\nAcceptance criteria:\n\n'),['Acceptance Criteria']);
    assert.deepEqual(check(''),template);
    assert.deepEqual(missingParts('',[]),[]);
});

test('work done under another ticket is found by its title and only a ticket that was shown is named',async()=>{
    const recent=[...['Rotate keys','Renew certificates','Export report'].map((title,at)=>ticket('AB-'+(20+at),title,{description:'tracker page title '.repeat(9)})),ticket('AB-30','Hide names from Matomo')];
    let prompt;
    const one=await groom(ticket('AB-5','Matomo improvements'),[],settings,async(tier,system,text)=>{ prompt=text; return {costUsd:0,result:answer({done:[{key:'AB-30',reason:'Same change'},{key:'ZZ-1',reason:'Invented'}]})}; },settings.model,[],recent);
    assert.ok(prompt.indexOf('AB-30 |')>0 && prompt.indexOf('AB-30 |')<prompt.indexOf('AB-20 |'));
    assert.deepEqual(one.done.map(item=>item.key),['AB-30']);
    assert.match(JSON.stringify(commentOf(one)),/Maybe already done.*AB-30 Hide names/);
});
