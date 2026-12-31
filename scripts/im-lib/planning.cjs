'use strict';

// Sprint planning: what is left from the previous sprint, how much the team can take, and which tickets are ready.
// Rules only. The tool proposes and counts; people choose the tickets and move them in Jira.
const {readFileSync, renameSync, writeFileSync} = require('node:fs');
const {dateOf,weekend,shift} = require('./daily.cjs');
const {boardClient,validate:validateBoard} = require('./daily-source.cjs');

const stop = reason => Object.assign(Error(reason),{reason});
const total = list => Math.round(list.reduce((sum,one) => sum+one,0)*10)/10;
const sprintLabel = name => /Sprint \d+/i.exec(name)?.[0].toLowerCase();

// Working days of a sprint. The end date is the day of the next planning.
function sprintDates(from, to, timeZone) {
    const dates = [];
    for (let date = dateOf(from,timeZone); date < dateOf(to,timeZone); date = shift(date,1)) if (!weekend(date)) dates.push(date);
    return dates;
}

// The planning page of the team: leave, members and the capacity that was written by hand.
function parsePage(html) {
    const text = value => value.replace(/<time[^>]*datetime="([^"]+)"[^>]*>/g,' $1 ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
    const tables = [...html.matchAll(/<table[\s\S]*?<\/table>/g)].map(([table]) => [...table.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(([row]) => [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map(cell => text(cell[1]))));
    const find = (...heads) => (tables.find(([head]) => head && heads.every((name,index) => !name || head[index]?.toLowerCase().startsWith(name))) ?? []).slice(1);
    const leave = find('name','start').filter(([name,start]) => name && /^\d{4}-\d\d-\d\d$/.test(start)).map(([name,start,end]) =>
        ({name,start,end:/^\d{4}-\d\d-\d\d$/.test(end) ? end : start,all:/whole team|holiday/i.test(name)}));
    const team = find('name','role').filter(([name]) => name).map(([name,role]) => ({name,developer:/developer/i.test(role)}));
    const projected = tables.flat().find(([name]) => /^projected capacity/i.test(name ?? ''))?.[2];
    return {leave,team,projected:/^\d+(\.\d+)?$/.test(projected ?? '') ? Number(projected) : null};
}

function capacityOf({target,page,focusFactor,timeZone}, own = {}) {
    const dates = sprintDates(target.start,target.end,timeZone), inside = one => dates.filter(date => date >= one.start && date <= one.end);
    const holidays = new Set((page?.leave ?? []).filter(one => one.all).flatMap(inside));
    const developers = (page?.team ?? []).filter(one => one.developer);
    const away = (page?.leave ?? []).filter(one => !one.all && developers.some(person => person.name === one.name))
        .map(one => ({name:one.name,days:inside(one).filter(date => !holidays.has(date)).length})).filter(one => one.days);
    const found = {days:dates.length,holidays:holidays.size,developers:developers.length,leave:total(away.map(one => one.days)),focus:focusFactor};
    const used = {...found,...own};
    return {...used,found,away,points:Math.max(0,Math.round(((used.days-used.holidays)*used.developers-used.leave)*used.focus))};
}

// "Carry over → 1" is how the team notes the remaining work. Only a comment from this planning counts.
function noted(ticket, target) {
    const said = ticket.comments.filter(one => /carry[- ]?over/i.test(one.text) && Math.abs(one.at-target.start) < 5*86400000).at(-1);
    const number = said && /carry[- ]?over\D*?(\d+(?:[.,]\d+)?)/i.exec(said.text)?.[1];
    return number === undefined ? undefined : Number(number.replace(',','.'));
}

function build(raw, record, {timeZone,focusFactor,scale,blockedStatuses}) {
    const {target,previous} = raw, picked = new Set(record.picks), biggest = Math.max(...scale);
    const view = ticket => {
        const waits = ticket.links.filter(link => !link.done && /blocked by|depends on/i.test(link.phrase));
        const missing = [...(ticket.points === null ? ['no story points'] : ticket.points > biggest ? [ticket.points+' SP is over '+biggest+', split it'] : []),
            ...(ticket.criteria === false ? ['no acceptance criteria'] : []),...(blockedStatuses.includes(ticket.status.toLowerCase()) ? ['status '+ticket.status] : []),
            ...waits.map(link => 'waits for '+link.key+' ('+link.status+')')];
        return {key:ticket.key,url:ticket.url,title:ticket.title,status:ticket.status,phase:ticket.phase,person:ticket.owner,points:ticket.points,epic:ticket.parent?.title,missing};
    };
    const before = ticket => previous && ticket.sprintIds.includes(previous.id);
    const rest = ticket => { const own = record.remaining[ticket.key], said = noted(ticket,target); return {...view(ticket),remaining:own ?? said ?? ticket.points ?? 0,source:own !== undefined ? 'entered' : said !== undefined ? 'comment' : 'not re-estimated'}; };
    // Before the sprint starts, everything unfinished in the running sprint is expected to come along.
    const carried = [...raw.inSprint.filter(before),...(target.state === 'future' ? raw.left : [])].map(rest);
    const left = target.state === 'future' ? [] : raw.left.map(view);
    const fresh = raw.inSprint.filter(ticket => !before(ticket)).map(view), ready = raw.ready.map(view).map(one => ({...one,picked:picked.has(one.key)}));
    const chosen = [...fresh,...ready.filter(one => one.picked)], capacity = capacityOf({target,page:raw.page,focusFactor,timeZone},record.capacity);
    const unfinished = total(carried.map(one => one.points ?? 0)), remaining = total(carried.map(one => one.remaining)), added = total(chosen.map(one => one.points ?? 0));
    const guessed = carried.filter(one => one.source === 'not re-estimated');
    const room = total([capacity.points,-remaining]), goal = record.goal ?? target.goal ?? '';
    const checks = [
        ...(capacity.developers ? [] : ['The number of developers is not known. Enter it under Capacity.']),
        ...(capacity.developers && added > room ? ['New work is '+added+' SP, but there is '+(room > 0 ? 'room for '+room+' SP' : 'no room')+'. That is '+total([added,-room])+' SP too much.'] : []),
        ...(raw.page?.projected != null && raw.page.projected !== capacity.points ? ['The planning page says '+raw.page.projected+' SP capacity, this calculation gives '+capacity.points+' SP. Check developers and leave.'] : []),
        ...chosen.filter(one => one.missing.length).map(one => one.key+' '+one.title+': '+one.missing.join(', ')+'.'),
        // While the previous sprint runs, one line is enough. At the planning each ticket needs an answer.
        ...(target.state === 'future' ? (guessed.length ? [guessed.length+' unfinished tickets count with all their points until someone enters what is left.'] : []) : guessed.map(one => one.key+' '+one.title+': how many points are left?')),
        ...left.filter(one => one.phase === 'work').map(one => one.key+' '+one.title+' was not finished and is not in this sprint ('+one.status+'). Is that intended?'),
        ...(goal.trim() ? [] : ['The sprint has no goal.'])];
    return {target,previous,sprints:raw.sprints,page:raw.page && {url:raw.page.url,title:raw.page.title},capacity,goal,carried,left,fresh,ready,results:raw.results,gaps:raw.gaps,checks,
        // The formula of the team: capacity - remaining + unfinished.
        sums:{unfinished,remaining,room,added,committed:total([unfinished,added]),formula:total([capacity.points,-remaining,unfinished])}};
}

function notesOf(model, date) {
    const {capacity:c,sums} = model, line = one => one.key+' '+one.title+' – '+(one.points ?? '?')+' SP'+(one.person ? ' · '+one.person : '');
    const sections = [{title:'Goal',list:[model.goal || 'Not set']},
        {title:'Capacity',list:['(('+c.days+' days - '+c.holidays+' holidays) × '+c.developers+' developers - '+c.leave+' leave days) × '+c.focus+' = '+c.points+' SP',
            'Unfinished: '+sums.unfinished+' SP, of which '+sums.remaining+' SP remain','Room for new work: '+sums.room+' SP. Chosen: '+sums.added+' SP','Committed: '+sums.committed+' SP. By the formula: '+sums.formula+' SP']},
        {title:'Carried over',list:model.carried.map(one => line(one)+', '+one.remaining+' SP left')},
        {title:'New in the sprint',list:model.fresh.map(line)},{title:'To add in Jira',list:model.ready.filter(one => one.picked).map(line)},{title:'Open points',list:model.checks}].filter(one => one.list.length);
    return {title:'Planning '+date,sections,text:[model.target.name,...sections.map(one => one.title+'\n'+one.list.map(text => '- '+text).join('\n'))].join('\n\n')};
}

function validate(planning, board) {
    const base = validateBoard(board), scale = planning.scale ?? [1,2,3,5,8,13], focusFactor = planning.focusFactor ?? 0.7;
    if (!Number.isSafeInteger(planning.readySprint) || !/^customfield_\d+$/.test(planning.sprintField) || !(focusFactor > 0 && focusFactor <= 1) || !Array.isArray(scale) || !scale.length || scale.some(one => !(one > 0)) ||
        [planning.pagesParentId,planning.notesParentId].some(one => one !== undefined && !/^\d+$/.test(one))) throw Error('Invalid planning configuration');
    return {scale,focusFactor,blockedStatuses:base.blockedStatuses};
}

function planningSource({planning,board,jira}, env, get = fetch) {
    const {call,search,ticket,columnsOf,saveNotes} = boardClient({board:{...board,sprintField:planning.sprintField},jira,extra:[planning.sprintField,'description']},env,get);
    async function sprintsOf() {
        const found = [], path = '/rest/agile/1.0/board/'+board.boardId+'/sprint?state=active,future,closed&maxResults=50&startAt=';
        for (let at = 0, page = 0; page < 20; page++) {
            const data = await call(path+at);
            found.push(...data.values);
            if (data.isLast || !data.values.length) break;
            at += data.values.length;
        }
        // Sections such as "Ready for Work" are also sprints in Jira, but they have no number.
        return found.filter(one => String(one.originBoardId) === board.boardId && one.startDate && one.endDate && sprintLabel(one.name))
            .map(one => ({id:one.id,name:one.name,state:one.state,goal:one.goal ?? '',start:Date.parse(one.startDate),end:Date.parse(one.endDate)})).sort((a,b) => a.start-b.start);
    }
    async function pageOf(sprint) {
        const found = (await call('/wiki/api/v2/pages/'+planning.pagesParentId+'/children?limit=250')).results.find(one => one.title.toLowerCase().endsWith(sprintLabel(sprint.name)));
        if (!found) return null;
        const page = await call('/wiki/api/v2/pages/'+found.id+'?body-format=storage');
        return {...parsePage(page.body.storage.value),title:found.title,url:jira.origin+'/wiki/pages/viewpage.action?pageId='+found.id};
    }
    async function read({now,wanted}) {
        const [columns,all] = await Promise.all([columnsOf(),sprintsOf()]), gaps = [];
        const part = async (name, job, otherwise) => { try { return await job(); } catch (error) { gaps.push(name+' could not be read: '+(error.reason ?? error.message)+'.'); return otherwise; } };
        const active = all.find(one => one.state === 'active'), future = all.filter(one => one.state === 'future');
        // In its first two days the running sprint is still being planned.
        const target = all.find(one => one.id === wanted && one.state !== 'closed') ?? (active && now-active.start < 2*86400000 ? active : future[0] ?? active);
        if (!target) throw stop('there is no active or future sprint on the board');
        const earlier = all.filter(one => one.start < target.start), previous = earlier.at(-1) ?? null, closed = earlier.filter(one => one.state === 'closed').slice(-5);
        const list = async jql => Promise.all((await search(jql+' AND issuetype not in subTaskIssueTypes() AND issuetype != Epic ORDER BY rank')).map(one => ticket(one,columns)));
        const [inSprint,left,ready,own,results] = await Promise.all([list('sprint = '+target.id),
            previous ? list('sprint = '+previous.id+' AND statusCategory != Done AND (sprint is EMPTY OR sprint != '+target.id+')') : [],
            part('Ready tickets',() => list('sprint = '+planning.readySprint+' AND statusCategory != Done'),[]),
            planning.pagesParentId ? part('The planning page',() => pageOf(target),null) : null,
            part('Results of earlier sprints',() => Promise.all(closed.map(async one => {
                const {contents} = await call('/rest/greenhopper/1.0/rapid/charts/sprintreport?rapidViewId='+board.boardId+'&sprintId='+one.id);
                return {name:one.name,done:contents.completedIssuesEstimateSum?.value ?? 0,open:contents.issuesNotCompletedEstimateSum?.value ?? 0};
            })),[])]);
        // Without its own page yet, the members come from the previous one.
        const page = own ?? (planning.pagesParentId && previous ? await part('The previous planning page',async () => { const last = await pageOf(previous); return last && {team:last.team,leave:[],projected:null}; },null) : null);
        const known = new Set([...inSprint,...left].map(one => one.key));
        return {target,previous,sprints:all.filter(one => one.state !== 'closed').slice(0,4).map(({id,name}) => ({id,name})),inSprint,left:left.filter(one => one.phase !== 'done'),ready:ready.filter(one => !known.has(one.key)),page,results,gaps};
    }
    return {read,...(planning.notesParentId && {save:(notes,name) => saveNotes(notes,'Planning notes – '+name,planning.notesParentId,'Written by ViperOnCall. Tickets are moved in Jira by people.')})};
}

function planningDesk({source,file,settings,browse,clock = Date.now}) {
    let plans = {}, raw = null, readAt = null, busy = false, saving = false;
    try { plans = JSON.parse(readFileSync(file,'utf8')).plans; } catch (error) { if (error.code !== 'ENOENT') throw Error('Invalid planning file'); }
    const plan = () => structuredClone(plans[raw.target.id] ?? {capacity:{},remaining:{},picks:[]});
    const save = record => {
        plans = {...plans,[raw.target.id]:record};
        writeFileSync(file+'.tmp',JSON.stringify({version:1,plans})+'\n',{mode:0o600});
        renameSync(file+'.tmp',file);
    };
    const model = () => build(raw,plan(),settings), notes = built => notesOf(built,dateOf(clock(),settings.timeZone));
    async function read({sprint} = {}) {
        if (busy) throw stop('the board is being read');
        busy = true;
        try { const now = clock(); raw = await source.read({now,wanted:sprint ?? raw?.target.id}); readAt = now; } finally { busy = false; }
    }
    function state() {
        if (!raw) return {busy};
        const built = model(), record = plan(), keys = built.ready.filter(one => one.picked).map(one => one.key);
        return {busy,readAt,canSave:Boolean(source.save),model:built,notes:notes(built).text,saved:record.saved,
            ...(keys.length && {pickedUrl:browse+encodeURIComponent('key in ('+keys.join(',')+')')})};
    }
    const limits = {days:30,holidays:30,developers:50,leave:500,focus:1};
    const actions = {
        capacity(record, built, {field,value}) {
            if (!Object.hasOwn(limits,field)) throw stop('unknown value');
            if (value === null) { delete record.capacity[field]; return; }
            if (typeof value !== 'number' || !(value >= 0 && value <= limits[field])) throw stop('enter a number from 0 to '+limits[field]);
            record.capacity[field] = value;
        },
        remaining(record, built, {key,value}) {
            if (!built.carried.some(one => one.key === key)) throw stop('unknown ticket');
            if (value === null) { delete record.remaining[key]; return; }
            if (typeof value !== 'number' || !(value >= 0 && value <= 100)) throw stop('enter a number from 0 to 100');
            record.remaining[key] = value;
        },
        pick(record, built, {key,chosen}) {
            if (!built.ready.some(one => one.key === key)) throw stop('unknown ticket');
            record.picks = [...record.picks.filter(one => one !== key),...(chosen === true ? [key] : [])];
        },
        goal(record, built, {text}) { if (typeof text !== 'string' || text.length > 500) throw stop('the goal is too long'); record.goal = text.trim(); },
        async finish(record, built) {
            if (saving) throw stop('wait for the previous action to finish');
            saving = true;
            const id = raw.target.id;
            try {
                const url = source.save && await source.save(notes(built),built.target.name);
                if (raw.target.id !== id) throw stop('another sprint was opened meanwhile. The notes were saved');
                return {...plan(),saved:{at:clock(),url}};
            } finally { saving = false; }
        }
    };
    async function act(name, input) {
        if (!Object.hasOwn(actions,name)) return false;
        if (!raw) throw stop('read the board first');
        const record = plan();
        save(await actions[name](record,model(),input) ?? record);
        return true;
    }
    return {read,state,act};
}

function demoPlanning(clock = Date.now) {
    const now = clock(), day = 86400000;
    const ticket = (key,title,points,extra = {}) => ({key,title,points,url:'https://jira.example.invalid/browse/'+key,status:'Open',phase:'todo',owner:null,links:[],comments:[],sprintIds:[],criteria:true,...extra});
    return {read:async () => ({target:{id:2,name:'Demo Sprint 2',state:'active',goal:'',start:now,end:now+14*day},previous:{id:1,name:'Demo Sprint 1'},sprints:[{id:2,name:'Demo Sprint 2'}],gaps:[],
        inSprint:[ticket('DEMO-20','Export of monthly reports',8,{status:'In Progress',phase:'work',owner:'Ada',sprintIds:[1,2],comments:[{at:now,text:'Carry over → 2'}]}),ticket('DEMO-40','Rework the import',21,{owner:'Boris',sprintIds:[2]})],
        left:[ticket('DEMO-22','Replace the old client',3,{status:'Blocked',phase:'work',owner:'Boris',sprintIds:[1]})],
        ready:[ticket('DEMO-41','Shorter report titles',2,{parent:{title:'Reports'}}),ticket('DEMO-42','Archive old rows',null,{criteria:false}),ticket('DEMO-43','Second region',5,{links:[{phrase:'depends on',key:'HELP-7',status:'Open',done:false}]})],
        page:{leave:[],team:['Ada','Boris','Mina'].map(name => ({name,developer:true})),projected:18},results:[{name:'Demo Sprint 1',done:17,open:11}]}),save:async () => 'https://wiki.example.invalid/planning'};
}

module.exports = {parsePage,capacityOf,sprintDates,noted,build,notesOf,validate,planningSource,planningDesk,demoPlanning};
