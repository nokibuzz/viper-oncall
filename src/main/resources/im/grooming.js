'use strict';

let data,timer,writing=false;
const opened=new Set();
async function load() {
    const response=await fetch('/api/grooming');
    if(response.status===404) { $('run').textContent='Grooming is not configured. See docs/GROOMING.md.'; $('read').disabled=true; return; }
    data=await response.json();
    if(document.activeElement!==$('link') && !typed.has('link')) $('link').value=data.link ?? '';
    if(data.tickets) draw(); else $('run').textContent='Paste a link to what you groom.';
    clearTimeout(timer);
    if(data.working || data.relating) timer=setTimeout(()=>load().catch(()=>{ $('run').textContent='The server is not reachable.'; }),2000);
}
async function send(name,input) {
    try { await request('/api/grooming/'+name,input); await load(); return true; }
    catch(error) { notice('Not done: '+error.message+'.',true); await load().catch(()=>{}); return false; }
}
const todo=()=>data.tickets.filter(one=>!one.step && (!one.result || one.result.outdated));
const unwritten=()=>data.tickets.filter(one=>one.result && !one.result.outdated && !one.step && !(one.upToDate && one.labelled));
function card(one) {
    const box=element('article',null,'groom'),head=element('div',null,'row'),{result}=one;
    head.append(link(one.url,one.key),element('span',one.title,'name'),...(one.epic ? [element('span',one.epic,'muted')] : []),
        ...(one.labelled ? [element('span',data.label,'state work')] : []));
    const now=one.points==null ? 'no points' : one.points+' SP now';
    if(result) head.append(element('strong',now+' → AI '+result.points+' SP',one.points!=null && one.points!==result.points ? 'differs' : ''));
    else head.append(element('strong',now));
    box.append(head);
    if(one.step) box.append(element('p',one.step==='running' ? 'Analysing…' : 'Waiting…','muted'));
    const unready=data.relation?.unready?.find(item=>item.key===one.key);
    if(unready) box.append(element('p','Not ready to estimate: '+unready.reason,'caution'));
    if(one.missing?.length) box.append(element('p','Missing from the story template: '+one.missing.join(', ')+'.','caution'));
    if(result && !result.outdated && result.done?.length) box.append(element('p','Maybe already done in '+result.done.map(done=>done.key).join(', ')+'.','caution'));
    if(one.error) box.append(element('p','Not analysed: '+one.error+'.','caution'));
    const actions=element('div',null,'actions'),busy=Boolean(one.step) || writing;
    if(result) {
        if(result.outdated) box.append(element('p','The ticket changed after this analysis. Analyse it again.','caution'));
        const more=element('details'),questions=result.questions.length;
        more.open=opened.has(one.key);
        more.addEventListener('toggle',()=>{ if(more.open) opened.add(one.key); else opened.delete(one.key); });
        more.append(element('summary',result.summary+' · '+(questions ? count(questions,'question') : 'no questions')+' · '+result.confidence+' confidence'),element('p',result.estimate));
        for(const part of result.sections) {
            const list=element('ul');
            list.append(...part.list.map(text=>element('li',text)));
            more.append(element('h4',part.title),list);
        }
        more.append(element('p','By '+result.model+(result.costUsd==null ? '' : ' · $'+result.costUsd.toFixed(3)),'meta'));
        box.append(more);
        const write=button(one.upToDate && one.labelled ? 'In Jira' : one.written ? 'Update comment in Jira' : 'Add to Jira',()=>writeAll([one]),'Adds this proposal as a comment and the label '+data.label+'. Description and points stay as they are.');
        write.disabled=busy || result.outdated || (one.upToDate && one.labelled);
        actions.append(write);
    }
    const again=button(result ? 'Analyse again' : 'Analyse',()=>send('analyse',{keys:[one.key]}));
    again.disabled=busy;
    actions.append(again);
    if(result) {
        const second=button('Second opinion',()=>send('analyse',{keys:[one.key],stronger:true}),'Asks '+data.stronger+'. It costs more and replaces this proposal.');
        second.disabled=busy;
        actions.append(second);
    }
    box.append(actions);
    return box;
}
// Questions that a meeting cannot settle, by the role that has to answer them. The most important one of each ticket is enough here.
function openQuestions() {
    const groups=new Map();
    for(const {key,url,result} of data.tickets) { const one=result?.questions.find(item=>item.before); if(one) groups.set(one.who,[...(groups.get(one.who) ?? []),{key,url,text:one.question}]); }
    return [...groups];
}
function drawGroup() {
    const {relation}=data,parts=[],list=(title,rows)=>{
        if(!rows.length) return;
        const node=element('ul');
        node.append(...rows.map(({keys,text})=>{ const item=element('li'); for(const key of keys) item.append(link(data.tickets.find(one=>one.key===key)?.url ?? '',key),' '); item.append(text); return item; }));
        parts.push(element('h3',title+' · '+rows.length),node);
    };
    if(data.relating) parts.push(element('p','Comparing the tickets…','muted'));
    if(data.relationError) parts.push(element('p','Not compared: '+data.relationError+'.','caution'));
    if(relation) {
        list('Not ready to estimate',(relation.unready ?? []).map(one=>({keys:[one.key],text:one.reason})));
        list('Contradictions',relation.conflicts.map(one=>({keys:one.keys,text:one.problem})));
        list('Could be merged',relation.merge.map(one=>({keys:one.into,text:'into '+one.keep+': '+one.reason})));
        list('Do first',relation.order.map(one=>({keys:[one.key],text:one.reason})));
    }
    $('relation').hidden=!parts.length;
    $('relation').replaceChildren(...parts);
    const groups=openQuestions();
    $('prepare').hidden=!groups.length;
    $('questions').replaceChildren(...groups.flatMap(([who,rows])=>{
        const node=element('ul');
        node.append(...rows.map(one=>{ const item=element('li'); item.append(link(one.url,one.key),' '+one.text); return item; }));
        return [element('h3',who+' · '+rows.length),node];
    }));
}
function draw() {
    $('content').hidden=false;
    $('run').textContent='Read '+time(data.readAt)+(data.demo ? ' · synthetic data' : '');
    $('name').textContent=data.name+' · '+count(data.tickets.length,'ticket');
    drawGroup();
    const cost=data.tickets.reduce((sum,one)=>sum+(one.result?.costUsd ?? 0),data.relation?.costUsd ?? 0),next=todo().length,ready=unwritten().length;
    $('about').textContent='Estimates are compared with '+count(data.examples,'finished ticket')+' of the team. Shown analyses cost $'+cost.toFixed(2)+'.';
    $('analyse').textContent=data.working ? 'Analysing, '+data.working+' left' : 'Analyse '+count(Math.min(next,40),'ticket');
    $('analyse').hidden=!data.working && !next;
    $('analyse').disabled=Boolean(data.working) || writing || !next;
    $('compare').hidden=!data.canCompare || Boolean(data.relation) || data.relating;
    $('compare').disabled=Boolean(data.working);
    $('stop').hidden=!data.working;
    $('writeAll').textContent='Add '+ready+' to Jira';
    $('writeAll').disabled=writing || Boolean(data.working) || !ready;
    $('tickets').replaceChildren(...(data.tickets.length ? data.tickets.map(card) : [element('p','No open tickets here.','muted')]));
}
async function writeAll(tickets) {
    writing=true;
    draw();
    let done=0;
    try {
        for(const one of tickets) { await request('/api/grooming/write',{key:one.key}); done++; $('run').textContent='Written '+done+' of '+tickets.length+'…'; }
        notice(count(done,'ticket')+' updated in Jira.');
    } catch(error) { notice((done ? count(done,'ticket')+' updated, then it stopped. ' : 'Not finished. ')+tickets[done].key+': '+error.message+'.',true); }
    writing=false;
    await load().catch(()=>{ $('run').textContent='The server is not reachable.'; });
}
$('link').addEventListener('input',()=>typed.set('link',$('link').value));
$('source').addEventListener('submit',async event=>{
    event.preventDefault();
    $('read').disabled=true;
    $('run').textContent='Reading Jira…';
    if(await send('read',{link:$('link').value})) typed.delete('link');
    else if(!data?.tickets) $('run').textContent='Nothing was read.';
    $('read').disabled=false;
});
$('analyse').addEventListener('click',()=>send('analyse',{keys:todo().slice(0,40).map(one=>one.key)}));
$('compare').title='Looks for contradictions, overlaps and the order. Uses the stronger model once.';
$('compare').addEventListener('click',()=>send('compare'));
$('copyPrepare').addEventListener('click',()=>copy(openQuestions().map(([who,rows])=>who+'\n'+rows.map(one=>'- '+one.key+': '+one.text).join('\n')).join('\n\n')));
$('stop').addEventListener('click',()=>send('stop'));
$('writeAll').addEventListener('click',()=>{ const list=unwritten(); if(confirm('Add a comment and the label '+data.label+' to '+count(list.length,'ticket')+' in Jira?')) return writeAll(list); });
load().catch(()=>{ $('run').textContent='The server is not reachable.'; });
