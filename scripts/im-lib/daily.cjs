'use strict';

// The daily: sprint tickets by person, blockers, open questions, incidents and the release plan of the day.
// Everything here is rules over Jira data. No model is called. Decisions of people are kept in a private file.
const {readFileSync, renameSync, writeFileSync} = require('node:fs');
const {randomUUID} = require('node:crypto');
const {redact} = require('./analyze.cjs');

const hour = 3600000, day = 24*hour;
const stop = reason => Object.assign(Error(reason),{reason});

const parts = (at, timeZone) => Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone,year:'numeric',month:'numeric',day:'numeric',
    hour:'numeric',minute:'numeric',hourCycle:'h23'}).formatToParts(at).filter(p => p.type !== 'literal').map(p => [p.type,Number(p.value)]));
const dateOf = (at, timeZone) => { const p = parts(at,timeZone); return new Date(Date.UTC(p.year,p.month-1,p.day)).toISOString().slice(0,10); };
function instant(date, time, timeZone) {
    const target = Date.parse(date+'T'+time+':00Z');
    let at = target;
    for (let i = 0; i < 3; i++) { const p = parts(at,timeZone); at += target-Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute); }
    return at;
}
const weekend = date => [0,6].includes(new Date(date).getUTCDay());
const shift = (date, days) => new Date(Date.parse(date)+days*day).toISOString().slice(0,10);
// The last finished daily counts, so a holiday loses nothing. Without one it is the previous working day.
function lastDaily(now, {timeZone,time}, finished = []) {
    const before = now-4*hour;
    const done = Math.max(0,...finished.filter(at => at <= before && now-at < 7*day));
    if (done) return done;
    let date = dateOf(now,timeZone);
    while (weekend(date) || instant(date,time,timeZone) > before) date = shift(date,-1);
    return instant(date,time,timeZone);
}
function workingDays(from, to, timeZone) {
    let count = 0;
    for (let date = shift(dateOf(from,timeZone),1); date <= dateOf(to,timeZone); date = shift(date,1)) if (!weekend(date)) count++;
    return count;
}

// Words people use in comments when something stops them.
const obstacle = /(?<!\b(?:not|no longer|isn't) )\b(?:blocked|blocker|unable to|cannot be tested|can(?:'|’|no)t (?:test|proceed|continue|deploy)|unavailable|unreachable|not (?:available|working|reachable)|waiting (?:for|on)|on hold)\b|(?<![\wčćžšđ])(?:blokiran\w*|ne radi|čekamo?|ne mogu da)(?![\wčćžšđ])/i;
const short = (value, size = 240) => { const line = String(value).replace(/\s+/g,' ').trim(); return line.length > size ? line.slice(0,size-1)+'…' : line; };

function blockersOf(ticket, {now,blockedStatuses}) {
    if (ticket.phase === 'done') return [];
    const found = [], words = ticket.comments.filter(one => obstacle.test(one.text));
    const quote = one => one && {text:short(one.text),by:one.by,at:one.at};
    const stopped = blockedStatuses.includes(ticket.status.toLowerCase());
    // The reason is often written shortly before the status changes.
    if (stopped) found.push({kind:'status',text:'Status '+ticket.status,since:ticket.statusSince,
        quote:quote(words.filter(one => !ticket.statusSince || one.at >= ticket.statusSince-3*day).at(-1))});
    if (ticket.flagged) found.push({kind:'flag',text:'Flagged in Jira'});
    for (const link of ticket.links) if (!link.done && /blocked by|depends on/i.test(link.phrase))
        found.push({kind:'link',text:link.phrase.replace(/^\d+ /,'')+' '+link.key+' ('+link.status+')',url:link.url});
    // Without the status, a comment counts until the ticket moves again.
    const said = words.at(-1);
    if (!stopped && ticket.phase === 'work' && said && now-said.at < 14*day && !(ticket.statusSince > said.at))
        found.push({kind:'comment',text:'Mentioned in a comment',quote:quote(said)});
    for (const one of ticket.mentioned ?? []) if (!one.done && !ticket.links.some(link => link.key === one.key)) found.push({kind:'mention',text:'Comment refers to '+one.key+' ('+one.status+')',url:one.url});
    return found;
}

// Pairs each story with its sub-tasks. A sub-task whose parent was not read stands on its own.
function familiesOf(tickets) {
    const byKey = new Map(tickets.map(ticket => [ticket.key,ticket]));
    const families = new Map();
    const family = ticket => { if (!families.has(ticket.key)) families.set(ticket.key,{story:ticket,subs:[]}); return families.get(ticket.key); };
    for (const ticket of tickets) {
        const parent = ticket.sub && byKey.get(ticket.parent?.key);
        if (parent) family(parent).subs.push(ticket); else family(ticket);
    }
    return [...families.values()];
}

const testing = ticket => ticket.sub && ticket.person && /test the solution/i.test(ticket.title);
const ownBlock = story => story.blockers.some(one => !one.sub);
// People see the main ticket. Of its sub-tasks only the ones of testers are listed.
const shownOf = ({story,subs}) => [story,...subs.filter(sub => sub.tester)];
// What the person should write, so nobody has to ask again.
function todoOf(rule, text, who) {
    const todo = {blocker:'Comment: who removes the blocker, and by when.',reason:'Comment: what blocks it, who can remove that, and by when.',asked:'Answer in a comment. '+text,
        owner:'Assign it. The new owner comments: done, next, needed.',sprint:'Comment: does it go into the sprint, or does the work stop?',start:'Move it to In Progress, or comment why not yet.',
        finish:'Move it on, or comment what is left.',quiet:'Comment: how far it is, what is next, what you need.',update:'Comment: what is done, what is next, what you need.',
        waits:'Comment: what it waits for, who can move it, and by when.'+(/ Same for .*$/.exec(text)?.[0] ?? ''),points:'Set the story points.',
        test:/blocked/.test(text) ? 'Comment: can you test while the story is blocked, and what is missing?' : /^Still/.test(text) ? 'Move it to In Progress, or comment that it has not started and why.' : 'Comment: what is tested, what is left, bugs found.'}[rule] ?? text;
    return rule === 'waits' && !who ? 'Assign it first. '+todo : todo;
}
// One question per main ticket, the most important one, so the daily stays short.
function questionsOf({story,subs}, {now,since,timeZone,quietDays}) {
    // What a tester writes is not the update of the developer.
    const crew = new Set([story,...subs].map(one => one.person)), told = [story,...subs].some(one => (!testing(one) || one.person === story.person) && one.comments.some(comment => comment.at >= since && crew.has(comment.by)));
    const found = [], ask = (rule,ticket,text) => found.push({id:rule+':'+ticket.key,key:ticket.key,who:ticket.person,text});
    const heard = ticket => Math.max(ticket.statusSince ?? ticket.created,...ticket.comments.map(one => one.at));
    const stopped = ticket => ticket.blockers.length > 0, everyone = [story,...subs].flatMap(one => one.comments);
    for (const ticket of [story,...subs]) {
        // A question to a person stays open until that person writes in the ticket.
        if (ticket.phase !== 'done') for (const one of ticket.comments) for (const {id,name} of one.mentions ?? [])
            if (/\?(\s|$)/.test(one.text) && now-one.at < 14*day && !everyone.some(later => later.at > one.at && later.byId === id))
                found.push({id:'asked:'+ticket.key+':'+one.at+':'+id,key:testing(ticket) ? ticket.key : story.key,who:name,text:one.by+' asked: '+short(one.text,200)});
        const main = ticket === story, quiet = main && story.phase === 'work' ? workingDays(Math.max(heard(story),...subs.map(heard)),now,timeZone) : 0;
        // Testers are asked on their own sub-task, unless the same person already has a question on the story.
        if (testing(ticket) && ticket.phase !== 'done' && !ticket.blockers.some(one => one.kind === 'status')) {
            const own = ticket.comments.filter(one => one.by === ticket.person).at(-1)?.at ?? 0;
            if (!main && ticket.person === story.person && found.some(one => one.key === story.key && one.who === story.person)) continue;
            if (ticket.phase === 'work') { if (own < since) ask('test',ticket,!main && stopped(story) ? 'The story is blocked. Can you still test?' : 'Testing: done, left, bugs?'); }
            // "Not started" is an answer for a few days.
            else if (!main && story.phase === 'work' && !stopped(story) && (!own || workingDays(own,now,timeZone) >= quietDays)) ask('test',ticket,'Still '+ticket.status+'. Not started, or move to In Progress?');
            continue;
        }
        // The main ticket speaks for its other sub-tasks.
        if (!main) continue;
        if (stopped(ticket)) {
            // Parked work without an owner outside the sprint is only listed.
            if (!ticket.person && !ticket.inSprint) continue;
            const status = ticket.blockers.find(one => one.kind === 'status');
            if (status && !status.quote) ask('reason',ticket,'It is '+ticket.status+', but no recent comment says why. What blocks it, and who can remove that?');
            else ask('blocker',ticket,'Does the blocker still stand? Who removes it, and by when?');
        }
        else if (story.phase !== 'done' && story.person && subs.some(sub => !testing(sub) && stopped(sub))) ask('blocker',story,'Part of it is blocked. Who removes the blocker, and by when?');
        else if (ticket.phase === 'work' && !ticket.person) ask('owner',ticket,'It is in '+ticket.status+' without an owner. Who works on it?');
        else if (!story.inSprint && story.phase === 'work') ask('sprint',story,'It is being worked on, but it is not in the active sprint. Add it, or stop the work?');
        else if (story.phase === 'todo' && subs.some(sub => sub.phase === 'work')) ask('start',story,'Work on a sub-task has started, but the story is still '+story.status+'. Should it move?');
        else if (story.phase === 'work' && subs.length && subs.every(sub => sub.phase === 'done')) ask('finish',story,'All sub-tasks are done. Can the story move on?');
        else if (quiet >= quietDays) ask('quiet',ticket,'No comment or status change for '+quiet+' working days. How far is it?');
        else if (!story.sub && story.phase !== 'done' && story.inSprint && story.points === null) ask('points',story,'It is in the sprint without story points. What is the estimate?');
        // The written answer replaces the round of the meeting. A status change alone does not say what comes next.
        else if (story.phase === 'work' && !told) ask('update',story,'No written update since the last daily: done, next, needed?');
    }
    return found;
}

// Tickets that wait for somebody else and where nobody wrote why. Reports with the same title and owner are one question.
function waitsOf(incidents, {now,timeZone,waitingStatuses = [],waitDays = 5}) {
    const waiting = incidents.filter(one => waitingStatuses.includes(one.status.toLowerCase())).map(one => ({...one,
        // A new status does not say what the ticket waits for.
        quiet:workingDays(Math.max(one.created,...one.comments.filter(comment => !comment.app).map(comment => comment.at)),now,timeZone)})).filter(one => one.quiet >= waitDays);
    return [...Map.groupBy(waiting,one => [one.title,one.owner,one.status].join('\n')).values()].map(([first,...rest]) => ({id:'waits:'+first.key,key:first.key,who:first.owner,
        text:'It is '+first.status+' without a comment for '+first.quiet+' working days. What does it wait for, who can move it, and by when?'+(rest.length ? ' Same for '+rest.map(one => one.key).join(', ')+'.' : '')}));
}

function releasesOf(raw, {readyStatuses}, versions) {
    const ready = one => one.done || readyStatuses.includes(one.status.toLowerCase());
    const tasks = raw.releases.map(ticket => {
        const named = /^\[([^\]]+)\]/.exec(ticket.title)?.[1].split(',').map(name => name.trim().toLowerCase()) ?? [];
        const components = ticket.components.length ? ticket.components : named;
        const related = ticket.links.map(link => ({key:link.key,status:link.status,url:link.url,ready:ready(link)}));
        return {key:ticket.key,url:ticket.url,title:ticket.title,status:ticket.status,person:ticket.owner,components,related,updated:ticket.updated,
            running:components.flatMap(name => versions[name] ? [name+' '+versions[name]] : []),
            warnings:[...related.filter(one => !one.ready).map(one => one.key+' is '+one.status),...(related.length ? [] : ['no linked ticket'])]};
    });
    const linked = new Set(tasks.flatMap(task => task.related.map(one => one.key)));
    return [...tasks,...raw.waiting.filter(ticket => !linked.has(ticket.key) && !tasks.some(task => task.key === ticket.key)).map(ticket =>
        ({key:ticket.key,url:ticket.url,title:ticket.title,status:ticket.status,person:ticket.owner,components:ticket.components,related:[],
            // A deployment or release request is the release ticket itself.
            updated:ticket.updated,running:[],warnings:/request/i.test(ticket.type) ? [] : ['no release ticket']}))];
}

function build(raw, {now,since,timeZone,blockedStatuses,readyStatuses,quietDays,waitingStatuses,waitDays}, versions = {}) {
    const all = [...raw.sprintTickets.map(one => ({...one,inSprint:true})),...raw.outside.map(one => ({...one,inSprint:false}))];
    const byKey = new Map(all.map(one => [one.key,one]));
    const tickets = all.map(one => ({...one,person:one.owner ?? byKey.get(one.parent?.key)?.owner ?? null,
        blockers:blockersOf(one,{now,blockedStatuses}),moved:one.moves.filter(move => move.at >= since),said:one.comments.filter(comment => comment.at >= since)}));
    const families = familiesOf(tickets), questions = families.flatMap(one => questionsOf(one,{now,since,timeZone,quietDays}));
    questions.push(...waitsOf(raw.incidents,{now,timeZone,waitingStatuses,waitDays}));
    const quietDone = ticket => ticket.phase === 'done' && !ticket.moved.length && !ticket.said.length;
    const view = ({key,url,title,type,sub,contains,status,column,phase,points,person,statusSince,inSprint,blockers,moved,said}) =>
        ({key,contains,url,title,type,sub,status,column,phase,points,person,statusSince,inSprint,blockers,moved,
            said:said.map(({by,at,text}) => ({by,at,text:short(text)}))});
    const rank = one => one.blockers.length ? 0 : one.phase === 'work' ? 1 : one.phase === 'todo' ? 2 : 3;
    // What happens in a sub-task that is not listed is shown on the main ticket.
    const whole = (story, subs) => { const hidden = subs.filter(sub => !testing(sub));
        return view({...story,said:[story,...hidden].flatMap(one => one.said).sort((a,b) => a.at-b.at),
            blockers:story.blockers.length || story.phase === 'done' ? story.blockers : hidden.flatMap(sub => sub.blockers.map(one => ({...one,text:'Part of it: '+one.text,sub:true})))}); };
    const shown = families.map(({story,subs}) => ({story:whole(story,subs),subs:subs.filter(sub => !quietDone(sub)).map(sub => ({...view(sub),tester:Boolean(testing(sub))})).sort((a,b) => rank(a)-rank(b)),
        doneSubs:subs.filter(quietDone).length,quiet:quietDone(story) && subs.every(quietDone)}));
    const names = [...new Set(tickets.map(one => one.person).filter(Boolean))].sort((a,b) => a.localeCompare(b));
    for (const name of names) if (!tickets.some(one => one.person === name && one.phase === 'work')) questions.push({id:'idle:'+name,who:name,text:'No ticket in progress. What is planned for today?'});
    const stories = tickets.filter(one => one.inSprint && !one.sub), total = list => list.reduce((sum,one) => sum+(one.points ?? 0),0);
    const changed = list => list.map(one => ({key:one.key,url:one.url,title:one.title,status:one.status,person:one.owner,severity:one.severity,created:one.created,
        moved:one.moves.filter(move => move.at >= since),said:one.comments.filter(comment => comment.at >= since).map(({by,at,text,app}) => ({by,at,text:short(text),...(app && {app})}))}));
    const open = changed(raw.incidents), closed = changed(raw.closedIncidents).filter(one => !open.some(other => other.key === one.key));
    return {since,sprint:raw.sprint && {...raw.sprint,points:{done:total(stories.filter(one => one.phase === 'done')),all:total(stories)},
        stories:{done:stories.filter(one => one.phase === 'done').length,all:stories.length}},
    families:shown,names,people:raw.people,questions,gaps:raw.gaps,
    incidents:{fresh:open.filter(one => one.created >= since),changed:open.filter(one => one.created < since && (one.moved.length || one.said.length)),
        other:open.filter(one => one.created < since && !one.moved.length && !one.said.length),closed},
    releases:releasesOf(raw,{readyStatuses},versions)};
}

// One line per story in work, with the people behind it.
const active = one => one.phase === 'work' || one.moved.length > 0;
function storyLines({families}, brief = false) {
    // Parked work outside the sprint that nobody owns is not news.
    return families.filter(({story,subs}) => (active(story) || subs.some(active)) && (story.inSprint || [story,...subs].some(one => one.person))).map(({story,subs}) => {
        const who = [...new Set([story,...subs.filter(sub => sub.phase === 'work')].map(one => one.person).filter(Boolean))].join(', ') || 'no owner';
        if (brief) { const news = ownBlock(story) ? null : [story,...subs].flatMap(one => one.said.filter(said => who.includes(said.by))).sort((a,b) => b.at-a.at)[0];
            return workIcon({story,subs})+' '+bug(story)+story.key+' · '+who+' · '+short(story.title,70)+(news ? '\n'+short(redact(news.text),200) : ''); }
        return story.key+' '+story.title+(story.contains ? ' ('+story.contains+')' : '')+' – '+story.status+' · '+who;
    });
}

// What the team said and decided, as sections of plain lines. Confluence and the preview use the same text.
function minutes(model, record, date) {
    const label = one => one.key+' '+one.title, lines = [];
    const progress = one => one.status+(one.moved.length ? ' (was '+one.moved[0].from+')' : '');
    const section = (title,list) => { if (list.length) lines.push({title,list}); };
    const listed = model.families.flatMap(shownOf);
    section('Stories',storyLines(model));
    section('Blockers',listed.filter(one => one.blockers.length).map(one => label(one)+' – '+one.blockers.map(blocker => blocker.text+(blocker.quote ? ': '+blocker.quote.text : '')).join('; ')));
    const answered = questions(model,record);
    section('Confirmed',answered.filter(one => one.answer?.value === 'confirmed').map(one => [one.who,one.key].filter(Boolean).join(', ')+': '+one.text+(one.answer.note ? ' → '+one.answer.note : '')));
    section('To follow up',answered.filter(one => one.answer?.value === 'open').map(one => [one.who,one.key].filter(Boolean).join(', ')+': '+one.text+(one.answer.note ? ' → '+one.answer.note : '')));
    section('Tasks created',record.tasks.map(one => one.key+' '+one.title+' (under '+one.parent+')'));
    const {fresh,changed,other,closed} = model.incidents;
    section('Incidents',[...fresh.map(one => 'New: '+label(one)+' – '+one.status),...changed.map(one => 'Changed: '+label(one)+' – '+progress(one)),
        ...closed.map(one => 'Resolved or handed over: '+label(one)+' – '+one.status),...(other.length ? [other.length+' open without a change'] : [])]);
    const today = model.releases.filter(one => record.release.items[one.key]?.today);
    section('Release today',[...(record.release.owner ? ['Release owner: '+record.release.owner] : []),
        ...(today.length ? today.map(one => label(one)+(record.release.items[one.key].note ? ' → '+record.release.items[one.key].note : '')) : ['Nothing planned'])]);
    return {title:date,sections:lines,text:['Daily '+date,...lines.map(one => one.title+'\n'+one.list.map(line => '- '+line).join('\n'))].join('\n\n')};
}
// The icon says what kind of question or work a line is, so the message can be scanned.
const askIcons = {blocker:'🚧',reason:'🚧',asked:'💬',owner:'👋',sprint:'🏃',start:'▶️',finish:'🏁',quiet:'💤',update:'✍️',waits:'⏳',test:'🧪',points:'🎯',idle:'📅'};
const workIcons = {'⛔':'blocked','🧪':'testing','👀':'in review','🛠️':'in progress','📋':'not started','✅':'done'};
const bug = one => /\bbug\b/i.test(one?.type ?? '') ? '🐞 ' : '';
function workIcon({story,subs}) {
    if (ownBlock(story)) return '⛔';
    const working = subs.filter(sub => sub.phase === 'work'), now = working.length ? working : [story], all = words => now.every(one => words.test(one.status));
    if (!working.length && story.phase !== 'work') return story.phase === 'done' ? '✅' : '📋';
    return all(/\b(test|testing|qa)\b/i) ? '🧪' : all(/review/i) ? '👀' : '🛠️';
}
// A short message for a channel, so people know who does what without a meeting. Comments can hold customer data, so quotes are masked.
// A line break in a line separates the ticket from what is said about it.
// "ask" goes out before the daily. "reply" goes out at the daily: what each person still has to write, and what was written.
function message(model, record, date, kind = 'ask') {
    const listed = model.families.flatMap(shownOf), {fresh,changed,closed} = model.incidents;
    const known = new Map([...Object.values(model.incidents).flat(),...listed].map(one => [one.key,one])), named = key => bug(known.get(key))+[key,known.has(key) && short(known.get(key).title,70)].filter(Boolean).join(' · ')+(known.get(key)?.contains ? ' ('+known.get(key).contains+')' : '');
    const today = model.releases.filter(one => record.release.items[one.key]?.today), open = questions(model,record).filter(one => one.answer?.value !== 'confirmed');
    const ask = one => { const rule = one.id.split(':')[0], text = rule === 'asked' ? redact(one.text) : one.text;
        return (askIcons[rule] ?? '❓')+' '+(one.key ? named(one.key)+'\n' : '')+text; };
    const lines = list => list.map(one => one.split('\n').map(line => short(line,300)).join('\n'));
    // Only stories with something written. The others are in the list of what is open.
    const stories = kind === 'reply' ? storyLines(model,true).filter(one => one.includes('\n')) : [];
    const outcome = (record.asked ?? []).map(one => {
        const family = model.families.find(({story,subs}) => [story,...subs].some(ticket => ticket.key === one.key));
        const said = (family ? [family.story,...family.subs] : known.has(one.key) ? [known.get(one.key)] : []).flatMap(ticket => ticket.said)
            .filter(comment => comment.at >= record.sentAt && !comment.app && (!one.who || comment.by === one.who)).sort((a,b) => b.at-a.at)[0];
        const answer = record.answers[one.id];
        const text = said ? redact(said.text) : answer?.value === 'confirmed' ? redact(answer.note || 'Confirmed.') : open.some(other => other.id === one.id) ? null : 'Solved'+(known.has(one.key) ? ', now '+known.get(one.key).status : '')+'.';
        return {...one,answered:text};
    });
    const left = outcome.filter(one => one.answered === null), icon = one => askIcons[one.id.split(':')[0]] ?? '❓';
    // An update already stands under its story.
    const shown = one => stories.some(text => one.key && text.includes(one.key+' ') && text.includes('\n'+short(one.answered,200)));
    const people = (list, text) => [...Map.groupBy(list.toSorted((a,b) => Boolean(b.who)-Boolean(a.who)),one => one.who ?? 'Team')].map(([who,asks]) => ({who,list:lines(asks.map(text))}));
    const news = [['🔥','Incidents',[...fresh.map(one => '🆕 New: '+one.key+' '+one.title),...changed.map(one => '🔄 Changed: '+one.key+' '+one.title+' – '+one.status),...closed.map(one => '✅ Resolved or handed over: '+one.key+' '+one.title)]],
        ['🚀','Release today',today.map(one => '📦 '+one.key+' '+one.title)]];
    const parts = (kind === 'reply' ? [['🙋','Still open: please comment in the ticket',people(left,one => { const rule = one.id.split(':')[0]; return icon(one)+' '+(one.key ? named(one.key)+'\n' : '')+todoOf(rule,rule === 'asked' ? redact(one.text) : one.text,one.who); })],
        ['💬','Answers',outcome.filter(one => one.answered !== null && !shown(one)).map(one => icon(one)+' '+(one.key ? named(one.key) : one.text)+(one.who ? ' · '+one.who : '')+'\n'+one.answered.replace(/\s+/g,' '))],
        ['📌','Updates',stories],news[1]] : [['🚧','Blockers',listed.filter(one => one.blockers.length && one.person).map(one => (one.blockers.every(blocker => blocker.kind === 'link') ? '🔗' : '⛔')+' '+named(one.key)+' · '+one.person+'\n'+one.blockers.map(blocker => blocker.quote ? redact(blocker.quote.text).replace(/\s+/g,' ') : blocker.text).join('; '))],
        ['🙋','Please answer in the ticket',people(open,ask)],...news]).filter(([,,list]) => list.length);
    const legend = Object.entries({...workIcons,'🐞':'bug'}).filter(([icon]) => stories.slice(0,20).some(one => one.split(/[A-Z]/)[0].includes(icon))).map(([icon,text]) => icon+' '+text).join('  ');
    const title = kind === 'reply' ? (left.length ? '📞 Daily '+date+' · '+left.length+' still open' : '✅ Daily '+date+' · nothing open, no call needed') : '☀️ Daily '+date+(model.sprint ? ' · '+model.sprint.name : '');
    return {asked:[...new Set((kind === 'reply' ? left : open).map(one => one.who).filter(Boolean))],title,thread:'Daily '+date,
        parts:parts.map(([icon,title,list]) => ({icon,title,list:list.slice(0,20).flatMap(one => one.who ? [one] : lines([one])).concat(list.length > 20 ? ['and '+(list.length-20)+' more'] : []),
            ...(title === 'Updates' && legend && {legend})}))};
}
const questions = (model, record) => [...model.questions,...record.questions].map(one => ({...one,answer:record.answers[one.id]}));

const emptyDay = () => ({answers:{},questions:[],tasks:[],release:{items:{}}});
// One file with the decisions of the last dailies.
function journal(file) {
    let days = {};
    try { days = JSON.parse(readFileSync(file,'utf8')).days; } catch (error) { if (error.code !== 'ENOENT') throw Error('Invalid daily file'); }
    const earlier = date => Object.keys(days).filter(one => one < date).sort();
    return {
        finished:() => Object.values(days).map(one => one.finishedAt).filter(Boolean),
        // Own questions that nobody confirmed come back the next day.
        day(date) {
            const previous = days[earlier(date).at(-1)];
            return days[date] ?? {...emptyDay(),questions:(previous?.questions ?? []).filter(one => previous.answers[one.id]?.value !== 'confirmed')};
        },
        before(date, id) {
            const found = earlier(date).reverse().find(one => days[one].answers[id]);
            return found && {...days[found].answers[id],date:found};
        },
        save(date, record) {
            const next = Object.fromEntries(Object.entries({...days,[date]:record}).sort(([a],[b]) => a.localeCompare(b)).slice(-60));
            writeFileSync(file+'.tmp',JSON.stringify({version:1,days:next})+'\n',{mode:0o600});
            renameSync(file+'.tmp',file);
            days = next;
        }
    };
}

const line = (value, size) => typeof value === 'string' && value.trim() && value.length <= size && !/[\r\n]/.test(value) ? value.trim() : null;
const note = value => typeof value === 'string' ? value.trim().slice(0,1000) : '';

// The desk keeps the last reading and applies the decisions of people. Each action returns nothing or stops with a reason.
function dailyDesk({source,file,settings,versions = () => ({}),teams = null,clock = Date.now}) {
    const log = journal(file);
    let raw = null, readAt = null, busy = false, failed = null, working = false;
    const today = () => dateOf(clock(),settings.timeZone);
    // Between the questions and the answers the daily is still running, so both messages look back to the same moment.
    const sinceOf = now => { const {sentAt,repliedAt,since} = log.day(today()); return sentAt && !repliedAt && since ? since : lastDaily(now,settings,log.finished()); };
    const kindOf = record => record.sentAt ? 'reply' : 'ask';
    const model = () => raw && build(raw,{...settings,now:readAt,since:raw.since},versions());
    async function read() {
        if (busy) throw stop('the board is being read');
        busy = true;
        const now = clock();
        try { raw = {...await source.read({now,since:sinceOf(now)}),since:sinceOf(now)}; readAt = now; failed = null; }
        catch (error) { failed = error; throw error; }
        finally { busy = false; }
    }
    function state() {
        const date = today(), record = log.day(date), built = model();
        return {date,busy,readAt,failed:Boolean(failed),canSave:Boolean(source.save),canCreate:Boolean(source.create),record,
            ...(built && {model:{...built,questions:questions(built,record).map(one => ({...one,before:log.before(date,one.id)}))},notes:minutes(built,record,date).text,message:message(built,record,date,kindOf(record))}),canSend:Boolean(teams),sendAt:settings.sendAt,replyAt:settings.replyAt};
    }
    const actions = {
        answer(record, built, {id,value,note:text}) {
            if (!questions(built,record).some(one => one.id === id) || !['confirmed','open',''].includes(value)) throw stop('this question is no longer open. Read the board again');
            if (value) record.answers[id] = {value,note:note(text),at:clock()}; else delete record.answers[id];
        },
        ask(record, built, {text,who,key}) {
            if (!line(text,300)) throw stop('write the question in one line');
            if ((who && !built.names.includes(who)) || (key && !built.families.some(({story,subs}) => [story,...subs].some(one => one.key === key)))) throw stop('unknown person or ticket');
            record.questions.push({id:'own:'+randomUUID(),who:who || null,...(key && {key}),text:text.trim(),own:true});
        },
        drop(record, built, {id}) { record.questions = record.questions.filter(one => one.id !== id); delete record.answers[id]; },
        release(record, built, {key,today:chosen,note:text,owner}) {
            if (owner !== undefined) { if (owner && !built.people.some(one => one.name === owner)) throw stop('unknown person'); record.release.owner = owner || undefined; return; }
            if (!built.releases.some(one => one.key === key)) throw stop('unknown release ticket');
            record.release.items[key] = {today:chosen === true,note:note(text)};
        },
        async task(record, built, {key,title,description,person}) {
            const family = built.families.find(({story,subs}) => [story,...subs].some(one => one.key === key));
            if (!source.create || !family) throw stop('unknown ticket');
            if (!line(title,200)) throw stop('write a title in one line');
            const owner = person ? built.people.find(one => one.name === person) : null;
            if (person && !owner) throw stop('unknown person');
            // Jira has one level of sub-tasks, so a task for a sub-task goes under its story.
            const parent = family.story.sub ? family.story.parent?.key : family.story.key;
            if (!parent) throw stop('the story of this sub-task is not known');
            const made = await source.create({parent,title:title.trim(),description:note(description),ownerId:owner?.id});
            // Other clicks may have been saved while Jira answered.
            const now = log.day(today());
            now.tasks.push({...made,title:title.trim(),parent,from:key,at:clock()});
            return now;
        },
        async send(record, built) {
            if (!teams) throw stop('the Teams webhook is not configured');
            const kind = kindOf(record), asked = questions(built,record).filter(one => one.answer?.value !== 'confirmed').map(({id,key,who,text}) => ({id,key,who,text}));
            await teams(message(built,record,today(),kind),kind);
            const now = log.day(today());
            Object.assign(now,kind === 'ask' ? {sentAt:clock(),since:built.since,asked} : {repliedAt:clock()});
            return now;
        },
        async finish(record, built) {
            const date = today(), page = source.save && await source.save(minutes(built,record,date),built.sprint?.name ?? 'without a sprint');
            const now = log.day(date);
            Object.assign(now,{finishedAt:clock(),...(page && {page})});
            return now;
        }
    };
    async function act(name, input) {
        const built = model();
        if (!Object.hasOwn(actions,name)) return false;
        if (!built) throw stop('read the board first');
        const slow = ['task','finish','send'].includes(name);
        if (slow && working) throw stop('wait for the previous action to finish');
        working ||= slow;
        try {
            const record = structuredClone(log.day(today()));
            log.save(today(),await actions[name](record,built,input) ?? record);
        } finally { if (slow) working = false; }
        return true;
    }
    // Sends the questions and the answers once on a working day at their times. Without questions there is nothing to reply to. A failure is not repeated, because the message may have arrived.
    let tried = null;
    async function tick() {
        const now = clock(), date = today();
        if (!teams || !settings.sendAt || busy || working || weekend(date)) return false;
        const {sentAt,repliedAt} = log.day(date), at = text => instant(date,text,settings.timeZone), kind = sentAt ? 'reply' : 'ask';
        const start = kind === 'ask' ? at(settings.sendAt) : settings.replyAt ? at(settings.replyAt) : Infinity;
        const end = kind === 'ask' && settings.replyAt ? Math.min(start+hour,at(settings.replyAt)) : start+hour;
        if (now < start || now >= end || repliedAt || tried === date+kind) return false;
        tried = date+kind;
        await read();
        return act('send',{});
    }
    return {read,state,act,tick};
}

module.exports = {lastDaily,workingDays,dateOf,weekend,shift,blockersOf,build,minutes,message,journal,dailyDesk,obstacle};
