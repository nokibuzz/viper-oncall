'use strict';

const {readFileSync, statSync} = require('node:fs');
const {parseEnv} = require('node:util');
const {homedir} = require('node:os');
const {join} = require('node:path');
const {sdkOf} = require('../sdk.cjs');
const {victoria} = require('../sources.cjs');
const {failureReason} = require('../kafka.cjs');
const {groupsOf} = require('./environments.cjs');
const {store} = require('./knowledge.cjs');
const {grafana,connect} = require('./grafana.cjs');

const timestamp = value => {
    const time = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(time)) throw Error('Invalid source timestamp');
    return time;
};

function readPrivate(file) {
    const stat = statSync(file);
    if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid())
        throw Error('Expected owner-only file (mode 600)');
    return JSON.parse(readFileSync(file, 'utf8'));
}
// "~/" at the start of a value means the home directory, so one configuration fits every computer.
const atHome = value => typeof value === 'string' ? value.startsWith('~/') ? join(homedir(),value.slice(2)) : value :
    Array.isArray(value) ? value.map(atHome) : value && typeof value === 'object' ?
        Object.fromEntries(Object.entries(value).map(([key,one]) => [key,atHome(one)])) : value;
const readConfig = file => atHome(readPrivate(file));

function client(config, env, get) {
    const origin = config.origin;
    const email = env.ATLASSIAN_EMAIL || env.JIRA_EMAIL;
    if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(origin) || !email || !env.JIRA_PAT)
        throw Error('Invalid Jira configuration');
    const headers = {authorization: 'Basic ' + Buffer.from(email + ':' + env.JIRA_PAT).toString('base64'),
        accept: 'application/json', 'content-type': 'application/json'};
    return async (path, body) => {
        const response = await get(origin + '/rest/api/3' + path, {headers, redirect: 'error',
            signal: AbortSignal.timeout(12000), method: body ? 'POST' : 'GET', body: body && JSON.stringify(body)});
        if (!response.ok) throw Error('Jira HTTP ' + response.status);
        return response.json();
    };
}

async function enteredStatus(issue, read) {
    let offset = 0;
    for (let page = 0; page < 4; page++) {
        const data = await read('/issue/' + issue.key + '/changelog?startAt=' + offset + '&maxResults=100');
        if (!Array.isArray(data.values) || !Number.isSafeInteger(data.total) || !Number.isSafeInteger(data.startAt)
                || data.startAt !== offset || data.startAt + data.values.length > data.total
                || (data.values.length === 0 && data.total > offset)) throw Error('Invalid Jira changelog');
        const end = data.startAt + data.values.length;
        if (page === 0 && end < data.total) {
            offset = Math.max(end, data.total - data.values.length);
            continue;
        }
        if (page === 1 && end < data.total) throw Error('Changelog changed during read');
        const change = data.values.slice().reverse().flatMap(entry =>
            (entry.items || []).filter(item => item.field === 'status').map(item => ({item, at: entry.created})))[0];
        if (change) {
            if (change.item.to && change.item.to !== issue.statusId) throw Error('Status changed during read');
            return timestamp(change.at);
        }
        if (offset === 0) return issue.created;
        offset = Math.max(0, offset - 100);
    }
    throw Error('Incomplete Jira changelog');
}

async function jiraBoard(config, env, {now, since, waitingStatuses = [], staleDays}, get = fetch) {
    if (!/^\d+$/.test(config.filterId)) throw Error('Set the confirmed incident-board filter ID');
    const read = client(config, env, get);
    const issues = new Map(), tokens = new Set();
    const fields = ['summary', 'status', 'assignee', 'priority', 'created', 'updated', 'components', 'reporter'];
    let token, partial = false;
    for (let page = 0; page < 5; page++) {
        // Include newly resolved issues in the morning slice only if the saved filter includes them.
        const data = await read('/search/jql', {jql: 'filter = ' + config.filterId + ' ORDER BY updated DESC',
            fields, maxResults: 50, ...(token ? {nextPageToken: token} : {})});
        if (!Array.isArray(data.issues)) throw Error('Invalid Jira issues list');
        for (const {key, fields: f} of data.issues) {
            if (!/^[A-Z][A-Z_0-9]*-\d+$/.test(key) || !f?.status?.name || !Object.hasOwn(f,'assignee'))
                throw Error('Invalid Jira issue');
            issues.set(key, {key, title: f.summary, status: f.status.name, statusId: f.status.id,
                closed: f.status.statusCategory?.key === 'done', assigned: f.assignee !== null,
                owner: f.assignee?.displayName, severity: f.priority?.name || 'Unknown', component: f.components?.[0]?.name, reporter: f.reporter?.displayName,
                created: timestamp(f.created), updated: timestamp(f.updated), link: config.origin + '/browse/' + key});
        }
        token = data.nextPageToken;
        if (data.isLast === false && !token) throw Error('Incomplete Jira pagination');
        if (!token) break;
        if (typeof token !== 'string' || tokens.has(token)) throw Error('Invalid Jira pagination');
        tokens.add(token);
        partial = page === 4;
    }
    const candidates = [...issues.values()].filter(i => !i.closed && !waitingStatuses.includes(i.status.toLowerCase())
        && now - i.created > staleDays * 86400000);
    if (candidates.length > 30) partial = true;
    for (let i = 0; i < Math.min(candidates.length,30); i += 5) {
        const batch = await Promise.allSettled(candidates.slice(i,i+5).map(issue => enteredStatus(issue, read)));
        batch.forEach((result, index) => {
            if (result.status === 'fulfilled') candidates[i+index].statusSince = result.value;
            else partial = true;
        });
    }
    return {issues:[...issues.values()], partial, since};
}

async function confluenceIndex(config, env, get = fetch) {
    const {origin, parentId} = config;
    const email = env.ATLASSIAN_EMAIL || env.JIRA_EMAIL;
    if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(origin) || !/^\d+$/.test(parentId) ||
        !email || !env.JIRA_PAT) throw Error('Invalid Confluence configuration');
    const headers = {authorization:'Basic '+Buffer.from(email+':'+env.JIRA_PAT).toString('base64'),
        accept:'application/json'};
    async function read(path) {
        const response = await get(origin + '/wiki/api/v2' + path,
            {headers,redirect:'error',signal:AbortSignal.timeout(12000)});
        if (!response.ok) throw Error('Confluence HTTP '+response.status);
        return response.json();
    }
    const [parent, children] = await Promise.all([
        read('/pages/'+parentId), read('/pages/'+parentId+'/children?limit=25')
    ]);
    if (String(parent.id)!==parentId || typeof parent.title!=='string' || !Array.isArray(children.results))
        throw Error('Invalid Confluence page or child list');
    const pageLink = id => origin+'/wiki/pages/viewpage.action?pageId='+id;
    const links = [{title:parent.title,url:pageLink(parentId)}, ...children.results.flatMap(child =>
        /^\d+$/.test(child.id) && child.status==='current' && typeof child.title==='string' ?
            [{title:child.title,url:pageLink(child.id)}] : [])];
    return {links,partial:Boolean(children._links?.next)};
}

function confluence(settings) {
    const {jira} = readConfig(settings.sourcesFile);
    return {config:{origin:jira.origin,parentId:settings.confluence.parentId,title:settings.confluence.knowledgeTitle},
        env:parseEnv(readFileSync(jira.envFile,'utf8'))};
}
function knowledgeStore(settings, title) {
    const {config,env} = confluence(settings);
    return store(title ? {...config,title,single:true} : config,env);
}

// Runs count queries over one connection, four at a time. A failed one is tried once more.
async function countLogs(config, sdk, jobs) {
    const replies = [];
    const one = async (client,{query,start,end}) => {
        const reply = await client.callTool({name:'query',arguments:{query,limit:500,
            start:new Date(start).toISOString(),end:new Date(end).toISOString()}},undefined,{timeout:30000});
        if (reply.isError) throw Error('Read failed');
        return {rows:reply.content.flatMap(item => item.text.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)))};
    };
    try {
        await victoria(config,parseEnv(readFileSync(config.envFile,'utf8')),{},sdk,async client => {
            for (let i = 0; i < jobs.length; i += 4) replies.push(...await Promise.all(jobs.slice(i,i+4).map(job =>
                one(client,job).catch(() => one(client,job)).catch(error => ({failed:failureReason(error)})))));
        });
    } catch (error) {
        while (replies.length < jobs.length) replies.push({failed:failureReason(error)});
    }
    return replies;
}

// Errors, retries and lines of the changed classes from one component on one environment.
function logReader(settings, component, environment, classes) {
    if (![component,environment,...classes].every(value => /^[\w.-]+$/.test(value))) throw Error('Invalid observation');
    const {sdkRoot,victoria:logs} = readConfig(settings.sourcesFile), names = classes.join('|');
    const query = '{team="'+logs.team+'",environment="'+environment+'"} service_name:="'+component+'" (level:~"(?i)^(warn|error|fatal)$"'+
        (names ? ' or _msg:~"'+names+'" or logger_name:~"('+names+')$"' : '')+
        ') | fields _time,level,logger_name,_msg | sort by (_time) desc | limit 400';
    return async (start,end) => {
        const [reply] = await countLogs(logs,sdkOf(sdkRoot),[{query,start,end}]);
        if (reply.failed) throw Error('Read failed');
        return reply.rows.reverse();
    };
}

// Names of the pods that wrote logs in this time.
async function podNames(settings, component, environment, start, end) {
    if (![component,environment].every(value => /^[\w.-]+$/.test(value))) throw Error('Invalid observation');
    const {sdkRoot,victoria:logs} = readConfig(settings.sourcesFile);
    const query = '{team="'+logs.team+'",environment="'+environment+'"} service_name:="'+component+'" | stats by (pod_name) count() hits';
    const [reply] = await countLogs(logs,sdkOf(sdkRoot),[{query,start,end}]);
    if (reply.failed) throw Error('Read failed');
    return reply.rows.map(row => row.pod_name).filter(Boolean);
}

function liveSources(settings) {
    const sources = {
        'Incident Board': range => {
            const config = readConfig(settings.sourcesFile).jira;
            return jiraBoard(config, parseEnv(readFileSync(config.envFile,'utf8')), {...settings,...range});
        },
        'VictoriaLogs': async ({now,since,sinceFor}) => {
            const sources = readConfig(settings.sourcesFile);
            const config = sources.victoria;
            const sdk = sdkOf(sources.sdkRoot);
            const env = parseEnv(readFileSync(config.envFile,'utf8'));
            const result = await victoria(config,env,{},sdk,true,
                {start:new Date(since),startFor:scope => new Date(sinceFor(scope)),end:new Date(now)});
            return {reports:result, partial:result.some(r => r.truncated || r.failed)};
        },
    };
    // Log messages are then read only for an analysis. Grafana panels supply the signals.
    if (settings.scanLogs === false || !readConfig(settings.sourcesFile).victoria) delete sources.VictoriaLogs;
    if (settings.grafana?.length) sources.Grafana = ({now}) => {
        const {sdkRoot,victoria:logs} = readConfig(settings.sourcesFile);
        const sdk = sdkOf(sdkRoot);
        return grafana(settings.grafana, ({url,user,envFile,passwordName}) =>
            connect({url,user,sdk,password:parseEnv(readFileSync(envFile,'utf8'))[passwordName]}),
        {groups:groupsOf(settings),now,count:jobs => countLogs(logs,sdk,jobs)});
    };
    if (settings.confluence?.parentId) sources.Confluence = async () => {
        const index = await confluenceIndex(confluence(settings).config, confluence(settings).env);
        const entries = await knowledgeStore(settings).read();
        // Playbook pages explain how tickets from one reporter are solved.
        for (const {reporter,title} of settings.playbooks ?? [])
            entries.push(...(await knowledgeStore(settings,title).read()).map(entry => ({...entry,reporter})));
        return {...index,entries};
    };
    return sources;
}

module.exports = {readPrivate, readConfig, atHome, jiraBoard, liveSources, confluenceIndex, knowledgeStore, logReader, podNames};
