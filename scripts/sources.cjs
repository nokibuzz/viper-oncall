'use strict';

const {readFileSync, statSync} = require('node:fs');
const {sdkOf} = require('./sdk.cjs');
const {parseEnv} = require('node:util');

function check(valid) {
    if (!valid) throw new Error('Invalid source configuration, request or response');
}

const dimensions = {environment:'environment', service:'service_name'};
const maxRows = 200;

function logRequest(team, filters, end = new Date()) {
    const labels = {team};
    for (const [key, value] of Object.entries(filters)) {
        check(Object.hasOwn(dimensions,key));
        labels[dimensions[key]] = value;
    }
    const selector = Object.entries(labels).map(([field,value]) => {
        check(typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value));
        return field+'="'+value+'"';
    }).join(',');
    const query = '{'+selector+'} | stats by (environment, service_name) count() as events'
        +' | sort by (events desc) | limit '+(maxRows+1);
    return {start:new Date(end.getTime()-86400000).toISOString(), end:end.toISOString(),
        query, limit:maxRows+1};
}

function parseRows(result) {
    // The gateway answers a missing or wrong token inside a normal reply.
    const refused = result.isError && /\b(401|403)\b/.exec(result.content?.[0]?.text ?? '');
    if (refused) throw new Error('HTTP '+refused[1]);
    check(!result.isError && result.content.length > 0);
    return result.content.flatMap(item => {
        check(item.type === 'text' && typeof item.text === 'string');
        return item.text.split('\n').filter(line => line.trim()).map(line => {
            const row = JSON.parse(line);
            const events = Number(row.events);
            check(/^\d+$/.test(row.events) && Number.isSafeInteger(events));
            check(typeof row.environment === 'string' && typeof row.service_name === 'string');
            return {environment:row.environment,service:row.service_name,events};
        });
    });
}

async function victoria(config, env, filters, sdk, kafka, window) {
    const {Client} = sdk('@modelcontextprotocol/sdk/client/index.js');
    const {StreamableHTTPClientTransport} = sdk('@modelcontextprotocol/sdk/client/streamableHttp.js');
    const url = new URL(config.endpoint);
    check(url.protocol === 'https:' && url.pathname === '/mcp' && !url.search && !url.hash && !url.username && !url.password);
    const token = env.ONCALL_VICTORIALOGS_TOKEN;
    // Some gateways are open inside the company network. A token is sent only when there is one.
    check(!token || !/\s/.test(token));
    const transport = new StreamableHTTPClientTransport(url, {
        requestInit:{headers:token ? {Authorization:'Bearer '+token} : {}},
        fetch:(input, init) => {
            check(new URL(input instanceof Request ? input.url : input).href === url.href);
            return fetch(input,{...init,redirect:'error'});
        }
    });
    const client = new Client({name:'oncall-sources',version:'1.0.0'},{capabilities:{}});
    try {
        await client.connect(transport,{timeout:10000});
        if (typeof kafka === 'function') return await kafka(client);
        if (kafka) return await require('./kafka.cjs').review(client,config,filters,window);
        const args = logRequest(config.team,filters);
        const result = await client.callTool({name:'query',arguments:args},undefined,{timeout:40000});
        const rows = parseRows(result);
        return {start:args.start,end:args.end,team:config.team,filters,
            truncated:rows.length>maxRows,rows:rows.slice(0,maxRows)};
    } finally {
        await client.close();
    }
}

async function dashboard(config, env, get = fetch) {
    const {origin,dashboard:id} = config;
    check(/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(origin) && /^\d+$/.test(id));
    const email = env.ATLASSIAN_EMAIL || env.JIRA_EMAIL;
    check(email && env.JIRA_PAT);
    const headers = {Accept:'application/json',
        Authorization:'Basic '+Buffer.from(email+':'+env.JIRA_PAT).toString('base64')};
    async function read(suffix) {
        const response = await get(origin+'/rest/api/3/dashboard/'+id+suffix,
            {method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(15000)});
        check(response.ok);
        return response.json();
    }
    const board = await read('');
    check(String(board.id) === id);
    const {gadgets} = await read('/gadget');
    check(Array.isArray(gadgets));
    return {id,name:board.name,gadgets:gadgets.map(({id,title,position}) => ({id,title,position}))};
}

async function main([file, source, mode]) {
    check(['jira','victoria'].includes(source) && (!mode || mode === '--stdio' || (source==='victoria' && mode==='--kafka')));
    const stat = statSync(file);
    check(stat.uid === process.getuid() && (stat.mode & 0o777) === 0o600);
    const settings = JSON.parse(readFileSync(file,'utf8'));
    const config = settings[source];
    const sdk = sdkOf(settings.sdkRoot);
    const logs = source === 'victoria';
    const tool = {
        name:logs ? 'log_counts_24h' : 'read_dashboard',
        description:logs ? 'Count team events over the last 24 hours by environment and service. Optional exact filters. No message bodies.'
            : 'Read the configured Jira dashboard and its gadget metadata.',
        inputSchema:{type:'object',additionalProperties:false,properties:logs ?
            {environment:{type:'string'},service:{type:'string'}} : {}},
        annotations:{readOnlyHint:true,destructiveHint:false}
    };
    const tools = [tool];
    if (logs && config.kafkaEnvironments) tools.push({
        name:'kafka_listener_errors_7d',
        description:'Read up to 50 Kafka processing and shutdown signals per configured environment over seven days. Categories describe evidence only. No matches do not establish health.',
        inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:tool.annotations
    });
    async function run(args, kafka=false) {
        const env = parseEnv(readFileSync(config.envFile,'utf8'));
        if (logs) return victoria(config,env,args,sdk,kafka);
        check(Object.keys(args).length === 0);
        return dashboard(config,env);
    }
    if (mode!=='--stdio') {
        console.log(JSON.stringify(await run({},mode==='--kafka'),null,2));
        return;
    }
    const {Server} = sdk('@modelcontextprotocol/sdk/server/index.js');
    const {StdioServerTransport} = sdk('@modelcontextprotocol/sdk/server/stdio.js');
    const {ListToolsRequestSchema, CallToolRequestSchema} = sdk('@modelcontextprotocol/sdk/types.js');
    const server = new Server({name:'oncall-'+source,version:'1.0.0'},{capabilities:{tools:{}}});
    server.setRequestHandler(ListToolsRequestSchema, async () => ({tools}));
    server.setRequestHandler(CallToolRequestSchema, async ({params}) => {
        try {
            check(tools.some(t=>t.name===params.name));
            const result=await run(params.arguments || {},params.name==='kafka_listener_errors_7d');
            return {content:[{type:'text',text:JSON.stringify(result)}]};
        } catch {
            return {isError:true,content:[{type:'text',text:'Read failed. Check input, network and source access.'}]};
        }
    });
    await server.connect(new StdioServerTransport());
}

module.exports = {logRequest,parseRows,dashboard,victoria};
if (require.main === module) main(process.argv.slice(2)).catch(() => {
    console.error('Read failed. Check private configuration, credentials, SDK and source access.');
    process.exitCode = 2;
});
