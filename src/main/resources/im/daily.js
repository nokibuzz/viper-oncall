'use strict';

let data, asking, view=localStorage.getItem('daily.view') ?? 'story';
async function send(name,input) {
    try {
        await request('/api/daily/'+name,input);
        await load();
        return true;
    } catch(error) {
        notice('Not done: '+error.message+'.',true);
        return false;
    }
}
async function load() {
    const response=await fetch('/api/daily');
    if(response.status===404) { $('run').textContent='The daily is not configured. See docs/DAILY.md.'; $('read').disabled=true; return; }
    data=await response.json();
    draw();
}
async function read() {
    $('read').disabled=true;
    $('run').textContent='Reading Jira…';
    if(!await send('read') && data) draw();
    $('read').disabled=false;
}
const questionsFor=key=>data.model.questions.filter(one=>one.key===key);
function questionBlock(one) {
    const value=one.answer?.value ?? '', box=element('div',null,'question '+value);
    if(value) {
        const line=element('p',({confirmed:'Confirmed: ',open:'To follow up: '})[value]+one.text+(one.answer.note ? ' → '+one.answer.note : ''));
        line.append(' ',button('Change',()=>{ typed.set(one.id,one.answer.note); void send('answer',{id:one.id,value:''}); }));
        box.append(line);
        return box;
    }
    box.append(element('p',(one.who ? one.who+': ' : '')+one.text));
    if(one.before) box.append(element('small','On '+one.before.date+': '+(one.before.note || ({confirmed:'confirmed',open:'left for follow-up'})[one.before.value])));
    const note=remember(element('input'),one.id), actions=element('div',null,'actions');
    note.type='text';
    note.placeholder='Answer';
    note.setAttribute('aria-label','Answer: '+one.text);
    const answer=chosen=>async()=>{ if(await send('answer',{id:one.id,value:chosen,note:note.value})) typed.delete(one.id); };
    actions.append(note,button('Confirmed',answer('confirmed'),'The person confirmed it. The answer goes to the notes.'),
        button('Follow up',answer('open'),'Not clear yet. It is listed in the notes under To follow up.'));
    if(one.own) actions.append(button('Delete',()=>send('drop',{id:one.id})));
    box.append(actions);
    return box;
}
function taskForm(ticket,question) {
    const form=element('form',null,'task'), slot='task '+ticket.key;
    const field=(label,node)=>{ const wrap=element('label',label,'field'); wrap.append(node); return wrap; };
    const title=remember(element('input'),slot+' title'), text=remember(element('textarea'),slot+' text',question ?? ''), person=element('select');
    title.required=true;
    title.maxLength=200;
    people(person,data.model.people.map(one=>one.name),ticket.person,'Nobody');
    const create=element('button','Create in Jira','primary');
    form.append(element('strong','New sub-task under '+ticket.key),field('Title',title),field('Description',text),field('Assignee',person),create,' ',
        button('Cancel',()=>{ asking=null; draw(); }),element('small','Creates one sub-task in Jira. For a sub-task it goes under the same story.'));
    form.addEventListener('submit',async event=>{
        event.preventDefault();
        create.disabled=true;
        if(await send('task',{key:ticket.key,title:title.value,description:text.value,person:person.value})) {
            for(const part of [' title',' text']) typed.delete(slot+part);
            asking=null;
            draw();
            const made=data.record.tasks.at(-1);
            notice(made.key+' was created.',false,made.url);
        } else create.disabled=false;
    });
    return form;
}
function people(select,names,chosen,none) {
    select.replaceChildren(...[['',none],...names.map(name=>[name,name])].map(([value,label])=>{ const node=element('option',label); node.value=value; return node; }));
    select.value=names.includes(chosen) ? chosen : '';
}
function blockerLine(one) {
    const line=element('p','⛔ ','blocker');
    line.append(one.url ? link(one.url,one.text) : one.text,one.since ? ' since '+time(one.since) : '');
    if(one.quote) line.append(' · '+one.quote.by+': ',element('q',one.quote.text));
    return line;
}
function ticketBlock(ticket,kind,context) {
    const box=element(kind==='sub' ? 'div' : 'article',null,kind+' '+(ticket.blockers.length ? 'blocked' : ticket.phase));
    const row=element('div',null,'row');
    row.append(link(ticket.url,ticket.key),element('span',ticket.title,'name'),...(ticket.contains ? [element('span','('+ticket.contains+')','muted')] : []),...(!ticket.inSprint && !ticket.sub ? [element('span','not in sprint','badge new')] : []),
        ...(ticket.points!=null ? [element('span',ticket.points+' SP','muted')] : []),...((view==='story' || context) && ticket.person ? [element('span',ticket.person,'muted')] : []),
        element('span',ticket.status,'state '+(ticket.blockers.length ? 'blocked' : ticket.phase)));
    if(data.canCreate && !context) row.append(button('Create task',()=>{ asking=ticket.key; draw(); },'Opens a form. Nothing is created before you click Create in Jira.'));
    box.append(row);
    if(context) return box;
    for(const move of ticket.moved) box.append(element('p',time(move.at)+' · '+move.from+' → '+move.to+(move.by ? ' · '+move.by : ''),'news'));
    box.append(...ticket.blockers.map(blockerLine));
    for(const comment of ticket.said) if(!ticket.blockers.some(one=>one.quote?.at===comment.at)) box.append(element('p',time(comment.at)+' · '+comment.by+': '+comment.text,'news'));
    const asked=questionsFor(ticket.key);
    box.append(...asked.map(questionBlock));
    const tasks=data.record.tasks.filter(one=>one.from===ticket.key);
    for(const one of tasks) { const line=element('p','Created: ','news'); line.append(link(one.url,one.key),' '+one.title); box.append(line); }
    if(asking===ticket.key) box.append(taskForm(ticket,asked.find(one=>one.answer?.note)?.answer.note));
    return box;
}
// Sub-tasks are a number on the main ticket. Only the ones of testers are listed.
const shownOf=({story,subs})=>[story,...subs.filter(one=>one.tester)];
function family({story,subs},mine) {
    const own=mine(story), listed=subs.filter(one=>one.tester && mine(one)), box=ticketBlock(story,'ticket',!own);
    box.append(...listed.map(sub=>ticketBlock(sub,'sub')));
    return box;
}
function group(name,families,mine,extra=[]) {
    const box=element('div',null,'person'), listed=families.flatMap(shownOf).filter(mine);
    const open=data.model.questions.filter(one=>!one.answer && (listed.some(ticket=>ticket.key===one.key) || extra.includes(one))).length, blocked=listed.filter(one=>one.blockers.length).length;
    const title=element('h3',name);
    title.append(element('small',[count(listed.filter(one=>one.phase==='work').length,'ticket')+' in work',...(blocked ? [blocked+' blocked'] : []),...(open ? [count(open,'question')] : [])].join(' · ')));
    box.append(title,...extra.map(questionBlock),...families.map(one=>family(one,mine)));
    return box;
}
function drawBoard() {
    const {model}=data, everything=()=>true;
    const families=model.families.filter(one=>!one.quiet), quiet=model.families.length-families.length;
    const {sprint}=model;
    $('sprint').textContent=(sprint ? sprint.name+' · until '+new Date(sprint.end).toLocaleDateString('en-GB',{day:'numeric',month:'short'})+' · '+sprint.points.done+' of '+sprint.points.all+' SP and '+
        sprint.stories.done+' of '+sprint.stories.all+' stories done'+(sprint.goal ? ' · Goal: '+sprint.goal : '') : 'No active sprint')+(quiet ? ' · '+count(quiet,'finished story','finished stories')+' without news not shown' : '');
    const blocked=model.families.flatMap(shownOf).filter(one=>one.blockers.length);
    $('blockers').replaceChildren(...(blocked.length ? [element('h3','Blockers · '+blocked.length),...blocked.map(one=>{
        const line=element('p',null,'news');
        line.append(link(one.url,one.key),' '+one.title+' · '+(one.person ?? 'no owner'));
        return line;
    })] : [element('p','No blockers found.','muted')]));
    const loose=model.questions.filter(one=>!one.key), named=name=>loose.filter(one=>one.who===name);
    const groups=view==='story' ? [
        group('In the sprint',families.filter(one=>one.story.inSprint),everything,loose),
        ...(families.some(one=>!one.story.inSprint) ? [group('Outside the sprint',families.filter(one=>!one.story.inSprint),everything)] : [])] :
        [...model.names,null].flatMap(name=>{
            const mine=ticket=>(ticket.person ?? null)===name, own=families.filter(({story,subs})=>[story,...subs].some(mine)), extra=name ? named(name) : loose.filter(one=>!model.names.includes(one.who));
            return own.length || extra.length ? [group(name ?? 'No owner',own,mine,extra)] : [];
        });
    $('groups').replaceChildren(...groups);
    for(const node of document.querySelectorAll('[data-view]')) node.setAttribute('aria-pressed',String(node.dataset.view===view));
    const who=$('ask').elements.who, chosen=who.value;
    people(who,model.names,chosen,'Whole team');
}
function drawIncidents() {
    const {fresh,changed,other,closed}=data.model.incidents;
    const list=(title,rows)=>rows.length ? [element('h3',title+' · '+rows.length),...rows.map(one=>{
        const box=element('article'),row=element('div',null,'row');
        row.append(link(one.url,one.key),element('span',one.title,'name'),element('span',[one.severity,one.person ?? 'no owner'].filter(Boolean).join(' · '),'muted'),element('span',one.status,'state'));
        box.append(row,...one.moved.map(move=>element('p',time(move.at)+' · '+move.from+' → '+move.to,'news')),...one.said.map(said=>element('p',time(said.at)+' · '+said.by+': '+said.text,'news')),...questionsFor(one.key).map(questionBlock));
        return box;
    })] : [];
    const waits=other.filter(one=>questionsFor(one.key).length), rest=element('details');
    rest.append(element('summary','Open without a change · '+(other.length-waits.length)),...list('Open',other.filter(one=>!waits.includes(one))).slice(1));
    const news=[...list('New',fresh),...list('Changed',changed),...list('Resolved or handed over',closed)];
    $('incidentList').replaceChildren(...(news.length ? news : [element('p','Nothing new, changed or resolved since '+time(data.model.since)+'.','muted')]),...list('Waiting without news',waits),...(other.length>waits.length ? [rest] : []));
}
function drawRelease() {
    const {release}=data.record;
    people($('owner'),data.model.people.map(one=>one.name),release.owner,'Choose…');
    const row=one=>{
        const box=element('div',null,'plan'),tick=element('input'),text=element('div'),head=element('div',null,'row'),item=release.items[one.key] ?? {};
        tick.type='checkbox';
        tick.checked=Boolean(item.today);
        tick.setAttribute('aria-label','Release '+one.key+' today');
        head.append(link(one.url,one.key),element('span',one.title,'name'),element('span',one.person ?? 'no owner','muted'),element('span',one.status,'state'));
        text.append(head);
        const facts=[...(one.running.length ? ['In production: '+one.running.join(', ')] : []),...one.related.filter(other=>other.ready).map(other=>other.key+' is '+other.status)];
        if(facts.length) text.append(element('p',facts.join(' · '),'news'));
        if(one.warnings.length) text.append(element('p','Check: '+one.warnings.join(' · '),'caution'));
        const note=remember(element('input'),'plan '+one.key,item.note);
        const store=async()=>{ if(await send('release',{key:one.key,today:tick.checked,note:note.value})) typed.delete('plan '+one.key); };
        tick.addEventListener('change',store);
        if(tick.checked) {
            note.type='text';
            note.placeholder='Order, time, who checks it';
            note.setAttribute('aria-label','Note for '+one.key);
            note.addEventListener('change',store);
            text.append(note);
        }
        box.append(tick,text);
        return box;
    };
    // Old tickets stay reachable without filling the screen.
    const recent=one=>release.items[one.key]?.today || Date.now()-one.updated<14*86400000, {releases}=data.model, old=releases.filter(one=>!recent(one)), rest=element('details');
    rest.append(element('summary','Older release tickets · '+old.length),...old.map(row));
    $('releaseList').replaceChildren(...releases.filter(recent).map(row),...(old.length ? [rest] : []),...(releases.length ? [] : [element('p','No open release tickets.','muted')]));
}
function draw() {
    if(!data.model) { $('run').textContent=data.failed ? 'Jira could not be read. Click Read board to try again.' : 'Not read yet.'; return; }
    $('content').hidden=false;
    $('run').textContent='Read '+time(data.readAt)+' · changes since '+time(data.model.since)+(data.demo ? ' · synthetic data' : '');
    $('gaps').hidden=!data.model.gaps.length;
    $('gaps').replaceChildren(...data.model.gaps.map(text=>element('li',text)));
    drawBoard();
    drawIncidents();
    drawRelease();
    const {incidents,questions}=data.model, news=incidents.fresh.length+incidents.changed.length+incidents.closed.length;
    $('steps').replaceChildren(...[['board','Board',questions.filter(one=>!one.answer).length,'open questions'],['incidents','Incidents',news,'changes'],
        ['release','Release',Object.values(data.record.release.items).filter(one=>one.today).length,'today'],['notes','Notes']].map(([id,name,number,what])=>{
        const node=element('a',name);
        node.href='#'+id;
        if(number) node.append(element('strong',number+' '+what));
        return node;
    }));
    $('text').textContent=data.notes;
    $('teams').hidden=!data.canSend;
    $('teams').textContent=!data.record.sentAt ? 'Send questions to Teams' : data.record.repliedAt ? 'Send answers again' : 'Send answers to Teams';
    $('message').textContent=[data.message.title,...data.message.parts.map(part=>[part.icon+' '+part.title,...part.list.flatMap(one=>one.who ? ['👤 '+one.who,...one.list] : [one]).map(line=>line.replaceAll('\n','\n     ')),part.legend].filter(Boolean).join('\n'))].join('\n\n');
    $('sending').textContent=!data.canSend ? 'Teams is not connected yet. This is the message it would send.' : (data.sendAt ? 'Sent by itself on working days: questions at '+data.sendAt+(data.replyAt ? ', answers at '+data.replyAt : '')+', while this tool runs. ' : 'Sent only when you click. ')+(data.record.sentAt ? 'Questions sent '+time(data.record.sentAt)+'. ' : '')+(data.record.repliedAt ? 'Answers sent '+time(data.record.repliedAt)+'.' : '');
    $('finish').textContent=data.canSave ? 'Finish and save to Confluence' : 'Finish';
    $('finish').title=(data.canSave ? 'Writes these notes to the page of this sprint. Saving again replaces the notes of today. ' : '')+'The next daily shows changes from this moment.';
    $('saved').replaceChildren(...(data.record.finishedAt ? ['Finished '+time(data.record.finishedAt)+' ',...(data.record.page ? [link(data.record.page,'Open page')] : [])] : []));
}
for(const node of document.querySelectorAll('[data-view]')) node.addEventListener('click',()=>{ view=node.dataset.view; localStorage.setItem('daily.view',view); drawBoard(); });
$('read').addEventListener('click',read);
$('owner').addEventListener('change',()=>send('release',{owner:$('owner').value}));
$('ask').addEventListener('submit',async event=>{
    event.preventDefault();
    const {text,who}=$('ask').elements;
    if(await send('ask',{text:text.value,who:who.value})) text.value='';
});
$('copy').addEventListener('click',()=>copy(data.notes));
$('teams').addEventListener('click',async()=>{
    $('teams').disabled=true;
    if(await send('send')) notice('Sent to Teams.');
    $('teams').disabled=false;
});
$('finish').addEventListener('click',async()=>{
    $('finish').disabled=true;
    if(await send('finish')) notice('The daily is finished.',false,data.record.page);
    $('finish').disabled=false;
});
load().then(()=>{ if(data && !data.busy && (!data.model || Date.now()-data.readAt>600000)) return read(); }).catch(()=>{ $('run').textContent='The server is not reachable.'; });
