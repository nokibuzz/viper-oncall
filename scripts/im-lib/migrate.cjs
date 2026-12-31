'use strict';

// State version 1 stored Serbian labels. Ticket reasons are part of a card id, so ids move with them.
const {createHash} = require('node:crypto');

const words = [
    ['Bez vlasnika','No owner'],[/^Isti status duže od (\d+) dana$/,'Same status for over $1 days'],
    ['Otvoren kritični tiket','Open critical ticket'],['Promena preko noći','Changed overnight'],
    ['Dodeli vlasnika i proveri uticaj.','Assign an owner and check the impact.'],
    ['Proveri šta blokira sledeći korak.','Check what blocks the next step.'],
    ['Potvrdi sledeću proveru sa vlasnikom.','Confirm the next check with the owner.'],
    ['Obavesti IM. ','Inform the IM. '],['Proveri broker metapodatke i prava za retry topic.','Check broker metadata and retry topic permissions.'],
    ['Potvrdi koja zavisnost odbija konekciju i proveri njenu dostupnost.','Find which dependency refuses connections and check it.'],
    ['Proveri ugovor proizvođača i obradu poruke sa null vrednošću.','Check the producer contract and null handling.'],
    ['Pregledaj log oko navedenog vremena.','Review the log around this time.'],
    [/ · Greška obrade$/,' · Processing error'],
    [/^provereno$/,'checked'],[/^delimično$/,'partial'],[/^nedostupno$/,'unavailable'],[/^pauzirano$/,'paused'],
    [/^nije podešeno$/,'not configured'],[/^gotovo$/,'done'],[/^nije uspelo$/,'failed'],[/^analiza /,'analysis '],
    [/^baza znanja$/,'knowledge base']
];
const translate = value => typeof value !== 'string' ? value :
    words.reduce((text,[from,to]) => text.replace(from,to), value);
const change = (object, ...fields) => {
    for (const field of fields) if (object?.[field] !== undefined) object[field] = translate(object[field]);
};

function migrate(state) {
    if (state.version !== 1) return state;
    for (const card of state.cards) {
        change(card,'problem','action');
        card.reasons = card.reasons.map(translate);
        if (card.source !== 'Incident Board') continue;
        card.revision = card.revision.map(translate);
        const id = createHash('sha256').update(JSON.stringify([card.source,card.identity,card.revision])).digest('hex');
        if (state.drafts[card.id] !== undefined) {
            state.drafts[id] = state.drafts[card.id];
            delete state.drafts[card.id];
        }
        card.id = id;
    }
    for (const source of Object.values(state.coverage)) {
        change(source,'status');
        for (const environment of Object.values(source.environments ?? {})) change(environment,'status');
    }
    for (const analysis of Object.values(state.analyses ?? {})) change(analysis,'status','model');
    for (const run of state.runs ?? []) change(run,'scope');
    state.version = 2;
    return state;
}

module.exports = {migrate};
