'use strict';

let data;
async function send(name,input) {
    try { await request('/api/planning/'+name,input); await load(); return true; }
    catch(error) { notice('Not done: '+error.message+'.',true); if(data?.model) draw(); return false; }
}
async function load() {
    const response=await fetch('/api/planning');
    if(response.status===404) { $('run').textContent='Planning is not configured. See docs/PLANNING.md.'; $('read').disabled=true; return; }
    data=await response.json();
    if(data.model) draw(); else $('run').textContent='Not read yet.';
}
async function read(sprint) {
    $('read').disabled=true;
    $('run').textContent='Reading Jira and Confluence…';
    if(!await send('read',sprint ? {sprint} : {}) && !data?.model) $('run').textContent='Jira could not be read. Click Read board to try again.';
    $('read').disabled=false;
}
// An empty field returns to the calculated value.
function number(value,label,step,store) {
    const input=element('input');
    Object.assign(input,{type:'number',min:0,step,value});
    input.setAttribute('aria-label',label);
    input.addEventListener('change',()=>store(input.value==='' ? null : Number(input.value)));
    return input;
}
function row(one,before,after) {
    const box=element('div',null,'plan'),text=element('div'),head=element('div',null,'row');
    head.append(link(one.url,one.key),element('span',one.title,'name'),...(one.person ? [element('span',one.person,'muted')] : []),element('span',one.status,'state '+one.phase),element('strong',(one.points ?? '?')+' SP'),...(after ? [after] : []));
    text.append(head);
    if(one.missing.length) text.append(element('p',one.missing.join(' · '),'caution'));
    box.append(before ?? element('span'),text);
    return box;
}
const empty=text=>[element('p',text,'muted')];
function draw() {
    const {model}=data,{capacity,sums,target}=model;
    $('content').hidden=false;
    $('run').textContent='Read '+time(data.readAt)+(data.demo ? ' · synthetic data' : '');
    $('gaps').hidden=!model.gaps.length;
    $('gaps').replaceChildren(...model.gaps.map(text=>element('li',text)));
    const day=value=>new Date(value).toLocaleDateString('en-GB',{day:'numeric',month:'short'});
    $('name').textContent=target.name+' · '+day(target.start)+' – '+day(target.end);
    $('sprint').replaceChildren(...model.sprints.map(({id,name})=>{ const node=element('option',name); node.value=id; return node; }));
    $('sprint').value=target.id;
    if(document.activeElement!==$('goal')) $('goal').value=model.goal;
    const over=sums.added>sums.room;
    $('sums').replaceChildren(...[[capacity.points,'capacity'],[sums.remaining,'left from before'],[sums.room,'room for new work'],[sums.added,over ? 'new work, too much' : 'new work']].map(([value,label],index)=>{
        const box=element('div',null,index===3 ? (over ? 'over' : 'fits') : '');
        box.append(element('strong',value),element('span',label));
        return box;
    }));
    const checks=element('ul');
    checks.append(...model.checks.map(text=>element('li',text)));
    $('checks').replaceChildren(...(model.checks.length ? [element('h3','To clear up · '+model.checks.length),checks] : empty('Nothing to clear up.')));
    $('formula').textContent='(('+capacity.days+' days − '+capacity.holidays+' holidays) × '+capacity.developers+' developers − '+capacity.leave+' leave days) × '+capacity.focus+' = '+capacity.points+' SP';
    $('capacity').replaceChildren(...[['days','Working days',1],['holidays','Holidays',1],['developers','Developers',1],['leave','Leave days',0.5],['focus','Focus factor',0.05]].map(([field,label,step])=>{
        const node=element('label',label);
        node.append(number(capacity[field],label,step,value=>send('capacity',{field,value})));
        if(capacity[field]!==capacity.found[field]) node.append(element('small','calculated: '+capacity.found[field]));
        return node;
    }));
    $('away').replaceChildren(capacity.away.length ? 'Leave: '+capacity.away.map(one=>one.name+' '+one.days).join(', ')+'. ' : 'No leave found. ',...(model.page ? [link(model.page.url ?? '',model.page.title ?? '')] : []));
    const done=element('details'),results=element('ul');
    results.append(...model.results.map(one=>element('li',one.name+': '+one.done+' SP done, '+one.open+' SP not finished')));
    done.append(element('summary','Earlier sprints'),results);
    if(model.results.length) $('away').append(done);
    $('carried').replaceChildren(...(model.carried.length ? model.carried.map(one=>{
        const left=element('label','left ','left');
        left.title=({entered:'Entered here',comment:'From the carry over comment','not re-estimated':'Nobody re-estimated it, so all points count'})[one.source];
        left.append(number(one.remaining,'Points left for '+one.key,0.5,value=>send('remaining',{key:one.key,value})));
        return row(one,null,left);
    }) : empty('Nothing carried over.')),...(model.left.length ? [element('h3','Unfinished and not in this sprint · '+model.left.length),...model.left.map(one=>row(one))] : []));
    $('fresh').replaceChildren(...(model.fresh.length ? model.fresh.map(one=>row(one)) : empty('No new tickets in the sprint yet.')));
    const choose=one=>{
        const tick=element('input');
        tick.type='checkbox';
        tick.checked=one.picked;
        tick.setAttribute('aria-label','Choose '+one.key);
        tick.addEventListener('change',()=>send('pick',{key:one.key,chosen:tick.checked}));
        return row(one,tick);
    };
    // Tickets that are not ready stay one click away.
    const good=model.ready.filter(one=>!one.missing.length || one.picked), poor=model.ready.filter(one=>!good.includes(one)), rest=element('details'), wasOpen=$('ready').querySelector('details')?.open;
    rest.open=Boolean(wasOpen);
    rest.append(element('summary','Not ready · '+poor.length),...poor.map(choose));
    $('ready').replaceChildren(...(good.length ? good.map(choose) : empty('No ready tickets.')),...(poor.length ? [rest] : []));
    $('picked').hidden=!data.pickedUrl;
    if(data.pickedUrl) $('picked').href=data.pickedUrl;
    $('text').textContent=data.notes;
    $('finish').textContent=data.canSave ? 'Save to Confluence' : 'Finish';
    $('finish').title=data.canSave ? 'Writes these notes to the page of this sprint. Saving again on the same day replaces them.' : 'Marks the plan as finished on this computer.';
    $('saved').replaceChildren(...(data.saved ? ['Saved '+time(data.saved.at)+' ',...(data.saved.url ? [link(data.saved.url,'Open page')] : [])] : []));
}
$('read').addEventListener('click',()=>read());
$('sprint').addEventListener('change',()=>read(Number($('sprint').value)));
$('goal').addEventListener('change',()=>send('goal',{text:$('goal').value}));
$('copy').addEventListener('click',()=>copy(data.notes));
$('finish').addEventListener('click',async()=>{
    $('finish').disabled=true;
    if(await send('finish')) notice('The plan is saved.',false,data.saved?.url);
    $('finish').disabled=false;
});
load().then(()=>{ if(data && !data.busy && (!data.model || Date.now()-data.readAt>600000)) return read(); }).catch(()=>{ $('run').textContent='The server is not reachable.'; });
