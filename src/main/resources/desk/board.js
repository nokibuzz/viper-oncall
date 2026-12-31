const $ = id => document.getElementById(id);
const esc = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const time = instant => instant ? instant.slice(11,16) : 'never';
const tag = (text,color='') => `<span class="tag ${color}">${esc(text)}</span>`;
const scope = s => [s.service,s.environment,s.region].map(esc).join(' / ');
const labels = {REPLY:'Record reply', ESCALATE:'Record escalation review', INCIDENT:'Incident', BUG:'Bug',
    PLANNED:'Planned work', OTHER:'Other team', ASSIGN:'Assign on-duty engineer', RESOLVE:'Confirm recovery',
    HANDOFF:'Confirm development handoff', CHECK_NEEDED:'Check needed'};
let state, selected, timer, busy=false;
function tab(id) {
    for(const btn of document.querySelectorAll('[data-tab]')) {
        const active=btn.dataset.tab===id;
        btn.classList.toggle('active',active);
        $(btn.dataset.tab).hidden=!active;
    }
    $('simulation').hidden=$('summary').hidden=id!=='shift';
    $('new').hidden=id!=='library';
    $('download').hidden=id!=='handoff';
    $('feedback').textContent='';
    $('heading').textContent={shift:'Shift overview',handoff:'Daily & handoff',library:'Knowledge base'}[id];
}
const headline=c=>c.latest.kind==='RECOVERED'?'Recovery reported':c.title.split(' · ')[0];
function render() {
    const {board:b,remaining}=state;
    const current=b.cases.find(c=>c.id===selected) || b.cases[0];
    selected=current.id;
    $('time').textContent=time(b.now)+' UTC';
    $('step').disabled=remaining===0;
    if(!remaining) pause();
    $('play').disabled=!remaining;
    const urgent=b.cases.filter(c=>c.urgent);
    $('alarm').innerHTML=urgent.length ? `<div class="callout"><strong>Possible P1 · Review now &nbsp; ${urgent.map(c=>esc(c.id)).join(', ')}</strong>
        <button data-open="${esc(urgent[0].id)}">Review impact →</button></div>`:'';
    $('open').textContent=b.cases.filter(c=>!c.outcome).length+' open';
    $('queue').innerHTML=b.cases.map(c=>`<button class="ticket ${selected===c.id?'selected':''}" data-open="${esc(c.id)}">
        <span class="between"><span class="code">${esc(c.id)} · ${time(c.history.at(-1).at)}</span>
        ${c.urgent?tag('Possible P1','red'):c.outcome?tag('Reviewed','green'):tag(labels[c.classification],c.classification==='CHECK_NEEDED'?'amber':'')}</span>
        <strong>${esc(headline(c))}</strong><span class="muted">${scope(c.scope)}</span></button>`).join('');
    $('coverage').innerHTML=b.coverage.map(r=>`<div class="meter"><div class="row"><strong>${esc(r.scope.service)}</strong>
        ${tag(r.state,{'Green check':'green',Review:'amber',Worsening:'red'}[r.state])}</div>
        <div class="muted">${esc(r.scope.environment)} / ${esc(r.scope.region)} · last read ${time(r.lastRead)}</div></div>`).join('');
    $('unread').textContent=b.notices.length;
    document.title=(b.notices.length?'('+b.notices.length+') ':'')+'ViperOnCall';
    $('notices').innerHTML=b.notices.map(n=>`<div class="notice ${n.urgent?'urgent':''}"><p>${esc(n.text)}</p>
        <div class="notice-foot">${n.caseId?`<button data-open="${esc(n.caseId)}">${esc(n.caseId)} ↗</button>`:'<small>SHIFT</small>'}
        <button class="seen" data-seen="${esc(n.id)}">Mark seen</button></div></div>`).join('') || '<p class="note">No unread notices</p>';
    $('daily').textContent=b.daily;
    renderCase(current);
    inspection(b);
}
function renderCase(c) {
    const action=a=>`<button data-action="${a}" class="${['INCIDENT','ASSIGN','RESOLVE','HANDOFF'].includes(a)?'primary':''}">${labels[a]}</button>`;
    const options=['INCIDENT','BUG','PLANNED','OTHER'];
    const choices=c.actions.filter(a=>a!=='REPLY'&&!options.includes(a));
    const classify=c.actions.includes('INCIDENT')?`<select id="classify" aria-label="Classify case">
        <option value="">Classify case…</option>${options.map(a=>`<option value="${a}">${labels[a]}</option>`).join('')}
        </select><button class="primary" id="confirm" disabled>Confirm</button>`:'';
    const previous=$('case').dataset.id===c.id;
    const expanded=previous?[...$('case').querySelectorAll('details[id][open]')].map(d=>d.id):[];
    const selection=previous?$('classify')?.value:null;
    $('case').dataset.id=c.id;
    $('case').innerHTML=`<div class="body">
        <small>${esc(c.id)} &nbsp; / &nbsp; ${scope(c.scope)}</small>
        <h2>${esc(headline(c))}</h2>
        <div class="muted">Owner · ${esc(c.owner||'Unassigned')} &nbsp; / &nbsp; ${esc(labels[c.classification])}</div>
        <div class="badges">${c.conflict?tag('Conflicting signals','amber'):''}
        ${c.needsReply?tag('Awaiting reply','amber'):''}${c.urgent?tag('Possible P1','red'):''}${c.outcome?tag(c.outcome,'green'):''}</div>
        ${c.latest.detail!==headline(c)?`<p class="update"><small>LATEST · ${time(c.latest.at)} UTC</small><br>${esc(c.latest.detail)}</p>`:''}
        <div class="next"><small>NEXT CHECK</small><p>${esc(c.nextCheck)}</p>${library.link(c)}</div>
        <div class="badges">${classify}${choices.map(action).join('')}</div>
        </div>
        ${c.draft?`<details id="reply"><summary>Reply draft</summary><p class="draft">${esc(c.draft)}</p>
        <div class="badges"><button id="copy">Copy draft</button>${action('REPLY')}</div></details>`:''}
        <details id="timeline"><summary>Timeline · ${c.history.length} entries</summary>
        ${c.history.toReversed().map(e=>`<div class="line"><time>${time(e.at)}</time><div>
        <strong>${esc(e.source)}</strong> <small>· ${esc(e.reference)}</small><p>${esc(e.text)}</p></div></div>`).join('')}</details>`;
    for(const id of expanded) if($(id)) $(id).open=true;
    if(classify) {
        $('classify').onchange=()=>{
            $('confirm').disabled=!$('classify').value;
            $('confirm').dataset.action=$('classify').value;
        };
        if(selection){ $('classify').value=selection; $('classify').onchange(); }
    }
    if(c.draft) $('copy').onclick=async()=>{
        try {await navigator.clipboard.writeText(c.draft); $('feedback').textContent='Draft copied. Nothing sent.'}
        catch {$('feedback').textContent='Clipboard unavailable. Select the draft to copy it.'}
    };
}
async function refresh(command) {
    if(busy) return;
    busy=true;
    try {
        if(command) {
            const result=await fetch('/api/'+command,{method:'POST',headers:{'X-Revision':state.revision}});
            if(!result.ok) {
                $('feedback').textContent='The shift changed. Review the latest state before retrying.';
                pause();
            } else $('feedback').textContent=command.startsWith('case/')?'Decision recorded in the simulation.':'';
        }
        const response=await fetch('/api/shift');
        if(!response.ok) throw Error();
        const update=await response.json();
        if(!state || state.revision!==update.revision) {
            state=update;
            render();
        }
    } catch {
        pause();
        $('feedback').textContent='Shift desk unavailable. Displayed readings may be stale.';
    } finally {busy=false}
}
document.addEventListener('click',e=>{
    const button=e.target.closest('button');
    if(!button) return;
    const d=button.dataset;
    if(d.tab) {tab(d.tab); if(d.tab==='library') library.load();}
    if(d.close) $(d.close).close();
    if(d.article) {
        if($('results').contains(button)) {
            library.selected=d.article; library.render();
            if(window.innerWidth<701) $('article').scrollIntoView();
        } else library.open(d.article,d.paragraph);
    }
    if(d.open) {
        $('notifications').close();
        query=''; $('question').value='';
        selected=d.open; tab('shift'); render();
        if(window.innerWidth<701) $('case').scrollIntoView({behavior:'smooth'});
    }
    if(d.seen) refresh('seen/'+d.seen);
    if(d.action) refresh('case/'+selected+'/'+d.action);
});
function pause() {
    clearInterval(timer); timer=null;
    $('play').textContent='▷ Play';
}
$('play').onclick=()=>{
    if(timer) return pause();
    $('play').textContent='Ⅱ Pause';
    timer=setInterval(()=>refresh('step'),12000);
    refresh('step');
};
$('step').onclick=()=>refresh('step');
$('reset').onclick=()=>{
    pause(); selected=null; query=''; $('question').value=''; refresh('reset');
};
$('download').onclick=()=>{
    const link=document.createElement('a');
    link.href=URL.createObjectURL(new Blob([state.board.daily],{type:'text/markdown'}));
    link.download='shift-handoff.md'; link.click(); URL.revokeObjectURL(link.href);
};
$('inbox').onclick=()=>$('notifications').showModal();

// Resolve only known scopes, symptoms and context. Free text never leaves this page.
let query='', context;
$('ask').onsubmit=e=>{
    e.preventDefault();
    if(!state) return;
    query=normalize($('question').value)||'status';
    context=selected;
    inspection(state.board);
};
function inspection(b) {
    const active=b.cases.filter(c=>!c.outcome);
    const confirmed=active.filter(c=>c.classification==='INCIDENT').length;
    const gaps=b.coverage.filter(r=>r.state==='Unknown');
    $('summary').textContent=`${confirmed} confirmed · ${active.filter(c=>c.classification==='CHECK_NEEDED').length} awaiting triage`;
    $('gap').textContent=gaps.length?`${gaps.length} missing or stale`:'Up to date';
    if(!query) { $('answer').innerHTML=''; return; }
    const {cases, coverage}=selectEvidence(b, query, context);
    const q=query;
    const box=$('answer');
    const articles=library.search(q).slice(0,3);
    const references=articles.filter(a=>!cases.some(c=>library.related(c)?.id===a.id));
    const unknown=coverage.filter(r=>r.state==='Unknown').map(r=>scope(r.scope));
    const header=`<div class="between"><strong>Shift check · ${time(b.now)} UTC</strong><button id="dismiss">Close</button></div>`;
    const findings=cases.map(c=>{
        const last=c.latest;
        const reading=coverage.find(r=>sameScope(r.scope,c.scope));
        const {status: assessment, dashboard}=assessCase(c,reading);
        const guide=library.related(c);
        const topic=last.kind==='DELAY'?'active workers dependency failures':
            guide?.id==='sample-access'?'upstream access permissions':'';
        const showDashboard=dashboard && dashboard.reference!==last.id;
        const prompt=c.outcome||c.nextCheck;
        const status=c.outcome?'Reviewed':c.urgent?'Possible P1 · immediate review':labels[c.classification];
        return `<div class="finding"><button data-open="${esc(c.id)}">${esc(c.id)} ↗</button>
            <div><strong>${scope(c.scope)} · ${esc(status)}</strong>
            <p><b>${esc(assessment)}</b></p>
            <p>${esc(last.detail)}</p>
            <small>${esc(last.source)} · ${time(last.at)} UTC · ${esc(last.id)}</small>
            ${showDashboard?`<p>${esc(dashboard.text)}</p><small>${esc(dashboard.source)} ·
                ${time(dashboard.at)} UTC · ${esc(dashboard.reference)}</small>`:''}
            <p><b>Review</b> · ${esc(prompt)}</p>
            ${guide?library.citation(guide,topic):''}</div></div>`;
    }).join('');
    box.innerHTML=header+(findings||'<p>No matching case. This does not establish service health.</p>')+
        (unknown.length?`<p><strong>Missing or stale dashboard</strong> · ${unknown.join(', ')}. Verify the source before drawing conclusions.</p>`:'')+
        references.map(a=>library.citation(a,q)).join('');
    $('dismiss').onclick=()=>{query='';$('question').value='';box.replaceChildren()};
}
