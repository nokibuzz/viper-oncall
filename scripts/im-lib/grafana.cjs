'use strict';

// Read-only signals from Grafana MCP gateways: firing alert rules, rules that cannot be evaluated,
// Prometheus checks that must return nothing and counts for the log panels of a dashboard.
const {failureReason} = require('../kafka.cjs');
const {panelSignals} = require('./panels.cjs');

const clip = (value,length=300) => String(value ?? '').replace(/\s+/g,' ').trim().slice(0,length);

async function connect({url,user,password,sdk},get = fetch) {
    const base = new URL(url);
    if (base.protocol !== 'https:' || base.username || base.password || base.search || !user || !password)
        throw Error('Invalid Grafana configuration');
    const response = await get(base.origin+'/auth/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
        headers:{authorization:'Basic '+Buffer.from(user+':'+password).toString('base64')}});
    if (!response.ok) throw Error('Grafana HTTP '+response.status);
    const {token} = await response.json();
    if (!token) throw Error('Invalid Grafana token reply');
    const {Client} = sdk('@modelcontextprotocol/sdk/client/index.js');
    const {StreamableHTTPClientTransport} = sdk('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const endpoint = new URL('/mcp',base.origin);
    const client = new Client({name:'oncall-sources',version:'1.0.0'},{capabilities:{}});
    await client.connect(new StreamableHTTPClientTransport(endpoint,{
        requestInit:{headers:{authorization:'Bearer '+token}},
        fetch:(input,init) => {
            if (new URL(input instanceof Request ? input.url : input).origin !== endpoint.origin)
                throw Error('Invalid Grafana redirect');
            return fetch(input,{...init,redirect:'error'});
        }
    }),{timeout:20000});
    return client;
}

// Only read tools are called, and the rule tool only with its list and get operations.
async function call(client,name,args) {
    const reply = await client.callTool({name,arguments:args},undefined,{timeout:45000});
    if (reply.isError) throw Error('Read failed');
    return JSON.parse(reply.content.map(item => item.text ?? '').join(''));
}

// "failed to execute query [A]: Get \"http://host/...\": dial tcp ...: i/o timeout" ends with the cause.
const shortError = value => clip(String(value ?? '').replace(/https?:\/\/\S+/g,'<url>').replace(/^\[[\w.]+\]\s*/,''),220);

// Kafka clients per environment and service, split into running and stopped. The query returns one row per state.
async function clientStates(client,{datasource,expr,component,environment,state = 'state',running},now) {
    const {data} = await call(client,'query_prometheus',{datasourceUid:datasource,expr,queryType:'instant',startTime:'now',endTime:'now'});
    if (!Array.isArray(data)) throw Error('Unexpected response');
    const found = new Map();
    for (const {metric = {},value} of data) {
        const key = metric[environment]+'/'+metric[component], amount = Number(value?.[1]);
        if (!metric[environment] || !metric[component] || metric[state] === undefined || !Number.isSafeInteger(amount) || amount < 1)
            throw Error('Unexpected response');
        if (!found.has(key)) found.set(key,{running:0,stopped:0,at:now});
        found.get(key)[metric[state] === String(running) ? 'running' : 'stopped'] += amount;
    }
    return found;
}

async function instance(config, client, {groups,count,now}) {
    const {name,environment,webUrl,alertFolder,dashboard,checks=[],panels=[]} = config;
    const link = path => webUrl ? new URL(path,webUrl).href : undefined;
    const signals = [], gaps = [];
    const reply = await call(client,'alerting_manage_rules',{operation:'list',rule_limit:200,
        ...(alertFolder && {search_folder:alertFolder})});
    const rules = Array.isArray(reply) ? reply : reply.rules;
    if (!Array.isArray(rules)) throw Error('Unexpected response');
    // The list has no reason or data source, so rules that need attention are read one by one.
    const details = new Map(), wanted = rules.filter(rule => rule.health === 'error' || rule.state === 'firing').slice(0,60);
    for (let i = 0; i < wanted.length; i += 5) await Promise.all(wanted.slice(i,i+5).map(async rule => {
        try { details.set(rule.uid,await call(client,'alerting_manage_rules',{operation:'get',rule_uid:rule.uid})); }
        catch { /* the list entry is still shown */ }
    }));
    // A rule that names a test environment is not urgent, even on the production Grafana.
    const environmentOf = rule => {
        const own = String(rule.labels?.environment ?? '').toLowerCase();
        return own && !own.startsWith('prod') ? own : environment;
    };
    for (const rule of rules.filter(rule => rule.state === 'firing' && rule.health !== 'error')) {
        const labels = rule.labels ?? {}, notes = rule.annotations ?? {};
        const alerts = (details.get(rule.uid)?.alerts ?? []).filter(alert => /alerting|firing/i.test(alert.state));
        const about = [...new Set(alerts.flatMap(alert => Object.entries(alert.labels ?? {})
            .filter(([key]) => !['alertname','grafana_folder','rule_uid'].includes(key) && labels[key] === undefined)
            .map(([key,value]) => key+' '+value)))].slice(0,10);
        const words = [notes.summary,notes.description,notes.message].filter(Boolean).join(' ');
        const runbook = notes.runbook_url ?? /https:\/\/\S+/.exec(words)?.[0];
        signals.push({id:name+'/'+rule.uid, revision:['firing'], problem:'Alert · '+clip(rule.title,160),
            environment:environmentOf(rule), component:labels.service ?? labels.application,
            severity:labels.priority ?? labels.severity ?? 'Unknown',
            reason:'Alert firing'+(alerts[0]?.activeAt ? ' since '+alerts[0].activeAt.slice(0,16).replace('T',' ')+' UTC' : ''),
            action:'Inform the IM. Open the alert and check its panel.', runbook,
            origin:'Grafana '+name+' · alert rule',
            evidence:[clip(words,500),...about].filter(Boolean), link:link('/alerting/grafana/'+rule.uid+'/view')});
    }
    // Rules that fail on the same data source are one problem.
    const broken = new Map();
    for (const rule of rules.filter(rule => rule.health === 'error')) {
        const detail = details.get(rule.uid);
        const source = (detail?.data ?? []).map(query => query.datasourceUid).find(uid => /^\w[\w-]*$/.test(uid)) ?? 'unknown';
        const key = source+'/'+environmentOf(rule);
        if (!broken.has(key)) broken.set(key,{source,environment:environmentOf(rule),error:shortError(detail?.last_error),titles:[]});
        broken.get(key).titles.push(clip(rule.title,120));
    }
    for (const [key,{source,environment:where,error,titles}] of broken) {
        let label = source;
        try { label = (await call(client,'get_datasource',{uid:source})).name ?? source; } catch { /* the uid is enough */ }
        signals.push({id:name+'/broken/'+key, revision:['broken'], environment:where, severity:'Unknown',
            problem:'Monitoring gap · '+titles.length+' alert rule'+(titles.length === 1 ? '' : 's')+' cannot read "'+clip(label,60)+'"',
            reason:'These alerts would not warn', origin:'Grafana '+name+' · alert rule health',
            action:'Ask the owner of the data source to check it. Until then these alerts protect nothing.',
            evidence:[error,...titles.slice(0,25)].filter(Boolean), link:link('/alerting/list')});
    }
    for (const check of checks) {
        const id = name+'/check/'+check.title;
        try {
            const {data} = await call(client,'query_prometheus',{datasourceUid:check.datasource,expr:check.expr,
                queryType:'instant',startTime:'now',endTime:'now'});
            if (!Array.isArray(data)) throw Error('Unexpected response');
            if (!data.length) continue;
            const series = data.map(row => Object.values(row.metric ?? {}).join(' ')).sort();
            signals.push({id, revision:series, problem:'Check · '+clip(check.title,160), environment,
                severity:'High', reason:series.length+' found now', action:check.action ?? 'Inform the IM. Check the listed items.',
                origin:'Grafana '+name+' · Prometheus check', evidence:series.slice(0,20).map(value => clip(value,160)),
                link:check.dashboard ? link('/d/'+encodeURIComponent(check.dashboard)) : undefined});
        } catch (error) { gaps.push({prefix:id,environment,text:name+' check "'+check.title+'": '+failureReason(error)}); }
    }
    if (panels.length) try {
        const definitions = await call(client,'get_dashboard_panel_queries',{uid:dashboard});
        const members = groups.flatMap(group => group.members);
        const clients = new Map();
        for (const panel of panels.filter(one => one.clients)) {
            try { clients.set(panel,await clientStates(client,panel.clients,now)); }
            catch (error) { gaps.push({prefix:name+'/clients/',environment,text:name+' client states: '+failureReason(error)}); }
        }
        const read = await panelSignals({name,environment,panels,clients,link:where => link('/d/'+encodeURIComponent(dashboard)+
            '?from=now-24h&to=now&var-environment='+encodeURIComponent(members.filter(member =>
            member.split('.')[0] === where.split('.')[0]).join('|')))},definitions,groups,count,now);
        signals.push(...read.signals);
        gaps.push(...read.gaps);
    } catch (error) { gaps.push({prefix:name+'/panel/',environment,text:name+' panels: '+failureReason(error)}); }
    return {signals,gaps,links:dashboard && webUrl ?
        [{title:name+' dashboard',url:link('/d/'+encodeURIComponent(dashboard))}] : []};
}

async function grafana(instances, open, {groups=[],count,now=Date.now()} = {}) {
    const results = await Promise.allSettled(instances.map(async config => {
        const client = await open(config);
        try { return await instance(config,client,{groups,count,now}); }
        finally { await client.close(); }
    }));
    if (results.every(result => result.status === 'rejected')) throw results[0].reason;
    const read = results.map((result,i) => result.status === 'fulfilled' ? result.value : {signals:[],links:[],
        gaps:[{prefix:instances[i].name+'/',environment:instances[i].environment,
            text:instances[i].name+': '+failureReason(result.reason)}]});
    const gaps = read.flatMap(one => one.gaps);
    return {signals:read.flatMap(one => one.signals), links:read.flatMap(one => one.links), gaps, partial:gaps.length > 0};
}

module.exports = {grafana,connect};
