'use strict';

// "Mark as resolved" is the word of a person, not a proof. The desk watches the problem and sends it back to review
// when it happens again. Rules only: no model and no extra reads.
const {resolved} = require('./knowledge.cjs');
const {visible, unreadAgain} = require('./review.cjs');

const day = 86400000;
// The panels count the last 24 hours, so errors from before the click stay in the count for a day. An increase above the
// lowest count since then can only be new errors.
function comesBack(card, before, at) {
    if (!before) return card.source === 'VictoriaLogs' && Date.parse(card.times?.[0]) <= at ? null : 'it is now also on this environment';
    if (before.gone) return 'it was gone and is reported again';
    if (card.source !== 'Grafana') return null;
    if (card.always && Date.parse(card.last) > at) return 'a new error at '+new Date(card.last).toISOString().slice(0,16).replace('T',' ')+' UTC';
    if (card.count !== undefined && card.count-before.low >= Math.max(50,2*(card.usual ?? 0))) return 'at least '+(card.count-before.low)+' new errors since then';
    if (card.measuredAt-at > day) return 'it is still reported a day later';
    return null;
}

function trackResolved(state, keyOf, now = Date.now()) {
    state.resolved ??= {};
    const entries = new Map(state.knowledge.filter(entry => entry.status === resolved).map(entry => [entry.key,entry]));
    for (const key of Object.keys(state.resolved)) if (!entries.has(key)) delete state.resolved[key];
    for (const [key,entry] of entries) {
        const cards = state.cards.filter(card => !card.replacedAt && card.source !== 'Incident Board' && keyOf(card) === key);
        const at = Date.parse(entry.resolvedAt ?? '') || Date.parse(entry.date) || now;
        let record = state.resolved[key];
        // Marked now, marked again, or marked by a colleague: what is there is the starting point.
        if (record?.at !== at) {
            record = state.resolved[key] = {at,seen:{}};
            for (const card of cards) record.seen[card.identity] = visible(card) ? {low:card.count ?? 0} : {gone:true};
        }
        if (record.returned) continue;
        for (const card of cards) {
            const before = record.seen[card.identity];
            if (!visible(card)) { record.seen[card.identity] = {gone:true}; continue; }
            const why = comesBack(card,before,at);
            if (why) {
                record.returned = {at:now,environment:card.scope?.[1] ?? card.environment ?? '',why};
                unreadAgain(card);
                break;
            }
            record.seen[card.identity] = {low:Math.min(before?.low ?? Infinity,card.count ?? 0)};
        }
    }
}

const date = at => new Date(at).toISOString().slice(0,10);
// Earlier solutions and returns stay in the entry, so the next person sees what did not hold.
function withHistory(text, entry, record) {
    const past = (entry?.text ?? '').split('\n').filter(line => /^(Solution|Returned): \d{4}-/.test(line));
    if (record?.returned) past.push('Returned: '+date(record.returned.at)+(record.returned.environment ? ' on '+record.returned.environment : '')+', '+
        record.returned.why+'. It was marked as resolved on '+date(record.at)+'.');
    const present = new Set(text.split('\n').map(line => line.trim()));
    return [text.trim(),...past.filter(line => !present.has(line))].join('\n');
}
const resolvedText = (text, note, entry, record, now = Date.now()) => withHistory(text,entry,record)+
    '\nSolution: '+date(now)+' · '+(note.replace(/\s+/g,' ').trim() || 'not described');
// For the analysis: was the first solution right?
function history(entry, record) {
    if (!record?.returned) return '';
    return 'This problem was marked as resolved on '+new Date(record.at).toISOString()+' and came back on '+record.returned.environment+' at '+new Date(record.returned.at).toISOString()+': '+record.returned.why+
        '.\nSay in the cause whether the earlier solution was right, only partly right, or wrong, and what the evidence for that is. The earlier entry:\n'+(entry?.text ?? '');
}

module.exports = {trackResolved,withHistory,resolvedText,history};
