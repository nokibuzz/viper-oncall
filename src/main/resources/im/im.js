'use strict';

const $ = id=>document.getElementById(id);
const element=(name,value)=>{
    const node=document.createElement(name);
    if(value!=null) node.textContent=value;
    return node;
};
// One text per action: the tooltip on the button and the row in the guide.
const actions={
    'Check now':['Reads Jira, Grafana and Confluence again.','Jira, Grafana, Confluence, GitLab, Jenkins','Nothing. The same check runs by itself on workdays: Grafana every 15 minutes, Jira every 30, everything every 2 hours.'],
    'Status':['Your own marker: New, I am on it, Escalated, Waiting.','None','Only this computer. Nobody else sees it, it sends no message and does not change Jira.'],
    'Analyze':['Collects evidence and asks an AI model for a cause and next steps.','VictoriaLogs for log problems, Jira for tickets, Grafana text for alerts, then the AI model','Saves the proposal on this computer. Masked evidence goes to the model provider. Costs a few cents.'],
    'Stronger model':['Asks a stronger and more expensive model. Use it when the proposal is weak.','The same evidence, stronger AI model','Replaces the proposal on this computer.'],
    'Check in Snyk':['Compares the ticket with what Snyk finds now: whether each problem still exists, in which service and library, which version solves it, and whether it goes through the shared parent. No AI model.','Snyk, Jira for the linked tickets, GitLab for the pom files','Saves the result on this computer. Nothing changes in Snyk, Jira or GitLab.'],
    'Show Snyk problems':['Explains a failed Snyk check: what failed, whether this merge request brought it, which change did, and a proposal. Can take a minute. No AI model.','GitLab for the pom files and comments, Maven on this computer for the library versions, Snyk for known problems','Saves the result on this computer. Maven may download libraries into its local folder. Nothing changes in Snyk or GitLab.'],
    'Propose fix':['Prepares a tested code change for the component.','VictoriaLogs for evidence, GitLab and Jenkins for the deployed version and its code, a small AI model for the change, Maven for the tests','A separate copy of the code on this computer. Nothing is committed or pushed. Masked evidence and the related source files go to the model provider.'],
    'Create tickets and branches':['Opens a form for the bug. Nothing is created before you click Create in Jira and GitLab.','None','Nothing yet.'],
    'Create in Jira and GitLab':['Creates a bug assigned to you, its sub-task, a release ticket, and one branch for the fix and one for the release. No AI model.','Jira, GitLab','Creates three Jira tickets and two branches. A retry does not create them twice.'],
    'Change on local branch':['Applies the tested change to the fix branch in your own local folder. Stops when you have uncommitted changes there.','Git on this computer','Files in your local folder, not committed. Switches that folder to the fix branch.'],
    'Read my local changes':['Lists the files you changed on the fix branch after the merge request was opened, so you can add them to it.','Git on this computer','Nothing.'],
    'Commit and update MR':['Commits the listed files with your message and pushes the fix branch. The open merge request gets the new commit and Jenkins builds it again.','Git, GitLab, Jenkins','A commit under your name on the fix branch. Nothing is merged.'],
    'Create MR':['Commits the listed files with your message, pushes the fix branch and opens the merge request to the release branch. The tool then follows the Jenkins build.','Git, GitLab, Jenkins','A commit under your name, the fix branch in GitLab and one merge request. Nothing is merged.'],
    'Publish on test env':['Appears after a successful build. Puts that version on the test environment and waits until the new pods run.','GitLab for the version file, VictoriaLogs for the pods','The shared test environment: a merge request with the new version, merged automatically. Production is refused.'],
    'Merge into develop and publish on test env':['Merges the fix branch into the newest develop, waits for the develop build and publishes it on the test environment. Use it when the test environment normally runs develop. Asks for a second click.','Git, GitLab, Jenkins, VictoriaLogs for the pods','The shared develop branch in GitLab, without a merge request, and the shared test environment. Stops on a conflict and pushes nothing. Production is refused.'],
    'Test on environment':['Checks that the deployed version contains the fix, then reads the logs for up to 20 minutes while you send the test case. An AI model gives the verdict.','GitLab and Jenkins for the version, VictoriaLogs for the logs, then the small AI model, and a stronger one if it cannot decide','Nothing on the environment. Saves the result on this computer. Masked log lines go to the model provider. No model runs until something is logged.'],
    'Notifications':['Lists everything unread, production first. Show opens the problem in the list, also when a filter hides it.','None','Only this computer. A problem you open stops pulsing and stays unread.'],
    'Desktop notifications':['Also shows a macOS or Windows notification for a new problem while this page is in the background. The page has to stay open.','The browser','Only this browser. The browser asks for permission once.'],
    'Mark read':['You have read it. Stops the pulsing and the sound and closes the eye when nothing else is unread.','None','Only this computer. The problem stays in the list.'],
    'Recovered, not an incident':['A shutdown that is over is hidden without a click. Use this for a card that is still listed, for example after Show again or when an error did not stop a client. Offered only when Grafana shows all clients RUNNING.','None. It uses the client states from the last Grafana check','Only this computer. The problem leaves the list for this environment and returns unread after a new shutdown or when a client stops. Show it again under Hidden by you.'],
    'Ignore non-prod incidents':['Hides everything outside production for 30 minutes, 1 hour, 2 hours or until midnight. No sound, no notification, and the eye ignores them too. Production and Jira tickets stay. A line above the list says how many are hidden.','None','Only this computer. The checks go on, and what arrived in the meantime appears as new afterwards.'],
    'Mark as resolved':['Use when you believe the problem is solved. Asks for a short description of the solution. The problem moves to Marked as resolved, and returns to review by itself when it happens again.','Confluence','Writes the entry of this problem in Confluence with the flag resolved. It is not a confirmed fix.'],
    'Not resolved':['Takes the flag back. The problem returns to Proposal to review.','Confluence','Changes the entry back to draft.'],
    'Hide ticket':['Removes a Jira ticket from this list until its Jira status changes.','None','Only this computer. Nothing changes in Jira. Show it again under Hidden by you.'],
    'Write notes':['Opens a template for your own notes. Propose fix follows them, so write there which problem to fix.','None','Saves notes on this computer only. Masked notes go to the model with Propose fix.'],
    'Edit notes':['Changes the notes shown above.','None','Saves notes on this computer only.'],
    'Save draft to Confluence':['Shares the reviewed text as an unverified proposal. Safe at any time, and you can save it again later.','Confluence','Writes a draft entry on the page of the component, under Known problems.'],
    'Confirm fix in Confluence':['Use only after the fix is released and the problem has stopped. It moves to Known fix.','Confluence','Writes a confirmed entry. The next time no AI model is needed.'],
    'Back to draft':['Use when a fix was confirmed too early. The problem returns to Proposal to review.','Confluence','Changes the entry back to draft.']};
const hint=text=>{
    const [name]=Object.keys(actions).filter(one=>text.startsWith(one) || (one==='Mark read' && text.startsWith('Mark all read')));
    return name ? actions[name][0]+' Changes: '+actions[name][2] : '';
};
const button=(text,action)=>{
    const node=element('button',text);
    node.title=hint(text);
    node.addEventListener('click',action);
    return node;
};
const time=value=>value?new Date(value).toLocaleString('en-GB'):'';
function link(url,label){
    try {
        if (new URL(url).protocol!=='https:') return element('span',label);
        const a=element('a',label);
        a.href=url;
        a.target='_blank';
        a.rel='noreferrer';
        return a;
    } catch { return element('span',label); }
}
// The result of an action stays on screen until the next one or until it is closed.
function notice(text,url,bad) {
    const box=$('notice');
    box.replaceChildren(element('span',text));
    if(url) box.append(link(url,'Open page'));
    box.append(button('Close',()=>{ box.hidden=true; }));
    box.className=bad ? 'bad' : '';
    box.hidden=false;
}
async function post(path,body) {
    try {
        const response=await fetch(path,{method:'POST',body});
        if (!response.ok) throw Error(response.status===409 ? 'Wait for the previous action to finish.' :
            (await response.json().catch(()=>({}))).reason);
        return true;
    } catch (error) {
        notice('Not done. The request failed: '+(error.message || 'try again.'),null,true);
        return false;
    }
}
const editors=new Map();
const reviews=new Map();
const forms=new Map();
const open=new Set();
const folds=new Map();
const openNext=new Set();
// Problems the IM joined into one card. A broken entry only means that nothing is joined.
const merged=new Set((()=>{ try { return JSON.parse(localStorage.getItem('im.merged')) ?? []; } catch { return []; } })());
let previous, latest, coverageShown;
const environmentOf=card=>card.scope?.[1] ?? card.environment;
const groupOf=name=>name.split('.')[0];
const environmentLabel=({place})=>place.group+(place.site ? ' · '+place.site : '');
const componentLabel=card=>card.component || card.scope?.[0] || 'No component';
function options(select,values,all) {
    const chosen=select.dataset.chosen ?? localStorage.getItem('im.'+select.id) ?? '';
    const list=[...new Set([...values,...(chosen ? [chosen] : [])])];
    select.replaceChildren(...[['',all],...list.map(value=>[value,value])].map(([value,label])=>{
        const node=element('option',label);
        node.value=value;
        return node;
    }));
    select.value=chosen;
}
const badge=(text,kind)=>{
    const node=element('span',text);
    node.className='badge '+(kind ?? '');
    return node;
};
// Red and purple are production, orange and yellow the other environments. The order is the importance.
const tones=['prod-high','prod','ticket','other-high','other'];
const worst=cards=>tones.find(tone=>cards.some(card=>card.tone===tone)) ?? '';
const toned=(node,tone)=>{ node.dataset.tone=tone; return node; };
// Seen here, until the server confirms it. An answer that was already on its way does not start the pulse again.
const seenHere=new Set();
const isFresh=card=>!card.readAt && !card.seenAt && !card.gone && !seenHere.has(card.id);
function pulse(node,cards) {
    const tone=worst(cards);
    if(!tone) delete node.dataset.pulse;
    else if(node.dataset.pulse!==tone) node.dataset.pulse=tone;
}
// Production first, then tickets, then the other environments. Each button is a filter with an unread count.
const inPlace=(card,name)=>!name || card.place.group===name || environmentLabel(card)===name;
function chips(cards,environments) {
    const chosen=localStorage.getItem('im.environment') ?? '';
    const names=environments.flatMap(({name,sites},index)=>[name,...sites.map(site=>name+' · '+site),
        ...(index===0 ? ['Tickets'] : [])]);
    const extra=cards.map(card=>card.place.group).filter(name=>!names.includes(name));
    const all=[...new Set([...names,...extra])];
    const current=all.includes(chosen) ? chosen : '';
    $('chips').replaceChildren(...['',...all].map(name=>{
        const unread=cards.filter(card=>!card.readAt && inPlace(card,name));
        const site=name.split(' · ')[1];
        const node=button((site ?? (name || 'All'))+' ',()=>{
            localStorage.setItem('im.environment',name);
            rows(latest);
        });
        const group=environments.find(one=>one.name===name.split(' · ')[0]);
        node.title=group ? 'Shows '+group.members.filter(member=>!site || member.toUpperCase().startsWith(site+'.')).join(', ') :
            name==='Tickets' ? 'Shows open tickets from the Jira Incident Board' : 'Shows everything';
        if(site) node.className='site';
        node.append(toned(badge(unread.length,unread.length ? 'new' : ''),worst(unread)));
        node.setAttribute('aria-pressed',String(name===current));
        return node;
    }));
    return current;
}
async function markRead(cards) {
    if(await post('/api/read',JSON.stringify({ids:cards.map(card=>card.id)}))) await refresh();
}
// A group button marks only the cards shown under it, so later arrivals stay unread.
function heading(text,cards,level) {
    const row=element('div');
    row.className='group';
    row.append(element(level ? 'h5' : 'h4',text+' · '+new Set(cards.map(card=>card.key)).size));
    const unread=cards.filter(card=>!card.readAt);
    if(unread.length) row.append(button('Mark all read ('+unread.length+')',()=>markRead(unread)));
    return row;
}
function analyzeButton(card,data) {
    const running=card.analysis?.status==='running';
    const start=button(running ? 'Analyzing…' : card.analysis?.text ? 'Analyze again' : 'Analyze',async()=>{
        reviews.delete(card.id);
        open.add(card.slot);
        previous=null;
        if(await post('/api/analyze?id='+card.id)) await refresh();
    });
    start.disabled=running;
    if(card.solution==='needs') start.className='primary';
    return start;
}
const snykFailed=card=>(card.snyk?.mrs ?? []).filter(mr=>mr.status==='failed' && !['merged','closed'].includes(mr.mr));
const snykWord={failed:'failed',passed:'passed',running:'running',error:'could not run',none:'no check found'};
function snykButton(card,label,state,ref) {
    const running=state?.status==='running';
    const node=button(running ? 'Reading Snyk…' : label,async()=>{
        open.add(card.slot);
        previous=null;
        if(await post('/api/snyk?id='+card.id+(ref ? '&mr='+encodeURIComponent(ref) : ''))) await refresh();
    });
    node.disabled=running;
    return node;
}
const said=(name,...parts)=>{ const node=element(name); node.append(...parts.filter(part=>part!==''&&part!=null)); return node; };
const snykId=one=>/^SNYK-/.test(one) ? link('https://security.snyk.io/vuln/'+one,one) : one;
function snykReport(box,{check,tickets}) {
    const found=check?.result;
    if(!found) return;
    box.append(element('p',(found.open ? 'Still there: '+found.open+' open' : found.unknown ? 'Nothing open where Snyk still scans' : 'Solved: nothing is open')+
        [['gone','solved'],['ignored','ignored in Snyk'],['unknown','not scanned any more']].filter(([name])=>found[name]).map(([name,label])=>', '+found[name]+' '+label).join('')+'. Checked '+time(check.at)+'.'));
    const rows=found.services.flatMap(one=>one.libraries.length ? one.libraries.map((lib,index)=>{
        const row=element('tr'),names=element('td',lib.group+' '+lib.version);
        names.append(element('small',lib.names.join(', ')));
        const ids=element('details');
        ids.append(element('summary',lib.issues.length+(lib.issues.length===1 ? ' problem' : ' problems')),...lib.issues.map(issue=>said('small',issue.severity+' · '+issue.title+' · ',snykId(issue.id))));
        names.append(ids);
        row.append(element('td',index ? '' : one.component+(one.branch ? ' ('+one.branch+')' : '')),names,element('td',(lib.fixed ?? 'No fixed version yet')+(lib.fixed && lib.unfixed ? ', '+lib.unfixed+' without a fix' : '')),
            element('td',{parent:'Yes. ',service:'No. ',unknown:'Not known. '}[lib.way]+lib.text));
        return row;
    }) : [said('tr',element('td',one.component+(one.branch ? ' ('+one.branch+')' : '')),element('td',one.gone ? 'solved' : one.ignored ? 'ignored in Snyk' : 'not scanned any more'),element('td'),element('td'))]);
    const list=element('table'),head=element('tr');
    head.append(...['Service','Library','Solved in','Through the shared parent?'].map(text=>element('th',text)));
    list.append(head,...rows);
    box.append(list);
    if(!(tickets.length || found.tickets.length)) box.append(element('p',found.possible.length ? 'No work ticket is linked. These mention the same problem:' : 'No work ticket was found for these problems.'),
        ...found.possible.map(one=>said('p',link(one.url,one.key),' '+one.status+' · '+one.summary)));
}
function snykProblem(one) {
    const box=element('div');
    box.className='problem';
    box.append(said('p',element('strong',one.severity+' · '+one.title),' ',one.id ? snykId(one.id) : one.cwes.join(', ')),
        element('p',one.pkg ? one.pkg.replace('/',':')+' '+(one.before ? one.before+' → ' : '')+one.version+(one.fixed ? ', solved in '+one.fixed : ', no fixed version yet') : one.file+':'+one.line+' · '+one.where+(one.text ? ' · '+one.text : '')));
    if(one.change) box.append(element('p','Change: '+one.change.text+(one.change.commit ? ' · commit '+one.change.commit.sha+' '+one.change.commit.title : '')));
    if(one.older) box.append(element('small','Snyk wrote this on an earlier commit. It may be solved already.'));
    if(one.advice) box.append(element('p','Proposal: '+one.advice));
    return box;
}
function snykResult(card,mr) {
    const box=element('div'),state=mr.found,found=state?.result;
    if(state?.status==='failed') box.append(element('small','Snyk could not be read ('+state.reason+').'));
    if(!found) return box;
    if(found.sha!==mr.sha) box.append(element('small','This result is for an earlier commit. Click again for the newest one.'));
    for(const [name,part] of [['libraries',found.libraries],['code',found.code]]) if(part) {
        box.append(element('p',part.introduced.length ? 'Brought by this merge request, in '+name+':' : 'This merge request brought no new problem in '+name+' that the tool can see.'),...part.introduced.map(snykProblem));
        if(part.existing.length) box.append(fold(card.slot+' '+mr.ref+' '+name,'Already there before: '+(part.existingCount ?? part.existing.length),'plain',!part.introduced.length,...part.existing.map(snykProblem)));
    }
    for(const gap of found.gaps) box.append(element('p',gap));
    box.append(element('small','Checked '+time(state.at)+' with what Snyk knows now.'));
    return box;
}
function snykBlock(card) {
    const {report,check,tickets,mrs}=card.snyk,bad=snykFailed(card),box=fold(card.slot+' snyk','Snyk'+(bad.length ? ' · '+bad.length+' failed' : ''),'fix',true);
    if(report) {
        if(check?.status==='failed') box.append(element('small','Snyk could not be read ('+check.reason+').'));
        snykReport(box,card.snyk);
        for(const one of tickets) box.append(said('p','Work ticket: ',link(one.url,one.key),' '+one.status+' · '+one.summary));
    }
    const line=mr=>{
        const row=said('p',link(mr.url,mr.component+' !'+mr.iid),' to '+(mr.target ?? '')+' · Snyk '+snykWord[mr.status]+(mr.jenkins ? ' · Jenkins '+mr.jenkins : '')+' ');
        for(const one of mr.checks.filter(one=>['failed','canceled'].includes(one.status))) row.append('· '+one.name+': '+one.text+' ',link(one.url,'Open check'),' ');
        if(mr.status==='failed') row.append(snykButton(card,'Show Snyk problems',mr.found,mr.ref));
        return row;
    };
    for(const mr of mrs.filter(mr=>mr.status==='failed')) box.append(line(mr),snykResult(card,mr));
    const others=mrs.filter(mr=>mr.status!=='failed'),odd=others.filter(mr=>mr.status!=='passed');
    if(others.length) box.append(fold(card.slot+' snyk others','Other merge requests · '+(others.length-odd.length)+' passed'+(odd.length ? ', '+odd.length+' without a result' : ''),'plain',!bad.length && others.length<4,...odd.map(line),...others.filter(mr=>!odd.includes(mr)).map(line)));
    return box;
}
function analysisBlock(card,data) {
    const box=element('div');
    const result=card.analysis;
    if(card.known) box.append(element('small','Knowledge base: '+statusLabel[card.known.status]));
    if(result?.status==='failed') box.append(element('small','Analysis failed ('+result.reason+').'));
    // After a passed test the text is the cause, the fix and the proof.
    const flagged=card.known?.status==='resolved' && !card.resolved?.returned;
    const text=card.known?.status==='confirmed' || flagged ? card.known.text : card.report ?? result?.text ?? card.known?.text;
    if(!text) return box;
    let editor=reviews.get(card.id);
    if(!editor || editor.dataset.source!==text) {
        editor=element('textarea');
        editor.setAttribute('aria-label','Analysis to review');
        editor.dataset.source=text;
        editor.value=text;
        reviews.set(card.id,editor);
    }
    if(card.report && card.known?.status!=='confirmed') box.append(element('p','The test passed. You can save this text as a draft now. Confirm the fix only after it is released and the problem has stopped.'));
    else if(result?.text && !flagged) box.append(element('small','Source: '+result.model+
        (result.costUsd===null ? ' · cost unknown' : ' · $'+result.costUsd.toFixed(4))+
        ' · shared by all cards with this problem'));
    box.append(element('small','Review before saving. Nothing is implemented automatically.'),editor);
    if(card.saved) {
        const done=element('p','✓ Saved to Confluence as '+statusLabel[card.saved.status]+' · '+time(card.saved.at)+' ');
        done.className='done';
        if(card.saved.url) done.append(link(card.saved.url,'Open page'));
        box.append(done);
    }
    const store=async(node,confirmed,reopen)=>{
        node.disabled=true;
        node.textContent='Saving to Confluence…';
        const ok=await post('/api/knowledge?id='+card.id,JSON.stringify({text:editor.value,confirmed,reopen}));
        previous=null;
        await refresh();
        if(ok) {
            const now=latest.cards.find(one=>one.id===card.id);
            notice('✓ '+card.problem+': saved to Confluence as '+(confirmed ? 'a confirmed fix' : 'a draft')+
                '. It is now under '+sections.find(one=>one.id===now?.solution)?.title+'.',now?.saved?.url);
        }
    };
    if(data.canSave && card.known?.status==='confirmed') {
        const back=button('Back to draft',()=>store(back,false,true));
        box.append(back);
    } else if(flagged) {
        if(data.canSave) box.append(button('Not resolved',event=>store(event.currentTarget,false,true)));
        return box;
    } else if(data.canSave) {
        const draft=button('Save draft to Confluence',()=>store(draft,false));
        // Two clicks, because a confirmed entry leaves the list of open problems.
        const confirm=button('Confirm fix in Confluence',()=>{
            if(confirm.dataset.armed) return void store(confirm,true);
            confirm.dataset.armed='1';
            confirm.className='warn';
            confirm.textContent='Click again only if the released fix works';
        });
        box.append(draft,confirm);
    }
    if(data.canAnalyze && result?.canEscalate) box.append(button('Stronger model',async()=>{
        if(await post('/api/analyze?id='+card.id+'&stronger=1')) {
            notice('A stronger model is analyzing '+card.problem+'. The proposal below will be replaced.');
            await refresh();
        }
    }));
    return box;
}
function fixButton(card) {
    const running=card.fix?.status==='running';
    const start=button(running ? 'Preparing fix…' : card.fix ? 'Propose fix again' : 'Propose fix',async()=>{
        open.add(card.slot);
        previous=null;
        if(await post('/api/fix?id='+card.id)) await refresh();
    });
    start.disabled=running;
    return start;
}
const fixTitle={tested:'Proposed fix · tests pass',rejected:'Proposed fix · NOT usable, checks failed',outside:'No fix in this code',
    running:'Preparing a fix',failed:'The fix could not be prepared'};
function fixBlock(card,fix) {
    const id=card.slot+' fix '+fix.at,part=(name,...rest)=>fold(id+' '+name,...rest);
    if(fix.status==='running' || fix.status==='failed') {
        const box=element('section');
        box.className='fix '+fix.status;
        box.append(element('h3',fixTitle[fix.status]),element('p',fix.status==='running' ? fix.stage+'…' : 'Reason: '+fix.reason));
        return box;
    }
    const parts=[part('cause','Cause','cause',true,element('p',fix.cause))];
    const change=[element('p',fix.change)];
    if(fix.diff) {
        const lines=fix.diff.split('\n'),kind=line=>/^(\+\+\+|---|diff|index)/.test(line) ? 'file' : line[0]==='+' ? 'add' : line[0]==='-' ? 'del' : '';
        const count=name=>lines.filter(line=>kind(line)===name).length,files=lines.filter(line=>line.startsWith('+++')).length;
        const diff=element('pre');
        diff.className='diff';
        diff.append(...lines.map(line=>{
            const row=element('span',line+'\n');
            row.className=kind(line);
            return row;
        }));
        change.push(part('diff','Code · '+files+(files===1 ? ' file' : ' files')+' · +'+count('add')+' −'+count('del'),'code',false,diff));
    }
    parts.push(part('change','Change','change',true,...change));
    if(fix.tests || fix.error) {
        const about=[];
        if(fix.tests) about.push(element('p',fix.tests.reproduced.join(', ')+' fails without the fix and passes with it. '+
            (fix.tests.all-fix.tests.existing.length)+' of '+fix.tests.all+' tests of the module pass.'));
        if(fix.tests?.existing.length) about.push(part('existing',fix.tests.existing.length+' also fail without this change','code',false,element('p',fix.tests.existing.join(', '))));
        if(fix.tests?.adapted?.length) about.push(element('p','Changes an existing test: '+fix.tests.adapted.join(', ')+'. Check that the new behaviour is wanted.'));
        if(fix.error) about.push(element('pre',fix.error));
        // A failure or a changed test needs a look, so it is not folded away.
        parts.push(part('tests','Tests'+(fix.tests ? ' · '+(fix.tests.all-fix.tests.existing.length)+' of '+fix.tests.all+' pass' : ' · failed'),'tests',
            Boolean(fix.error || fix.tests?.adapted?.length),...about));
    }
    for(const [title,items] of [['Check in review',fix.risks],['Not solved by this fix',fix.remaining]]) if(items?.length) {
        const points=element('ul');
        points.append(...items.map(item=>element('li',item)));
        parts.push(part(title,title+' · '+items.length,'risk',true,points));
    }
    parts.push(part('origin','Where this comes from','plain',false,
        element('small',[fix.model,fix.costUsd===null ? 'cost unknown' : '$'+fix.costUsd.toFixed(4),Math.round(fix.durationMs/1000)+' s',
            fix.attempts+(fix.attempts===1 ? ' attempt' : ' attempts'),time(fix.at)].join(' · ')),
        element('small','Code: '+fix.component+', '+fix.branch+', commit '+fix.commit+' of '+fix.date+', read from GitLab for this fix'),
        ...(fix.base ? [element('small',fix.base)] : []),element('small','Folder of this proposal: '+fix.folder)));
    return part('all',fixTitle[fix.status],'fix '+fix.status,true,...parts);
}
const field=(label,node)=>{
    const box=element('label',label);
    box.className='field';
    box.append(node);
    return box;
};
const choice=(values,labelOf=value=>value)=>{
    const select=element('select');
    select.append(...values.map(value=>{ const node=element('option',labelOf(value)); node.value=value; return node; }));
    return select;
};
// Built once per card and kept, so a refresh does not lose what was typed. One problem can have a card per
// environment, and a node can be on the page only once, so the card is part of the id.
const formId=(kind,card)=>kind+' '+card.slot;
function form(id,build) {
    if(!forms.has(id)) forms.set(id,build());
    return forms.get(id);
}
// The step is done for the problem, so its form goes from every card of that problem.
function closeForms(kind,card) {
    for(const id of [...forms.keys()]) if(id.startsWith(kind+' '+card.key+'\n')) forms.delete(id);
}
// A part that folds. The choice is remembered across refreshes.
function fold(id,title,kind,shown,...nodes) {
    const box=element('details'),head=element('summary');
    box.className='fold '+kind;
    head.append(...[title].flat());
    box.open=folds.get(id) ?? shown;
    box.addEventListener('toggle',()=>folds.set(id,box.open));
    box.append(head,...nodes);
    return box;
}
function ticketForm(card) {
    const box=element('div'),title=element('input'),description=element('textarea'),impact=choice(card.tracking.impacts);
    title.value=card.tracking.title;
    title.maxLength=200;
    description.value=card.tracking.description;
    const create=button('Create in Jira and GitLab',async()=>{
        create.disabled=true;
        create.textContent='Creating…';
        const ok=await post('/api/work?id='+card.id,JSON.stringify({title:title.value,description:description.value,impact:impact.value}));
        create.disabled=false;
        create.textContent='Create in Jira and GitLab';
        if(ok) closeForms('work',card);
        previous=null;
        await refresh();
        const work=latest.cards.find(one=>one.id===card.id)?.work;
        if(ok && work) notice('✓ Created '+work.bug+', '+work.sub+' and '+work.release+' with two branches.',work.bugUrl);
    });
    create.className='primary';
    box.append(field('Bug title',title),field('Description',description),field('Business impact',impact),
        element('small','Affected version: '+card.component+'-'+(card.tracking.version ?? 'unknown')+'. The bug is assigned to you.'),create,
        button('Cancel',()=>{ forms.delete(formId('work',card)); rows(latest); }));
    return box;
}
const testTitle={watching:'Watching the logs',fixed:'FIXED','not fixed':'NOT FIXED',inconclusive:'No clear result',failed:'The test could not run'};
function testBlock(test) {
    const box=element('section');
    box.className='fix test '+test.status.replace(' ','-');
    box.append(element('h3',testTitle[test.status]+' · '+test.environment+' · '+test.version));
    if(test.status==='watching') {
        box.append(element('p','Send the test case now. Watching since '+time(test.since)+', until '+time(test.until)+' at the latest. '+
            (test.lines ? test.lines+' related log lines so far.' : 'No related log lines yet.')));
        if(test.gap) box.append(element('p',test.gap));
        return box;
    }
    box.append(element('p',test.reason));
    if(test.evidence?.length) { const list=element('ul'); list.append(...test.evidence.map(line=>element('li',line))); box.append(list); }
    box.append(element('small',[test.model ?? 'no AI model used',test.costUsd===null ? 'cost unknown' : '$'+(test.costUsd ?? 0).toFixed(4),
        'contains '+test.contains,time(test.at)].join(' · ')));
    return box;
}
// One click per step. The next step appears when the previous one is done.
function deliverySteps(card) {
    const {work,tracking}=card,parts=[];
    const act=(label,path,input,done)=>{
        const node=button(label,async()=>{
            node.disabled=true;
            const ok=await post(path+'?id='+card.id,JSON.stringify(input()));
            node.disabled=false;
            if(ok) done();
            previous=null;
            await refresh();
        });
        return node;
    };
    const line=(text,url,label)=>{ const row=element('p',text); if(url) row.append(' ',link(url,label)); parts.push(row); return row; };
    const {local,mr,build,publish,develop}=work,files=local?.files ?? [],merging=['building','publishing'].includes(develop?.status);
    if(!mr) {
        const apply=act(local ? 'Change on local branch again' : 'Change on local branch','/api/local',()=>({}),()=>notice('✓ The change is on '+work.hotfix+' in your local folder. It is not committed.'));
        if(!local) apply.className='primary';
        parts.push(apply);
    }
    if(local && (!mr || files.length)) {
        line('Changed in '+local.root+' on '+work.hotfix+(local.from ? ' (switched from '+local.from+')' : '')+'. Review it in your editor. Not committed:');
        const list=element('ul');
        list.append(...files.map(path=>element('li',path)));
        parts.push(list,form(formId('commit',card),()=>{
            const area=element('div'),message=element('input');
            message.value=work.hotfix+' '+work.title;
            const send=act(mr ? 'Commit and update MR' : 'Create MR','/api/submit',()=>({message:message.value,files:latest.cards.find(one=>one.id===card.id).work.local.files}),()=>{
                closeForms('commit',card);
                notice('✓ Committed and pushed. The merge request is open and Jenkins builds it now.');
            });
            send.className='primary';
            area.append(field('Commit message',message),send);
            return area;
        }));
    }
    if(mr) {
        line('Merge request:',mr.url,'!'+mr.iid+' '+mr.title);
        if(!files.length) parts.push(act('Read my local changes','/api/local',()=>({}),()=>notice('✓ Read. Changed files, if any, are listed under Tickets and branches.')));
    }
    if(mr && !build) line('Waiting for Jenkins to start the build.');
    if(build) line('Jenkins: '+build.version+' · '+build.result+' ',build.url,'Open build');
    if(work.gap) line(work.gap);
    const place=tracking?.places.find(one=>one.environment===tracking.target?.environment);
    if(build?.result==='SUCCESS' && !merging) {
        if(place && publish?.version!==build.version) {
            line(place.environment+' runs '+place.version+'. Publishing replaces it for everyone who uses '+place.environment+'.');
            const send=act('Publish on test env','/api/publish',()=>({environment:place.environment,version:build.version}),()=>notice('Publishing '+build.version+' on '+place.environment+'.'));
            if(!publish) send.className='primary';
            parts.push(send);
        }
        if(place) {
            line('Or keep the other features of develop: '+work.hotfix+' is merged into develop without a merge request, and the develop build goes to '+place.environment+'.');
            const both=act('Merge into develop and publish on test env','/api/develop',()=>({environment:place.environment}),
                ()=>notice(work.hotfix+' is in develop. The build is published on '+place.environment+' when Jenkins has finished.'));
            // Two clicks, because everybody works on develop.
            both.addEventListener('click',event=>{
                if(both.dataset.armed) return;
                event.stopImmediatePropagation();
                both.dataset.armed='1';
                both.className='warn';
                both.textContent='Click again to push to develop';
            },true);
            parts.push(both);
        } else line('No test environment is set up for publishing this component.');
    }
    if(develop) {
        const what={building:develop.build ? 'Jenkins builds it now.' : 'Waiting for Jenkins to start the build.',publishing:'Publishing on '+develop.environment+'.',done:'Built and published.',
            failed:'The develop build did not succeed. Nothing was published.',stopped:'Not published: '+develop.reason+'.'}[develop.status];
        line(work.hotfix+(develop.already ? ' was already in ' : ' is merged into ')+develop.branch+' ('+develop.sha.slice(0,8)+'). '+what,develop.build?.url,develop.build?.version);
    }
    if(publish) {
        const what={merging:publish.manual ? 'GitLab did not accept the automatic merge. Merge it yourself.' : 'Waiting for the version change to be merged.',
            merged:'Version changed. Waiting for the new pods to start.',running:'The new version is running.',closed:'The version change was closed without a merge.'}[publish.status];
        line(publish.environment+': '+publish.version+' (before: '+publish.previous+'). '+what,publish.url,'Open version change');
    }
    return parts;
}
function workBlock(card) {
    const {work,tracking}=card,done=work?.hotfix && work.releaseBranch,id=formId('work',card);
    const box=fold(card.slot+' work','Tickets and branches'+(work?.bug ? ' · '+work.bug : ''),'fix work',true);
    const places=environmentsOf(card.key);
    if(places.length>1) box.append(element('small','One set of tickets for this problem in '+places.join(', ')+'. A step done here counts for all of them.'));
    if(work) for(const [name,key,url,branch] of [['Bug',work.bug,work.bugUrl],['Fix',work.sub,work.subUrl,work.hotfix],['Release',work.release,work.releaseUrl,work.releaseBranch]]) if(key) {
        const row=element('p',name+': ');
        row.append(link(url,key));
        if(branch) row.append(' · branch ',link(work.repository ? work.repository+'/-/tree/'+branch : '',branch));
        box.append(row);
    }
    if(!done) {
        if(work) box.append(element('p','Not finished. Create continues with the missing parts.'));
        if(forms.has(id)) box.append(forms.get(id));
        else box.append(button('Create tickets and branches',()=>{ form(id,()=>ticketForm(card)); rows(latest); }));
        return box;
    }
    box.append(...deliverySteps(card));
    const tests=work.tests ?? [];
    if(work.publish && !tests.some(test=>test.status==='watching')) box.append(form(formId('test',card),()=>{
        const area=element('div'),where=choice(tracking.places.map(one=>one.environment),name=>name),text=element('textarea');
        text.value=tracking.steps;
        // Production is first in the list and is not the place for a first test.
        const other=tracking.places.find(one=>groupOf(one.environment)!==groupOf(tracking.places[0].environment));
        if(work.publish ?? other) where.value=(work.publish ?? other).environment;
        const start=button('Test on environment',async()=>{
            start.disabled=true;
            start.textContent='Checking the version…';
            const ok=await post('/api/test?id='+card.id,JSON.stringify({environment:where.value,steps:text.value}));
            start.disabled=false;
            start.textContent='Test on environment';
            if(ok) { closeForms('test',card); notice('Watching '+where.value+'. Send the test case now.'); }
            previous=null;
            await refresh();
        });
        area.append(field('Environment',where),field('Test case and expected result',text),start);
        return area;
    }));
    box.append(...tests.slice(0,3).map(testBlock));
    return box;
}
// The words of the person who solved it go to Confluence with the flag.
function resolveForm(card) {
    const area=element('div'),note=element('textarea');
    area.className='resolve';
    note.className='short';
    note.placeholder='For example: the other team raised the timeout. Leave it empty if you do not know.';
    const send=button('Save as resolved in Confluence',async()=>{
        send.disabled=true;
        send.textContent='Saving to Confluence…';
        const text=reviews.get(card.id)?.value.trim() || card.known?.text || card.analysis?.text || 'What: '+card.problem+', '+card.reasons.join(', ');
        const ok=await post('/api/knowledge?id='+card.id,JSON.stringify({text,note:note.value,resolved:true}));
        send.disabled=false;
        send.textContent='Save as resolved in Confluence';
        if(ok) closeForms('resolve',card);
        previous=null;
        await refresh();
        if(ok) notice('✓ '+card.problem+' is marked as resolved. It returns to review when it happens again.',latest.cards.find(one=>one.id===card.id)?.saved?.url);
    });
    send.className='primary';
    send.title=hint('Mark as resolved');
    area.append(field('What solved it? This is saved in Confluence.',note),send,button('Cancel',()=>{ closeForms('resolve',card); rows(latest); }));
    return area;
}
// The one thing to do now. It follows the same order as the buttons.
function nextStep(card) {
    const {work,fix}=card;
    if(card.known?.status==='confirmed' || !(work || (card.tracking && fix?.status==='tested'))) return '';
    if(!work) return 'Review the proposed fix, then click Create tickets and branches.';
    if(!work.hotfix || !work.releaseBranch) return 'Click Create tickets and branches to finish the missing parts.';
    const {local,mr,build,publish,develop}=work,test=work.tests?.[0];
    if(!mr) return local ? 'Review the changed files in your editor, then click Create MR.' : 'Click Change on local branch.';
    if(local?.files?.length) return 'Review the changed files, then click Commit and update MR.';
    if(!build || !build.result) return 'Wait for the Jenkins build.';
    if(build.result!=='SUCCESS') return 'The Jenkins build did not succeed. Open the build.';
    if(snykFailed(card).some(one=>one.iid===mr.iid && one.component===card.component)) return 'The build passed, but the Snyk check failed. Click Show Snyk problems.';
    if(['building','publishing'].includes(develop?.status)) return 'Wait until develop is built and published on '+develop.environment+'.';
    if(develop?.status==='failed' && publish?.version!==build.version) return 'The develop build did not succeed. Open the build.';
    if(!publish || ![build.version,develop?.build?.version].includes(publish.version)) return 'Click Publish on test env, or Merge into develop and publish on test env when the environment normally runs develop.';
    if(publish.status!=='running') return 'Wait until the new version runs on '+publish.environment+'.';
    if(test?.status==='watching') return 'Send the test case on '+test.environment+' now.';
    if(test?.version===publish.version && test.status==='fixed') return 'Test passed. Get !'+mr.iid+' approved and merged, then release it. '+
        'You can click Save draft to Confluence now. Click Confirm fix in Confluence only after the released fix works.';
    if(test?.version===publish.version && test.status==='not fixed') return 'The fix did not work. Click Propose fix again.';
    return 'Click Test on environment, then send the test case.';
}
const statusLabel={confirmed:'confirmed',draft:'draft',resolved:'marked as resolved'};
const kindOf=card=>card.problem.split(' · ').at(-1);
const when=card=>Date.parse(card.times?.[0] ?? '') || card.at;
// What the tool knows about solving a problem. The first section is where the IM is needed.
const sections=[
    {id:'needs',title:'Needs a solution',chip:'NO SOLUTION YET',note:'The tool does not know how to solve these.'},
    {id:'review',title:'Proposal to review',chip:'PROPOSAL',note:'Check the proposal, then confirm it.'},
    {id:'known',title:'Known fix',chip:'KNOWN FIX',note:'Confirmed in the knowledge base.'},
    {id:'resolved',title:'Marked as resolved',chip:'RESOLVED',note:'Not proved yet. Returns to review when it happens again.'}];
const handlingLabel={'':'New',working:'I am on it',escalated:'Escalated',waiting:'Waiting'};
function handlingSelect(card) {
    const select=element('select');
    select.setAttribute('aria-label','Status of '+card.problem);
    select.title=actions.Status[0]+' Changes: '+actions.Status[2];
    select.className='handling '+(card.handling?.value ?? '');
    for(const [value,label] of Object.entries(handlingLabel)) {
        const node=element('option',label);
        node.value=value;
        select.append(node);
    }
    select.value=card.handling?.value ?? '';
    if(card.handling) select.title='Since '+time(card.handling.at)+'. '+select.title;
    select.addEventListener('change',async()=>{
        select.blur();
        if(await post('/api/handling?id='+card.id,JSON.stringify({value:select.value}))) await refresh();
    });
    return select;
}
const environmentsOf=key=>[...new Set([...latest.cards].filter(card=>card.key===key).sort((a,b)=>a.place.rank-b.place.rank).map(environmentLabel))];
// One problem on several environments. The chip names the others and joins them into one card or splits them again.
function sameChip(card,cards) {
    const all=environmentsOf(card.key),here=new Set(cards.map(environmentLabel)),others=all.filter(name=>!here.has(name));
    const joined=merged.has(card.key);
    if(all.length<2) return null;
    const short=name=>name.split(' · ').at(-1);
    const quiet=name=>latest.cards.filter(one=>one.key===card.key && environmentLabel(one)===name).every(one=>one.gone) ? ' (not reported now)' : '';
    if(!others.length && !joined) {
        const all=element('div');
        all.className='same';
        all.append(element('strong','Same problem on'),' '+environmentsOf(card.key).map(name=>short(name)+quiet(name)).join(', '));
        return all;
    }
    const node=button('',()=>{
        if(joined) merged.delete(card.key); else merged.add(card.key);
        localStorage.setItem('im.merged',JSON.stringify([...merged]));
        // The joined or split cards stay open if this one was open.
        if(open.has(card.slot)) for(const one of latest.cards) if(one.key===card.key) openNext.add(card.key);
        rows(latest);
        openNext.clear();
        document.querySelector('article[data-key="'+CSS.escape(card.key)+'"]')?.scrollIntoView({block:'center'});
    });
    node.className='same';
    node.append(element('strong',joined ? 'Same problem on' : 'Same as'),' '+(joined ? all : others).map(name=>short(name)+quiet(name)).join(', '),
        element('span',joined ? 'Show separately' : 'Join into one card'));
    node.title='The same problem. Analysis, fix, tickets and status are shared by all its environments.';
    return node;
}
// Cards with the same problem key are one item: one description, one analysis, one read button.
function item(cards,data,path) {
    const newest=[...cards].sort((a,b)=>when(b)-when(a))[0],card={...newest,slot:newest.key+'\n'+path};
    const unread=cards.filter(one=>!one.readAt);
    const urgent=cards.some(one=>one.urgent);
    const box=toned(element('article'),worst(cards));
    box.dataset.key=card.key;
    box.dataset.ids=cards.map(one=>one.id).join(' ');
    box.tabIndex=-1;
    if(cards.some(one=>one.id===focused)) box.classList.add('focused');
    if(openNext.has(card.key)) open.add(card.slot);
    box.classList.add(card.solution,...(unread.length ? ['unread'] : []));
    const where=[...new Set(cards.map(one=>environmentOf(one)).filter(Boolean))];
    const title=element('div',card.scope ? componentLabel(card)+' · '+where.join(', ') : card.problem);
    title.className='title';
    const flags=element('div');
    flags.className='flags';
    if(urgent) flags.append(badge('URGENT','urgent'));
    flags.append(badge(sections.find(one=>one.id===card.solution).chip,card.solution));
    if(unread.length) flags.append(badge('NEW','new'));
    if(card.resolved?.returned) flags.append(badge('RETURNED','needs'));
    if(snykFailed(card).length) flags.append(badge('SNYK FAILED','needs'));
    if(card.draft) flags.append(badge('NOTES'));
    if(card.work) flags.append(badge(card.work.tests?.[0]?.status==='fixed' ? 'TEST PASSED' : card.work.bug,'review'));
    const same=sameChip(card,cards);
    if(card.gone) flags.append(badge('NO LONGER REPORTED'));
    if(card.fix?.status==='tested') flags.append(badge('FIX PROPOSED','review'));
    if(cards.length>1 && card.count===undefined) flags.append(badge('×'+cards.length));
    if(card.severity && card.severity!=='Unknown') flags.append(badge(card.severity,card.severity.toLowerCase()));
    const meta=element('div',card.scope ?
        [[...new Set(cards.map(kindOf))].join(' + '),'last '+time(when(card)),...(card.errors ?? []).slice(0,2)].join(' · ') :
        cards.slice(0,4).map(one=>[environmentOf(one),...one.reasons].filter(Boolean).join(' · ')).join(' | '));
    meta.className='meta';
    const head=element('div');
    head.append(flags,title,meta);
    const actions=element('div');
    actions.className='actions';
    actions.append(handlingSelect(card));
    if(data.canAnalyze && !['known','resolved'].includes(card.solution)) actions.append(analyzeButton(card,data));
    if(card.snyk?.report) actions.append(snykButton(card,'Check in Snyk',card.snyk.check));
    if(card.canFix && card.solution!=='resolved') actions.append(fixButton(card));
    const resolving=formId('resolve',card);
    if(card.canResolve && card.solution!=='resolved' && !forms.has(resolving)) actions.append(button('Mark as resolved',()=>{ form(resolving,()=>resolveForm(card)); rows(latest); forms.get(resolving).querySelector('textarea').focus(); }));
    if(unread.length) actions.append(button(unread.length>1 ? 'Mark read ('+unread.length+')' : 'Mark read',()=>markRead(unread)));
    for(const one of cards.filter(one=>one.clients && !one.clients.stopped && !one.gone)) {
        const node=button('Recovered, not an incident'+(cards.length>1 ? ' ('+environmentOf(one)+')' : ''),async()=>{
            if(await post('/api/recover?id='+one.id)) await refresh();
        });
        actions.append(node);
    }
    if(card.source==='Incident Board') actions.append(button('Hide ticket',async()=>{
        if(await post('/api/dismiss?id='+card.id)) await refresh();
    }));
    const top=element('div');
    top.className='top';
    top.append(head,actions);
    const action=element('p',card.solution==='known' ? 'Inform the IM. A known fix is in the knowledge base.' :
        card.solution==='resolved' ? 'Marked as resolved on '+time(card.resolved?.at)+'. It returns to review when it happens again.' :
        card.resolved?.returned ? 'It came back on '+card.resolved.returned.environment+', '+time(card.resolved.returned.at)+': '+card.resolved.returned.why+'. It was marked as resolved on '+time(card.resolved.at)+'. Check whether that solution was right.' : card.action);
    action.className='action';
    const next=nextStep(card),todo=element('p');
    if(next) { todo.className='next'; todo.append(element('strong','Next step'),' '+next); }
    box.append(top,...(same ? [same] : []),action,...(next ? [todo] : []),...(card.canResolve && forms.has(resolving) ? [forms.get(resolving)] : []),details(card,cards,data));
    return box;
}
function details(card,cards,data) {
    const detail=element('details');
    detail.open=open.has(card.slot);
    detail.addEventListener('toggle',()=>detail.open ? open.add(card.slot) : open.delete(card.slot));
    detail.append(element('summary',card.analysis?.text || card.known || card.fix || card.draft ? 'Proposal, evidence and procedure' : 'Evidence and procedure'));
    detail.append(element('small','Found by: '+(card.origin ?? (card.source==='Incident Board' ? 'Jira Incident Board' : card.source))),
        element('small','Analyze reads: '+(card.count!==undefined || card.scope ? 'up to 40 matching log lines from VictoriaLogs and one example per logger' :
            card.source==='Incident Board' ? 'the ticket and its last six comments in Jira'+(card.snyk?.report ? ', and the Snyk result' : '') : 'only the alert text below. Open the alert for the graph')));
    if(card.release) {
        const {running,build}=card.release;
        const versions=new Map();
        for(const one of running) {
            const text=one.version+(one.ref ? ' ('+one.kind+(one.kind==='branch' ? ' '+one.ref : '')+')' : ' (source unknown)');
            versions.set(text,[...(versions.get(text) ?? []),one.environment]);
        }
        if(running.length) detail.append(element('small','Deployed: '+[...versions].map(([text,where])=>where.join(', ')+' '+text).join(' · ')));
        if(build) {
            const line=element('small','Jenkins: last '+build.branch+' build '+build.version+' '+build.result+', '+time(build.at)+' ');
            line.append(link(build.url,'Open build'));
            detail.append(line);
        }
    }
    const events=element('ul');
    events.className='events';
    const lines=card.source==='Grafana' ? card.evidence : cards.slice(0,20).map(one=>[one.source,one.problem,...one.evidence].join(' · '));
    for(const line of lines) events.append(element('li',line));
    if(cards.length>20) events.append(element('li','… more: '+(cards.length-20)));
    if(card.errors?.length) events.append(element('li',card.errors.join(', ')));
    if(events.children.length) detail.append(events);
    for(const entry of card.similar ?? []) {
        const more=element('details');
        more.append(element('summary','Similar problem ('+entry.status+'): '+entry.title),element('pre',entry.text));
        detail.append(more);
    }
    if(card.runbook) detail.append(link(card.runbook,'Runbook from the alert'),element('br'));
    if(card.playbook) detail.append(element('small','Playbook: '+card.playbook));
    if(card.link) detail.append(link(card.link,card.source==='Grafana' ? 'Open in Grafana' : 'Open ticket'));
    const kb=card.knowledge;
    if(kb) {
        const runbook=element('p');
        runbook.append(link(kb.url,kb.title || 'Runbook'),
            document.createTextNode(kb.version ? ' · '+kb.version : ''));
        detail.append(runbook);
    }
    let editor=editors.get(card.id);
    if(card.draft && !editor) {
        detail.append(fold(card.slot+' notes','Notes','notes',true,element('pre',card.draft)));
    }
    detail.append(button(card.draft ? 'Edit notes' : 'Write notes',()=>{
        if(editors.has(card.id)) return;
        const template='Summary\n\n'+card.problem+'\n\nImpact\n\nUnknown\n\nEvidence and issue links\n\n'+
            (card.link||'')+'\n\nOwner or contact\n\n\nMitigation and expected result\n\n\nVerification\n';
        editor=element('textarea');
        editor.setAttribute('aria-label','English runbook draft');
        editor.value=card.draft ?? template;
        editors.set(card.id,editor);
        showDraft(detail,editor,card.id);
        editor.focus();
    }));
    if(kb?.check) detail.append(element('p',kb.check));
    if(card.fix) detail.append(fixBlock(card,card.fix));
    for(const fix of card.earlierFixes ?? []) {
        const more=element('details');
        more.append(element('summary','Earlier fix, tests pass: '+fix.change),fixBlock(card,fix));
        detail.append(more);
    }
    if(card.resolved?.returned) detail.append(fold(card.slot+' earlier','Earlier solution, marked as resolved '+time(card.resolved.at),'risk',true,element('pre',card.known.text)));
    if(card.snyk) detail.append(snykBlock(card));
    if(card.tracking) detail.append(workBlock(card));
    detail.append(analysisBlock(card,data));
    if(editor) showDraft(detail,editor,card.id);
    return detail;
}
// One tile per section. A click shows only that section and a second click shows all again.
function tiles(shown) {
    const chosen=localStorage.getItem('im.solution') ?? '';
    $('tiles').replaceChildren(...sections.map(section=>{
        const cards=shown.filter(card=>card.solution===section.id);
        const problems=new Set(cards.map(card=>card.key)).size;
        const urgent=new Set(cards.filter(card=>card.urgent && card.place.rank===0).map(card=>card.key)).size;
        const node=button('',()=>{
            localStorage.setItem('im.solution',chosen===section.id ? '' : section.id);
            rows(latest);
        });
        node.className='tile '+section.id;
        const count=element('strong',problems);
        const label=element('span',section.title);
        node.append(count,label,element('small',urgent ? urgent+' urgent on '+latest.environments[0]?.name : ' '));
        node.title=section.note+' Click to show only these.';
        node.setAttribute('aria-pressed',String(chosen===section.id));
        return node;
    }));
    return chosen;
}
function rows(data) {
    const sorted=[...data.cards].sort((a,b)=>a.place.rank-b.place.rank || b.urgent-a.urgent);
    const environment=chips(sorted,data.environments);
    options($('component'),sorted.map(componentLabel).sort(),'all');
    const words=$('find').value.toLowerCase();
    const matching=sorted.filter(card=>inPlace(card,environment) &&
        (!$('component').value || componentLabel(card)===$('component').value) &&
        (!$('unread').checked || !card.readAt) &&
        [card.problem,componentLabel(card),...(card.errors ?? []),...card.reasons].join(' ').toLowerCase().includes(words));
    // A joined problem is one card with all its environments, in the group of its most important one.
    const lead=new Map(),mode=$('group').value;
    for(const card of matching) if((mode==='none' || merged.has(card.key)) && !lead.has(card.key)) lead.set(card.key,card);
    const shown=sorted.filter(card=>matching.includes(card) || (merged.has(card.key) && lead.has(card.key)));
    const only=tiles(shown);
    const labels=mode==='none' ? [] : mode==='component' ? [componentLabel] : mode==='both' ?
        [environmentLabel,componentLabel] : [environmentLabel];
    const body=$('cards');
    body.replaceChildren();
    const collect=(cards,label)=>{
        const groups=new Map();
        for(const card of cards) {
            const name=label(lead.get(card.key) ?? card);
            if(!groups.has(name)) groups.set(name,[]);
            groups.get(name).push(card);
        }
        return groups;
    };
    const append=(parent,cards,level,path,lane)=>{
        if(level===labels.length) {
            for(const same of collect(cards,card=>card.key).values()) parent.append(item(same,data,path));
            return;
        }
        for(const [name,members] of collect(cards,labels[level])) {
            // The lane already says it when it has one place only.
            if(name!==lane) parent.append(heading(name,members,level));
            append(parent,members,level+1,path+'/'+name,lane);
        }
    };
    // Production and everything about it comes before the first item of another environment.
    for(const [lane,inside] of collect(shown,card=>card.place.group)) {
        if(only && !inside.some(card=>card.solution===only)) continue;
        const area=toned(element('section'),worst(inside));
        area.className='lane';
        const top=element('div');
        top.className='lane-head';
        top.append(element('h2',lane),badge(new Set(inside.map(card=>card.key)).size));
        const pressing=new Set(inside.filter(card=>card.urgent).map(card=>card.key)).size;
        if(pressing) top.append(badge(pressing+' URGENT','urgent'));
        area.append(top);
        body.append(area);
        for(const section of sections) {
            const cards=inside.filter(card=>card.solution===section.id);
            if(!cards.length || (only && only!==section.id)) continue;
            // Known fixes stay folded until asked for.
            const folded=['known','resolved'].includes(section.id) && !only,memory='im.'+section.id+'Open.'+lane;
            const box=element(folded ? 'details' : 'section');
            box.className='section '+section.id;
            if(folded) {
                box.open=localStorage.getItem(memory)==='1';
                box.addEventListener('toggle',()=>localStorage.setItem(memory,box.open ? '1' : ''));
            }
            const head=element(folded ? 'summary' : 'div');
            head.className='section-head';
            head.append(element('h3',section.title+' · '+new Set(cards.map(card=>card.key)).size),element('small',section.note));
            const unread=cards.filter(card=>!card.readAt);
            if(unread.length) head.append(button('Mark all read ('+unread.length+')',()=>markRead(unread)));
            box.append(head);
            append(box,cards,0,'/'+lane,lane);
            area.append(box);
        }
    }
    if(!body.children.length){
        const empty=element('p',data.cards.length ? 'Nothing matches the filter.' : 'Nothing needs you right now.');
        empty.className='empty';
        body.append(empty);
    }
    paint();
}
// Seen means opened, clicked, or the pointer rested on it. It stops the pulse. The card stays unread.
function seen(ids) {
    const now=latest.cards.filter(card=>ids.includes(card.id) && isFresh(card)).map(card=>card.id);
    if(!now.length) return;
    for(const id of now) seenHere.add(id);
    paint();
    // Without the server the next answer starts the pulse again.
    void fetch('/api/seen',{method:'POST',body:JSON.stringify({ids:now})}).then(response=>{ if(!response.ok) throw Error(); })
        .catch(()=>{ for(const id of now) seenHere.delete(id); });
}
let focused;
// Opens one problem in the list. Filters that hide it are cleared.
function jump(ids) {
    const find=()=>ids.map(id=>document.querySelector('#cards article[data-ids~="'+CSS.escape(id)+'"]')).find(Boolean);
    focused=ids.find(id=>latest.cards.some(card=>card.id===id));
    if(!focused) return notice('This problem is no longer in the list.');
    if(!find()) {
        for(const name of ['environment','solution','component']) localStorage.setItem('im.'+name,'');
        $('component').dataset.chosen='';
        $('find').value='';
        $('unread').checked=false;
        rows(latest);
    }
    const box=find();
    if(!box) return;
    for(const one of document.querySelectorAll('#cards article.focused')) one.classList.remove('focused');
    box.classList.add('focused');
    for(let parent=box.parentElement.closest('details');parent;parent=parent.parentElement.closest('details')) parent.open=true;
    box.querySelector(':scope>details').open=true;
    box.focus({preventScroll:true});
    box.scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
    seen(box.dataset.ids.split(' '));
}
// One entry per problem and environment, production first.
function news(cards) {
    const groups=new Map();
    for(const card of [...cards].sort((a,b)=>a.place.rank-b.place.rank || b.urgent-a.urgent || when(b)-when(a))) {
        const id=card.key+'\n'+environmentLabel(card);
        if(!groups.has(id)) groups.set(id,[]);
        groups.get(id).push(card);
    }
    return [...groups.values()];
}
function newsEntry(cards,name,...more) {
    const [card]=cards,box=toned(element(name),worst(cards)),text=element('div'),flags=element('div');
    box.dataset.ids=cards.map(one=>one.id).join(' ');
    flags.className='flags';
    flags.append(badge(environmentLabel(card),'new'),...(card.urgent ? [badge('URGENT','urgent')] : []));
    const title=element('div',card.problem);
    title.className='title';
    const about=element('div',[card.reasons[0],time(when(card))].filter(Boolean).join(' · '));
    about.className='meta';
    text.append(flags,title,about);
    const show=button('Show',()=>jump(cards.map(one=>one.id)));
    show.title='Opens this problem in the list.';
    box.append(text,show,...more);
    return box;
}
const desktopOn=()=>'Notification' in window && Notification.permission==='granted' && localStorage.getItem('im.desktop')==='1';
let newsShown;
function newsPanel() {
    const unread=latest.cards.filter(card=>!card.readAt),entries=news(unread),fresh=unread.filter(isFresh);
    const count=$('bell').querySelector('.badge');
    count.textContent=entries.length;
    count.className='badge '+(entries.length ? 'new' : '');
    toned(count,worst(unread));
    pulse($('bell'),fresh);
    // Rebuilt only when it changed, so a button does not disappear under the pointer.
    const current=JSON.stringify([unread.map(card=>[card.id,card.tone,card.reasons]),desktopOn()]);
    if(newsShown!==current) {
        newsShown=current;
        const head=element('div'),list=element('ul');
        head.className='news-head';
        head.append(element('h2',entries.length ? 'Unread' : 'Nothing unread'));
        if(unread.length) head.append(button('Mark all read ('+unread.length+')',()=>markRead(unread)));
        if('Notification' in window) head.append(button('Desktop notifications: '+(desktopOn() ? 'on' : 'off'),async()=>{
            if(desktopOn()) localStorage.setItem('im.desktop','');
            else if(await Notification.requestPermission()==='granted') localStorage.setItem('im.desktop','1');
            else notice('The browser blocks notifications for this page. Allow them in the site settings.',null,true);
            newsPanel();
        }));
        list.append(...entries.map(cards=>newsEntry(cards,'li')));
        $('news').replaceChildren(head,list);
    }
    for(const row of $('news').querySelectorAll('li')) pulse(row,fresh.filter(card=>row.dataset.ids.split(' ').includes(card.id)));
}
// Shows what is still unseen on the cards, the bell and the messages. It changes no card, so nothing typed is lost.
function paint() {
    const fresh=new Map(latest.cards.filter(isFresh).map(card=>[card.id,card]));
    const of=box=>box.dataset.ids.split(' ').map(id=>fresh.get(id)).filter(Boolean);
    for(const box of document.querySelectorAll('#cards article')) pulse(box,of(box));
    for(const box of document.querySelectorAll('#toasts [data-ids]')) if(!of(box).length) box.remove();
    if(!$('toasts').querySelector('[data-ids]')) $('toasts').replaceChildren();
    newsPanel();
}
// What was unseen at the last answer. The first answer is not an arrival, the bell already shows it.
let waiting;
function arrivals() {
    const fresh=latest.cards.filter(isFresh),fromBefore=waiting;
    waiting=new Set(fresh.map(card=>card.id));
    if(!fromBefore) return;
    const entries=news(fresh.filter(card=>!fromBefore.has(card.id)));
    for(const cards of entries.slice(0,3)) {
        const close=button('Close',()=>box.remove()),box=newsEntry(cards,'div',close);
        close.title='Closes this message. The problem keeps pulsing in the list.';
        pulse(box,cards);
        $('toasts').append(box);
        // Production stays until somebody reacts.
        if(!box.dataset.tone.startsWith('prod')) setTimeout(()=>box.remove(),20000);
        if(desktopOn() && !document.hasFocus()) {
            const [card]=cards,message=new Notification((card.urgent ? 'URGENT · ' : '')+environmentLabel(card),
                {body:card.problem+'\n'+card.reasons[0],tag:card.id,requireInteraction:card.tone==='prod-high'});
            message.addEventListener('click',()=>{ window.focus(); message.close(); jump(cards.map(one=>one.id)); });
        }
    }
    if(entries.length>3) {
        $('toasts').querySelector('.more')?.remove();
        const more=button((entries.length-3)+' more new · open Notifications',()=>{ more.remove(); showNews(true); });
        more.className='more';
        $('toasts').append(more);
    }
}
function showNews(shown) {
    $('news').hidden=!shown;
    $('bell').setAttribute('aria-expanded',String(shown));
    if(shown) $('news').scrollIntoView({block:'nearest'});
}
function showDraft(parent,editor,id) {
    parent.append(element('p','Local draft. Add impact, owner and the recovery check.'),editor,
        button('Save notes on this computer',async()=>{
            if(await post('/api/draft?id='+id,JSON.stringify({text:editor.value}))) {
                editors.delete(id);
                await refresh();
                notice('✓ Notes saved on this computer. They are not in Confluence.');
            }
        }));
}
const tone={checked:'ok',partial:'partial',unavailable:'down'};
function source([name,value]) {
    const node=element('li',name+' · '+value.status+(value.reason?' ('+value.reason+')':''));
    node.className=tone[value.status] ?? '';
    if(value.at) node.title=time(value.at);
    const lines=[];
    const byGroup=new Map();
    for(const [env,state] of Object.entries(value.environments ?? {})){
        const group=groupOf(env);
        if(!byGroup.has(group)) byGroup.set(group,[]);
        byGroup.get(group).push((env.slice(group.length+1)||env)+' '+state.status+
            (state.reason?' ('+state.reason+')':''));
    }
    for(const [group,items] of byGroup) lines.push(element('small',group.toUpperCase()+' · '+items.join(' · ')));
    for(const gap of value.gaps ?? []) lines.push(element('small',gap.text));
    for(const page of value.links ?? []){
        const ref=element('small');
        ref.append(link(page.url,page.title));
        lines.push(ref);
    }
    if(lines.length){
        const more=element('details');
        more.append(element('summary',' details'),...lines);
        node.append(more);
    }
    return node;
}
// Open eye: something unread. Red: urgent and new. Purple: new on production. Grey: a source could not be read. Closed: nothing.
const eyes={open:['/icon.svg','Something new'],urgent:['/icon-urgent.svg','Urgent and new'],
    prod:['/icon-prod.svg','New on production'],unknown:['/icon-unknown.svg','Not all sources could be read'],closed:['/icon-closed.svg','Nothing new']};
function openEye(state) {
    const [src,label]=eyes[state] ?? eyes.unknown;
    if($('eye').getAttribute('src')===src) return;
    $('eye').src=src;
    $('eye').alt=label;
    $('eye').title=label;
    $('favicon').href=src;
}
async function refresh(){
    try{
        const r=await fetch('/api/state');
        if(!r.ok)throw Error();
        const data=await r.json();
        if($('connection').textContent==='The IM server is not reachable.') $('connection').textContent='';
        $('now').disabled=data.busy;
        const unread=data.cards.filter(card=>!card.readAt).length;
        $('run').textContent=(data.demo?'Demo · ':'')+(data.busy?'Checking…':data.last?
            'Last check '+time(data.last.at)+' · '+(unread ? unread+' unread' : 'nothing new') :
            'Waiting for the first check');
        document.title=(unread ? '('+unread+') ' : '')+'ViperOnCall';
        openEye(data.eye);
        working(data.working);
        snoozed(data.snooze);
        const coverage=JSON.stringify(data.coverage);
        const states=Object.values(data.coverage).map(value=>value.status).filter(status=>!['paused','on demand','not configured'].includes(status));
        const down=states.filter(status=>status==='unavailable' || status==='partial').length;
        $('sources').textContent=down ? down+' source'+(down===1 ? '' : 's')+' with gaps' :
            'Sources '+states.filter(status=>status==='checked').length+'/'+states.length;
        $('sources').className=down ? 'warn' : '';
        if(coverageShown!==coverage){
            coverageShown=coverage;
            $('coverage').replaceChildren(...Object.entries(data.coverage).map(source));
        }
        $('usage').replaceChildren(...data.runs.map(r=>element('li',time(r.at)+' · '+r.scope+' · '+r.durationMs+
            ' ms · '+r.sourceReads+' sources · '+r.modelCalls+' AI calls · '+(r.inputTokens+r.outputTokens)+' tokens · '+(r.costUsd===null ? 'cost unknown' : '$'+r.costUsd))));
        latest=data;
        for(const card of data.cards) if(card.seenAt || card.readAt) seenHere.delete(card.id);
        const current=JSON.stringify([data.cards.map(({seenAt,...card})=>card),data.canAnalyze,data.environments,data.hidden]);
        // A status list that is being used is not rebuilt under the pointer.
        if(previous!==current && !document.activeElement?.classList.contains('handling')){
            rows(data);
            hiddenList(data.hidden);
            previous=current;
        }
        paint();
        arrivals();
    }catch{
        $('connection').textContent='The IM server is not reachable.';
        openEye('unknown');
    }
}
// Who is making changes now, so two people do not create the same tickets.
let workingShown;
function working(now) {
    const text=JSON.stringify(now);
    if(text===workingShown) return;
    workingShown=text;
    const box=$('working');
    box.hidden=!now;
    if(!now) return;
    const until=new Date(now.until).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
    box.className=now.mine ? '' : 'other';
    box.replaceChildren(element('span',now.mine ? 'You are making changes until '+until+'. Others are asked to check with you.' :
        'Check with '+now.name+' before you change anything. They are making changes until '+until+' ('+now.what+').'));
    if(now.url) box.append(link(now.url,'Who is working'));
    if(now.mine) box.append(button('I am done',async()=>{ if(await post('/api/release')) await refresh(); }));
}
// What is ignored stays named, with one click back.
let snoozedShown;
async function snooze(span) {
    previous=null;
    if(await post('/api/snooze',JSON.stringify({span}))) await refresh();
}
function snoozed(now) {
    const text=JSON.stringify(now);
    if(text===snoozedShown) return;
    snoozedShown=text;
    const box=$('snoozed');
    box.hidden=!now;
    $('snooze').value='';
    $('snooze').options[0].textContent=now ? 'until '+new Date(now.until).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'}) : 'off';
    if(!now) return;
    box.replaceChildren(element('span','Non-prod incidents are ignored until '+time(now.until)+'. '+(now.count ? now.count+' hidden'+(now.unread ? ', '+now.unread+' unread' : '') : 'None right now')+'.'),button('Show them again',()=>snooze('')));
}
$('snooze').addEventListener('change',()=>{ if($('snooze').value) void snooze($('snooze').value); });
// Tickets hidden by the IM stay one click away.
function hiddenList(tickets) {
    $('hidden').hidden=!tickets.length;
    $('hidden').querySelector('summary').textContent='Hidden by you ('+tickets.length+')';
    $('hidden').querySelector('ul').replaceChildren(...tickets.map(({key,problem})=>{
        const row=element('li',problem+' ');
        row.append(button('Show again',async()=>{
            if(await post('/api/restore?key='+encodeURIComponent(key))) await refresh();
        }));
        return row;
    }));
}
function table(head,lines) {
    const node=element('table'),top=element('tr');
    top.append(...head.map(text=>element('th',text)));
    node.append(top,...lines.map(cells=>{
        const row=element('tr');
        row.append(...cells.map(text=>element('td',text)));
        return row;
    }));
    return node;
}
function guide() {
    const steps=element('ol');
    steps.append(...['Look at the eye. Red means new and urgent on production, purple new on production, orange new elsewhere, closed nothing new, grey a source could not be read.',
        'A new problem pulses until you open it, click it or rest the pointer on it. Red is urgent and purple is other production news. Light orange is urgent and yellow is other news on the other environments. Notifications leads to each of them.',
        'Urgent means a critical ticket, a firing alert, stopped clients, a shutdown in the log, or at least 50 errors in 24 hours and twice the usual day.',
        'Start with PROD under Needs a solution. Set the status to I am on it.',
        'Open Evidence and procedure, then Open in Grafana or Open ticket, and check the impact.',
        'A Kafka listener shutdown is listed only when it has not recovered or the client states are not known. If clients are NOT RUNNING, inform the IM and restart the service in Argo. Recovered ones are under Hidden by you.',
        'Click Analyze if the cause is not clear. Compare the proposal with the evidence.',
        'Click Propose fix if the cause is in our code. Review the change and the tests before you commit it yourself.',
        'Click Create tickets and branches, then Change on local branch. Review the files in your editor.',
        'Write the commit message and click Create MR. After a successful build click Publish on test env, or Merge into develop and publish on test env.',
        'Click Test on environment and send the test case. The tool says whether it is fixed.',
        'Inform the owner or escalate, then set the status. While a status is set, the problem stays listed after its signal has gone.',
        'Save draft to Confluence is safe at any time. Click Confirm fix in Confluence only after the released fix works.',
        'Same as means that the same problem is on other environments. Click it to join them into one card. Tickets, fix and status are shared anyway.'].map(text=>element('li',text)));
    $('guide').append(element('h2','How to work through the list'),steps,
        element('h2','Sections'),table(['Section','What it means'],sections.map(one=>[one.title,one.note])),
        element('h2','Actions'),table(['Action','What it does','Tool','What it changes'],
            Object.entries(actions).map(([name,cells])=>[name,...cells])),
        element('h2','Sources'),table(['Source','Used for'],[
            ['Grafana','Firing alerts, alerts that cannot work, and error counts from the dashboard panels.'],
            ['Jira Incident Board','Open incident tickets without an owner, without progress, or changed overnight.'],
            ['VictoriaLogs','Counts for the dashboard panels. Log lines are read only when you click Analyze.'],
            ['Deployments','Version files in GitLab. They show what runs in each environment.'],
            ['Jenkins','Which branch and commit a deployed version was built from, and the last master build.'],
            ['Snyk','Read only when you click. The state of a check on a merge request comes from GitLab.'],
            ['Confluence','Known problems and playbooks.']]));
}
$('help').addEventListener('click',()=>{
    $('guide').hidden=!$('guide').hidden;
    $('help').setAttribute('aria-expanded',String(!$('guide').hidden));
});
$('bell').title=hint('Notifications');
$('bell').addEventListener('click',()=>showNews($('news').hidden));
// Opened, clicked, reached by keyboard, or the pointer rested on it for a second.
let resting,restingOn;
const cardAt=event=>event.target.closest?.('#cards article')?.dataset.ids;
$('cards').addEventListener('pointerover',event=>{
    const ids=cardAt(event);
    if(ids===restingOn) return;
    clearTimeout(resting);
    restingOn=ids;
    if(ids) resting=setTimeout(()=>seen(ids.split(' ')),1000);
});
$('cards').addEventListener('pointerleave',()=>{ clearTimeout(resting); restingOn=undefined; });
for(const kind of ['click','focusin']) $('cards').addEventListener(kind,event=>{ const ids=cardAt(event); if(ids) seen(ids.split(' ')); });
document.addEventListener('pointerdown',event=>{
    const box=document.querySelector('#cards article.focused');
    if(!box || box.contains(event.target)) return;
    box.classList.remove('focused');
    focused=undefined;
});
$('now').title=hint('Check now');
$('snooze').title=hint('Ignore non-prod incidents');
$('help').title='Explains every section, action and source';
$('sources').title='Shows which sources were read and what is missing';
guide();
$('sources').addEventListener('click',()=>{
    $('coverage').hidden=!$('coverage').hidden;
    $('sources').setAttribute('aria-expanded',String(!$('coverage').hidden));
});
$('find').addEventListener('input',()=>{ if(latest) rows(latest); });
$('group').value=localStorage.getItem('im.group') || 'environment';
for(const id of ['group','component','unread']) $(id).addEventListener('change',()=>{
    if(id!=='unread') {
        $(id).dataset.chosen=$(id).value;
        localStorage.setItem('im.'+id,$(id).value);
    }
    if(latest) rows(latest);
});
$('now').addEventListener('click',async()=>{if(await post('/api/run'))await refresh();});
void refresh();
setInterval(refresh,2000);
