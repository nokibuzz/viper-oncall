'use strict';

// Log panels of a Grafana dashboard as signals. The panel supplies the filter, so the dashboard stays
// the one definition of an error. Only counts are read here, never log messages.
const {groupIndex} = require('./environments.cjs');

const day = 86400000;
const slug = value => value.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');

// The part before the first pipe that is not inside quotes.
function filterOf(query) {
    let quote = '';
    for (let i = 0; i < query.length; i++) {
        const char = query[i];
        if (quote) {
            if (char === '\\' && quote !== '`') i++;
            else if (char === quote) quote = '';
        } else if ('"\'`'.includes(char)) quote = char;
        else if (char === '|') return query.slice(0,i).trim();
    }
    return query.trim();
}
function scoped(filter, environments) {
    if (!filter.startsWith('{') || !filter.includes('${environment}') || !environments.length ||
        environments.some(name => !/^[\w.-]+$/.test(name))) throw Error('Unsupported panel query');
    const query = filter.replaceAll('${environment}',environments.map(name => name.replaceAll('.','\\\\.')).join('|'));
    if (query.includes('${')) throw Error('Unsupported panel query');
    return query;
}
// "stop" is the text of a shutdown line. It tells an error that stopped a client from one that did not.
const countQuery = (filter, environments, stop) => scoped(filter,environments)+
    ' | stats by (environment, service_name) count() as hits, max(_time) as last'+
    (stop ? ', count() if ('+JSON.stringify(stop)+') as stops' : '')+' | sort by (hits desc) | limit 500';

// The same filter for one service, used only when a person asks for an analysis.
function serviceFilter(filter, environment, service) {
    if (!/^[\w.-]+$/.test(service)) throw Error('Invalid observation');
    const query = scoped(filter,[environment]);
    const end = query.indexOf('}')+1, rest = query.slice(end).trim();
    return query.slice(0,end)+' service_name:="'+service+'"'+(rest ? ' ('+rest+')' : '');
}
const linesQuery = (...target) => serviceFilter(...target)+' | fields _time,level,logger_name,_msg | sort by (_time) desc | limit 40';
// Shows when it started and which code logs it. Samples alone cannot tell.
const breakdownQueries = (...target) => [
    ['Events per hour (UTC)',serviceFilter(...target)+' | stats by (_time:1h) count() as hits | sort by (_time) | limit 25'],
    ['Events per logger',serviceFilter(...target)+' | stats by (logger_name) count() as hits | sort by (hits desc) | limit 8']];

// "any" reports every hit. "rise" reports a day well above the average of the seven days before it.
function worth(rule, hits, usual) {
    if (rule === 'any') return hits > 0;
    return hits >= 50 && hits >= 2*usual;
}

// A shutdown in the log says nothing about now. The client states do, where the metric exists.
function clientsNote(clients) {
    if (!clients) return '';
    return clients.stopped ? ', '+clients.stopped+' of '+(clients.running+clients.stopped)+' clients NOT RUNNING now' :
        ', all '+clients.running+' clients RUNNING now';
}

async function panelSignals({name,environment,panels,link,clients:states = new Map()}, definitions, groups, count, now) {
    const environments = groups.flatMap(group => group.members);
    const jobs = [], signals = [], gaps = [];
    const gap = (panel,reason) => gaps.push({prefix:name+'/panel/'+slug(panel.title)+'/',environment,
        text:name+' panel "'+panel.title+'": '+reason});
    for (const panel of panels) {
        const found = definitions.find(one => one.title === panel.title);
        try {
            if (!found) throw Error('not on the dashboard');
            const filter = filterOf(found.query), query = countQuery(filter,environments,panel.clients?.stop);
            jobs.push({panel,filter,query});
        } catch (error) { gap(panel,error.message); }
    }
    const replies = await count(jobs.flatMap(({query}) => [{query,start:now-day,end:now},{query,start:now-8*day,end:now-day}]));
    jobs.forEach(({panel,filter},i) => {
        const [current,before] = [replies[2*i],replies[2*i+1]];
        const rule = panel.rule ?? 'rise';
        if (current.failed) return gap(panel,current.failed);
        if (before.failed && rule !== 'any') return gap(panel,'no history to compare with ('+before.failed+')');
        const at = row => row.environment+'/'+row.service_name;
        const usual = new Map((before.rows ?? []).map(row => [at(row),Number(row.hits)/7]));
        for (const row of current.rows) {
            const hits = Number(row.hits), average = usual.get(at(row)) ?? 0;
            if (!row.service_name || !Number.isSafeInteger(hits) || !worth(rule,hits,average)) continue;
            const compared = before.failed ? '' : average < 1 ? ', rare before' : ', usual day '+Math.round(average);
            const production = groupIndex(groups,row.environment) === 0;
            const clients = states.get(panel)?.get(at(row)) ?? null;
            // Every error ended in a shutdown and every client is back.
            const recovered = Boolean(clients) && !clients.stopped && Number(row.stops) > 0 && hits <= 2*Number(row.stops);
            signals.push({recovered,id:name+'/panel/'+slug(panel.title)+'/'+at(row), revision:['panel'], clients, last:row.last ?? null,
                issueKey:'panel:'+slug(panel.title)+'|'+row.service_name,
                problem:row.service_name+' · '+(panel.label ?? panel.title), environment:row.environment,
                component:row.service_name, severity:'Unknown', count:hits, always:rule === 'any', ...(!before.failed && {usual:Math.round(average)}), surge:!before.failed && worth('rise',hits,average), filter,
                reason:hits+' in 24 h'+compared+clientsNote(clients),
                action:clients?.stopped ? 'Not recovered: some Kafka clients are stopped. Inform the IM. Suggested step: a person restarts the service in Argo, then clicks Check now.' :
                    clients ? 'All clients run. Check that the lag falls, then click Recovered, not an incident.' :
                    production ? 'Inform the IM. Analyze reads the matching log lines.' :
                    'Test environment. Analyze reads the matching log lines.',
                origin:'Grafana '+name+' · panel "'+panel.title+'", counted over the last 24 hours',
                evidence:[], link:link(row.environment)});
        }
    });
    return {signals,gaps};
}

// One example per logger. The newest lines alone can miss the most frequent error.
function sampleQuery(filter, environment, service, logger) {
    if (!/^[\w.$-]+$/.test(logger)) throw Error('Invalid observation');
    return serviceFilter(filter,environment,service)+' logger_name:="'+logger+'" | fields _time,level,logger_name,_msg | limit 1';
}

module.exports = {sampleQuery,filterOf,countQuery,linesQuery,breakdownQueries,worth,panelSignals};
