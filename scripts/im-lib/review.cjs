'use strict';

const {createHash} = require('node:crypto');
const {failureReason} = require('../kafka.cjs');
const {groupsOf,groupIndex} = require('./environments.cjs');

const day = 86400000;
function localParts(now, timeZone) {
    return Object.fromEntries(new Intl.DateTimeFormat('en-GB', {timeZone, year:'numeric',
        month:'numeric', day:'numeric', hour:'numeric', minute:'numeric', hourCycle:'h23'})
        .formatToParts(now).filter(p => p.type !== 'literal').map(p => [p.type, Number(p.value)]));
}
function overnight(now, timeZone) {
    const {year,month,day:date} = localParts(now,timeZone);
    const target = Date.UTC(year,month-1,date-1,16);
    let at = target;
    for (let i=0;i<3;i++) {
        const p = localParts(at,timeZone);
        at += target - Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute);
    }
    return at;
}
function working(now,{timeZone,workStart,workEnd}) {
    const {year,month,day:date,hour,minute} = localParts(now,timeZone);
    const weekDay = new Date(Date.UTC(year,month-1,date)).getUTCDay();
    const hhmm = String(hour).padStart(2,'0') + ':' + String(minute).padStart(2,'0');
    return weekDay !== 0 && weekDay !== 6 && hhmm >= workStart && hhmm < workEnd;
}

// Waiting for someone else: not shown until the ticket moves again.
const waiting = (config,issue) => (config.waitingStatuses ?? []).includes(issue.status.toLowerCase());
// A ticket whose merge requests are still open stays visible, also while it waits.
const visible = card => (!card.hiddenAt || card.followed === true) && !card.replacedAt && !card.recovered;

function jiraCards(issues, now, since, config, morning, dismissed = {}) {
    const cards = [];
    for (const issue of issues) {
        if (issue.closed || waiting(config,issue) || dismissed[issue.key] === issue.statusId) continue;
        const stale = Number.isFinite(issue.statusSince) && now - issue.statusSince > config.staleDays * day;
        const unassigned = !issue.assigned;
        const critical = config.criticalPriorities.includes(issue.severity.toLowerCase());
        if (!unassigned && !stale && !(morning && (issue.updated >= since || critical))) continue;
        const reasons = [];
        if (unassigned) reasons.push('No owner');
        if (stale) reasons.push('Same status for over ' + config.staleDays + ' days');
        if (!reasons.length) reasons.push(critical ? 'Open critical ticket' : 'Changed overnight');
        const action = unassigned ? 'Assign an owner and check the impact.' :
            stale ? 'Check what blocks the next step.' : 'Confirm the next check with the owner.';
        cards.push({identity:issue.key, revision:[...reasons,issue.statusId,issue.severity,
            unassigned || stale ? issue.statusSince : issue.updated],
            problem:issue.key+' · '+issue.title, severity:issue.severity, action, reasons,
            evidence:[issue.status, issue.owner, new Date(issue.updated).toISOString()].filter(Boolean),
            link:issue.link, statusId:issue.statusId, component:issue.component, reporter:issue.reporter});
    }
    return cards;
}

const actions = {
    RETRY_TOPIC_METADATA:'Check broker metadata and retry topic permissions.',
    DESERIALIZATION_CONNECTION:'Find which dependency refuses connections and check it.',
    NULL_MAPPING:'Check the producer contract and null handling.',
};
function logCards(reports) {
    return reports.flatMap(report => report.events.map(event => ({
        identity:[event.service,report.environment,event.thread,event.category,event.times[0]].join('/'),
        revision:event.signals,
        problem:event.service+' · '+report.environment+' · '+(event.signals.includes('shutdown') ? 'Kafka shutdown' : 'Processing error'),
        scope:[event.service,report.environment,event.category], component:event.service,
        thread:event.thread, times:event.times, errors:event.errors ?? [],
        severity:'Unknown', reasons:[event.category],
        action:'Inform the IM. ' + (actions[event.category] || 'Review the log around this time.'),
        evidence:[event.thread,...event.times].filter(Boolean)
    })));
}

function grafanaCards(signals) {
    return signals.map(({id,reason,component,evidence=[],recovered=false,...signal}) => ({...signal, identity:id, selfRecovered:recovered,
        reasons:[reason], evidence, component:component || 'Monitoring'}));
}

// It is news again, so it also has to be seen again.
function unreadAgain(card) {
    card.readAt = null;
    delete card.seenAt;
}
// A Grafana card is shown while its signal is there. A returning signal is unread again.
function reconcileGrafana(state, data, now) {
    const present = new Map(data.signals.map(signal => [signal.id,JSON.stringify(signal.revision)]));
    for (const card of state.cards) {
        if (card.source !== 'Grafana') continue;
        const current = present.get(card.identity);
        if (current === undefined) {
            // What could not be read proves nothing.
            if (!data.gaps.some(gap => card.identity.startsWith(gap.prefix))) card.hiddenAt ??= now;
        } else if (current === JSON.stringify(card.revision)) {
            if (card.hiddenAt || card.replacedAt) unreadAgain(card);
            delete card.hiddenAt;
            delete card.replacedAt;
        } else card.replacedAt ??= now;
    }
}
// Counts move on every read. Only a doubling since it was read makes a card unread again.
function updateGrafana(existing, card) {
    if (existing.readAt !== null && card.count >= 2*existing.readCount && card.count-existing.readCount >= 5)
        unreadAgain(existing);
    Object.assign(existing,card);
    // Only what the person saw is settled. A later event or a stopped client is a new problem.
    if (existing.recovered && (card.clients?.stopped || Date.parse(card.last) > Date.parse(existing.recovered.last))) {
        delete existing.recovered;
        unreadAgain(existing);
    }
}

// What is known about solving it. "needs" also covers a low confidence proposal.
function solution(card, known, analysis, returned = false) {
    if (known?.status === 'resolved') return returned ? 'review' : 'resolved';
    if (known?.status === 'confirmed') return 'known';
    const sure = analysis?.status === 'done' && (analysis.confidence ??
        /Confidence: (\w+)/.exec(analysis.text ?? '')?.[1]) !== 'low';
    return known || card.playbook || sure ? 'review' : 'needs';
}

const handlings = ['','working','escalated','waiting'];

// Stored ticket cards follow the ticket: closed, waiting, dismissed or gone from the filter are hidden.
function reconcile(state, data, config, now) {
    const issues = new Map(data.issues.map(issue => [issue.key,issue]));
    for (const card of state.cards) {
        if (card.source !== 'Incident Board') continue;
        const issue = issues.get(card.identity);
        if (!issue && data.partial) continue;
        if (issue) {
            card.statusId = issue.statusId;
            card.component = issue.component;
            card.reporter = issue.reporter;
            if (state.dismissed[issue.key] !== undefined && state.dismissed[issue.key] !== issue.statusId)
                delete state.dismissed[issue.key];
        }
        if (!issue || issue.closed || waiting(config,issue) || state.dismissed[card.identity] !== undefined)
            card.hiddenAt ??= now;
        else delete card.hiddenAt;
    }
}

// Hides a ticket until its status changes or until it is restored.
function dismiss(state, id, now = Date.now()) {
    const found = state.cards.find(card => card.id === id && card.source === 'Incident Board');
    if (!found) return false;
    state.dismissed[found.identity] = found.statusId ?? found.revision[found.reasons.length];
    for (const card of state.cards)
        if (card.source === 'Incident Board' && card.identity === found.identity) { card.hiddenAt ??= now; delete card.followed; }
    return true;
}
// A shutdown that is already over needs nobody, unless a person asked to see this one.
function settle(card, now) {
    if (!card.selfRecovered || card.recovered || !card.last || card.kept === card.last) return;
    card.recovered = {at:now,last:card.last};
    card.readAt ??= now;
}
const fresh = 20*60000;
// "It came back by itself, not an incident." Accepted only while the client states prove it.
function recover(state, id, now = Date.now()) {
    const found = state.cards.find(card => card.id === id && card.source === 'Grafana' && visible(card));
    if (!found) return 'this problem is no longer listed';
    if (!found.clients || !Number.isFinite(Date.parse(found.last))) return 'the client states are not known for '+found.environment;
    if (found.clients.stopped) return found.clients.stopped+' clients are not RUNNING, so this is still a problem';
    if (now-found.clients.at > fresh) return 'the client states are old. Click Check now first';
    found.recovered = {at:now,last:found.last};
    found.readAt ??= now;
    return null;
}
function restore(state, identity) {
    const settled = state.cards.filter(card => card.recovered && card.identity === identity);
    for (const card of settled) { delete card.recovered; card.kept = card.last; }
    if (settled.length) return true;
    if (!Object.hasOwn(state.dismissed,identity)) return false;
    delete state.dismissed[identity];
    for (const card of state.cards)
        if (card.source === 'Incident Board' && card.identity === identity) delete card.hiddenAt;
    return true;
}
const hiddenTickets = state => [...Object.keys(state.dismissed).map(key => ({key,
    problem:state.cards.findLast(card => card.source === 'Incident Board' && card.identity === key)?.problem ?? key})),
    ...state.cards.filter(card => card.recovered && !card.hiddenAt && !card.replacedAt)
        .map(card => ({key:card.identity,problem:card.problem+' · '+card.environment+' · recovered, not an incident'}))];

// Something is failing now, or fails far more than usual. A stated severity decides before a firing alert does.
function pressing(card, config) {
    const severity = String(card.severity ?? 'Unknown').toLowerCase();
    if ((config.criticalPriorities ?? []).includes(severity)) return true;
    if (card.source === 'Incident Board') return false;
    if (card.clients?.stopped || card.surge || card.revision?.includes('shutdown')) return true;
    if (severity !== 'unknown') return /^(critical|highest|high|blocker|fatal|p[012])$/.test(severity);
    return card.source === 'Grafana' && card.revision?.[0] === 'firing';
}
// One color per place and urgency. The first configured environment group is production.
function tone(card, state, config) {
    const environment = card.scope?.[1] ?? card.environment, high = pressing(card,config);
    if (!environment) return high ? 'prod-high' : 'ticket';
    const production = groupIndex(groupsOf(config,state.coverage.VictoriaLogs?.environments),environment) === 0;
    return (production ? 'prod' : 'other')+(high ? '-high' : '');
}

// "Ignore non-prod incidents" for a while. Tickets and production are never ignored, and the checks go on.
const spans = {'30m':30*60000,'1h':3600000,'2h':7200000};
function snoozeUntil(span, now, timeZone) {
    if (spans[span]) return now+spans[span];
    if (span !== 'day') return null;
    const {hour,minute} = localParts(now,timeZone), end = now-now%60000+(24*60-hour*60-minute)*60000, at = localParts(end,timeZone).hour;
    // The clock can change during this day.
    return end+(at === 23 ? 3600000 : at === 1 ? -3600000 : 0);
}
function ignored(card, state, config, now = Date.now()) {
    const environment = card.scope?.[1] ?? card.environment;
    return Boolean(environment) && state.snooze?.until > now && groupIndex(groupsOf(config,state.coverage.VictoriaLogs?.environments),environment) !== 0;
}

// The eye closes only when nothing is unread and the sources that matter were read.
function eye(state, config, now = Date.now()) {
    const unread = state.cards.filter(card => visible(card) && card.readAt === null && !ignored(card,state,config,now));
    const tones = new Set(unread.map(card => tone(card,state,config)));
    if (tones.has('prod-high')) return 'urgent';
    if (tones.has('prod')) return 'prod';
    if (unread.length) return 'open';
    const logs = state.coverage.VictoriaLogs?.environments ?? {}, groups = groupsOf(config,logs);
    const blind = !state.last || Object.values(state.coverage).some(source => source.status === 'unavailable' ||
        source.gaps?.some(gap => groupIndex(groups,gap.environment) === 0)) ||
        Object.entries(logs).some(([name,value]) => groupIndex(groups,name) === 0 && value.status !== 'checked');
    return blind ? 'unknown' : 'closed';
}

function lookup(card, entries) {
    const matches = entries.filter(entry => entry.issue === card.identity ||
        (card.scope && Array.isArray(entry.scope) && entry.scope.length === card.scope.length &&
         entry.scope.every((part,index) => part === card.scope[index])));
    return matches.length === 1 ? matches[0] : null;
}

function usage(start,finish) {
    return {durationMs:Math.max(0,finish-start),modelCalls:0,inputTokens:0,outputTokens:0,costUsd:0};
}

async function review(state, sources, config, {now=Date.now(), scope='all'}={}) {
    const began=Date.now();
    const since=overnight(now,config.timeZone);
    const board = scope !== 'signals';
    const signals = scope !== 'board';
    const windowFrom = cursor => Math.max(now-7*day, Math.min(now-1, cursor ? cursor-600000 : since));
    const windowStart = windowFrom(state.cursors.VictoriaLogs);
    // Each environment keeps its own cursor, so a failing or noisy one does not move the others.
    const sinceFor = environment => windowFrom(state.cursors['VictoriaLogs/'+environment]);
    const paused = new Set(config.pausedSources ?? []);
    for (const [name, value] of Object.entries(state.coverage)) {
        if (value.status==='paused' && !paused.has(name)) state.coverage[name]={status:'not configured'};
    }
    for (const name of paused) state.coverage[name]={status:'paused'};
    state.dismissed ??= {};
    if (config.scanLogs === false) {
        state.coverage.VictoriaLogs = {status:'on demand'};
        for (const card of state.cards) if (card.source === 'VictoriaLogs') card.hiddenAt ??= now;
    }
    const requested = Object.entries(sources).filter(([name]) => {
        if (paused.has(name)) return false;
        if (name==='Incident Board') return board;
        if (name==='Confluence') return scope==='all';
        return signals;
    });
    const results = await Promise.allSettled(requested.map(async ([name,read]) =>
        read({now,since:name==='VictoriaLogs' ? windowStart : since,sinceFor})));
    const newCards = [];
    requested.forEach(([name],i) => {
        const result = results[i];
        if (result.status === 'rejected') {
            const previous = state.coverage[name]?.environments;
            state.coverage[name] = {status:'unavailable', at:now, reason:failureReason(result.reason),
                ...(previous && {environments:Object.fromEntries(Object.keys(previous).map(environment =>
                    [environment,{status:'unavailable',at:now}]))})};
            return;
        }
        const data = result.value;
        if (name==='Confluence') {
            state.coverage[name]={status:data.partial?'partial':'checked', at:now, links:data.links};
            if (data.entries) state.knowledge = data.entries;
            return;
        }
        if (name==='Incident Board') reconcile(state,data,config,now);
        if (name==='Grafana') reconcileGrafana(state,data,now);
        const cards = name === 'Incident Board' ? jiraCards(data.issues,now,since,config,scope==='all',state.dismissed) :
            name === 'Grafana' ? grafanaCards(data.signals) : logCards(data.reports);
        state.coverage[name] = {status:data.partial?'partial':'checked', at:now,
            since:name==='VictoriaLogs'?windowStart:since, ...(data.links && {links:data.links}), ...(data.gaps?.length && {gaps:data.gaps})};
        if (!data.partial) state.cursors[name] = now;
        if (name==='VictoriaLogs') state.coverage[name].environments = Object.fromEntries(data.reports.map(report => {
            const status = report.failed ? 'unavailable' : report.truncated ? 'partial' : 'checked';
            if (status==='checked') state.cursors[name+'/'+report.environment] = now;
            return [report.environment,{status,at:now,...(report.failed && {reason:report.failed})}];
        }));
        for (const card of cards) {
            if (name==='Grafana') card.measuredAt = now;
            const id = createHash('sha256').update(JSON.stringify([name,card.identity,card.revision])).digest('hex');
            // A ticket is listed once: its current revision replaces the earlier ones.
            if (name==='Incident Board') for (const other of state.cards) {
                if (other.source!==name || other.identity!==card.identity) continue;
                if (other.id===id) delete other.replacedAt;
                else other.replacedAt ??= now;
            }
            const existing = state.cards.find(other => other.id === id);
            if (existing && name==='Grafana') {
                updateGrafana(existing,card);
                settle(existing,now);
                continue;
            }
            if (existing) {
                // Fill in details that older saved cards do not have.
                for (const field of ['component','thread','times','errors'])
                    if (card[field] !== undefined && !existing[field]?.length) existing[field] = card[field];
                continue;
            }
            const entry = {...card,id,source:name,at:now,readAt:null};
            settle(entry,now);
            state.cards.push(entry);
            if (!entry.recovered) newCards.push(entry);
        }
    });
    const details = usage(began,Date.now());
    state.last = {at:now,since,scope,newCount:newCards.length,sourceReads:requested.length,...details};
    state.runs.push(state.last);
    state.runs = state.runs.slice(-100);
    return newCards;
}

function acknowledge(state,id,now=Date.now()) {
    const found = state.cards.find(c=>c.id===id);
    if (!found) return false;
    found.readAt ??= now;
    if (found.count !== undefined) found.readCount = found.count;
    return true;
}
// Seen stops the pulsing only. The card stays unread until a person marks it.
function see(state,id,now=Date.now()) {
    const found = state.cards.find(c=>c.id===id);
    if (!found) return false;
    found.seenAt ??= now;
    return true;
}
function unread(state,config,now=Date.now()) {
    return state.cards.some(card=>card.readAt===null && visible(card) && !(config && ignored(card,state,config,now)));
}
function shouldBeep(state,now,lastBeep,config) {
    return unread(state,config,now) && now-lastBeep>=10000;
}
function makeState() {
    return {version:2,cards:[],coverage:{Grafana:{status:'not configured'},AKHQ:{status:'not configured'},
        Argo:{status:'not configured'},Confluence:{status:'not configured'}},cursors:{},drafts:{},dismissed:{},analyses:{},knowledge:[],last:null,runs:[]};
}
// Coalesce missed intervals into a single run, using wall-clock time after sleep.
function due(times, now, interval, config, demo=false) {
    if (!demo && !working(now,config)) return null;
    if (now-times.all >= interval.all) return 'all';
    if (now-times.signals >= interval.signals && now-times.board >= interval.board) return 'both';
    if (now-times.signals >= interval.signals) return 'signals';
    if (now-times.board >= interval.board) return 'board';
    return null;
}

// "prod.west" and "prod.east" form the group "prod". Configured order is kept.
function environmentLines(environments = {}) {
    const groups = new Map();
    for (const [name,{status,reason}] of Object.entries(environments)) {
        const [group,...rest] = name.split('.');
        if (!groups.has(group)) groups.set(group,[]);
        groups.get(group).push((rest.join('.') || group)+' '+status+(reason ? ' ('+reason+')' : ''));
    }
    return [...groups].map(([group,items]) => group.toUpperCase()+' · '+items.join(' · '));
}

module.exports = {snoozeUntil,ignored,unreadAgain,recover,restore,hiddenTickets,grafanaCards,solution,handlings,tone,eye,see,dismiss,visible,environmentLines,overnight,working,due,jiraCards,logCards,review,makeState,acknowledge,unread,lookup,shouldBeep};
