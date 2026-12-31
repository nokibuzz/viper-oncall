'use strict';

// First setup and a check of every connection. The check only reads and never prints a secret.
const {chmodSync, copyFileSync, constants, existsSync, mkdirSync, readFileSync, statSync, writeFileSync} = require('node:fs');
const {dirname, join, resolve} = require('node:path');
const {parseEnv} = require('node:util');
const {readConfig} = require('./sources.cjs');
const {findCommand,commands,withClient,tiers,runModel} = require('./analyze.cjs');
const {coordination} = require('./coordination.cjs');
const {connect} = require('./grafana.cjs');
const {sdkOf} = require('../sdk.cjs');
const {victoria} = require('../sources.cjs');
const {failureReason} = require('../kafka.cjs');
const {validate:validateSnyk} = require('./snyk.cjs');

const files = {'im.example.json':'im.private.json','sources.example.json':'sources.private.json','secrets.example.env':'secrets.env'};
const option = (args, name) => { const at = args.indexOf(name); if (at < 0) return undefined;
    if (!args[at+1] || args[at+1].startsWith('--')) throw Error('Missing value after '+name); return args[at+1]; };

// Existing files stay as they are, so running it again is safe.
async function initialise(args, defaultFile, print = console.log) {
    const from = resolve(option(args,'--from') ?? [join(__dirname,'config'),join(__dirname,'../config'),join(__dirname,'../../config')].find(existsSync));
    const chosen = option(args,'--ai') ?? (findCommand('claude') ? 'claude' : findCommand(commands.cursor) ? 'cursor' : 'claude');
    if (!['claude','cursor'].includes(chosen)) throw Error('Use --ai claude or --ai cursor');
    const target = dirname(defaultFile);
    mkdirSync(target,{recursive:true,mode:0o700});
    if (statSync(target).mode & 0o077) chmodSync(target,0o700);
    for (const [source,name] of Object.entries(files)) {
        const file = join(target,name);
        if (existsSync(file)) { print('kept     '+file); continue; }
        if (source === 'im.example.json') writeFileSync(file,JSON.stringify({...JSON.parse(readFileSync(join(from,source),'utf8')),ai:chosen},null,2)+'\n',{mode:0o600,flag:'wx'});
        else copyFileSync(join(from,source),file,constants.COPYFILE_EXCL);
        chmodSync(file,0o600);
        print('created  '+file);
    }
    print('\nNext: write your own tokens into '+join(target,'secrets.env')+' in a text editor. Then run the check.');
    return 0;
}

const values = (value, path = '') => value && typeof value === 'object' ?
    Object.entries(value).flatMap(([key,one]) => values(one,path ? path+'.'+key : key)) : [[path,value]];
const placeholder = value => typeof value === 'string' && /example\.(invalid|atlassian|com|org)|^\/absolute\/|<[^>]+>/.test(value);

// Parts that need a token of their own are left out until it is there. The rest works without them.
function usable(config, print = () => {}) {
    const next = {...config}, has = (file,...names) => {
        try { const env = parseEnv(readFileSync(file,'utf8')); return names.every(name => env[name]?.trim()); } catch { return false; } };
    if (next.jenkins && !has(next.jenkins.envFile,next.jenkins.userName,next.jenkins.tokenName)) { delete next.jenkins; print('Jenkins is off: its user or token is missing.'); }
    if (next.deploy && !has(next.deploy.envFile,next.deploy.tokenName)) { delete next.deploy; delete next.tickets; print('GitLab, tickets and deployed versions are off: the token is missing.'); }
    if (next.daily?.teams && !has(next.daily.teams.envFile,next.daily.teams.urlName)) {
        next.daily = {...next.daily}; delete next.daily.teams; print('Teams is off: the webhook address is missing.'); }
    if (next.snyk && !has(next.snyk.envFile,next.snyk.tokenName)) { delete next.snyk; print('Snyk is off: its token is missing.'); }
    return next;
}

async function check(args, defaultFile, print = console.log, get = fetch) {
    const file = resolve(option(args,'--config') ?? defaultFile);
    let bad = 0;
    const good = (name, text = 'ok') => print('✓ '+name+': '+text), skip = (name, text) => print('– '+name+': '+text);
    const wrong = (name, text) => { bad++; print('✗ '+name+': '+text); };
    const attempt = async (name, job) => { try { good(name,await job() ?? 'ok'); } catch (error) {
        const reason = failureReason(error);
        wrong(name,reason === 'unknown' ? error.message : /^(ENOTFOUND|ETIMEDOUT|ECONN\w+|EHOSTUNREACH|network|timeout)$/.test(reason) ? 'not reachable ('+reason+'). Is the VPN on?' :
            reason === 'HTTP 401' ? 'the token is missing or was refused (HTTP 401)' : reason); } };
    const read = async (url, headers) => { const response = await get(url,{headers:{accept:'application/json',...headers},redirect:'error',signal:AbortSignal.timeout(15000)});
        if (!response.ok) throw Error('HTTP '+response.status); return response.json(); };
    const [major,minor] = process.versions.node.split('.').map(Number);
    if (major > 22 || (major === 22 && minor >= 15)) good('Node',process.versions.node); else wrong('Node',process.versions.node+' is too old, 22.15 or newer is needed');
    let config, sources;
    try { config = withClient(readConfig(file)); sources = readConfig(config.sourcesFile); good('Configuration',file); }
    catch (error) { wrong('Configuration',error.code === 'ENOENT' ? 'a file is missing. Run --init first' : error.message); return 1; }
    const open = [...values(config),...values(sources)].filter(([,value]) => placeholder(value)).map(([path]) => path);
    if (open.length) wrong('Example values left',open.slice(0,12).join(', ')+(open.length > 12 ? ' and '+(open.length-12)+' more' : ''));
    const secrets = (path, names) => { let env = {}; try { env = parseEnv(readFileSync(path,'utf8')); } catch { /* reported as missing */ }
        return {env,missing:names.filter(name => ![name].flat().some(one => env[one]?.trim())).map(name => [name].flat()[0])}; };
    const part = async (name, path, names, job) => {
        const {env,missing} = secrets(path,names);
        if (missing.length) return wrong(name,'write '+missing.join(' and ')+' into '+path);
        await attempt(name,() => job(env));
    };
    const basic = (user, password) => ({authorization:'Basic '+Buffer.from(user+':'+password).toString('base64')});
    const {jira} = sources;
    await part('Jira',jira.envFile,[['ATLASSIAN_EMAIL','JIRA_EMAIL'],'JIRA_PAT'],async env => {
        const headers = basic(env.ATLASSIAN_EMAIL || env.JIRA_EMAIL,env.JIRA_PAT), {displayName} = await read(jira.origin+'/rest/api/3/myself',headers);
        const {name} = await read(jira.origin+'/rest/api/3/filter/'+jira.filterId,headers);
        return 'signed in as '+displayName+', filter "'+name+'"';
    });
    if (config.confluence?.parentId) await part('Confluence',jira.envFile,[['ATLASSIAN_EMAIL','JIRA_EMAIL'],'JIRA_PAT'],async env => {
        const {title} = await read(jira.origin+'/wiki/api/v2/pages/'+config.confluence.parentId,basic(env.ATLASSIAN_EMAIL || env.JIRA_EMAIL,env.JIRA_PAT));
        if (config.coordination === false) return 'page "'+title+'", without protection against double changes';
        const together = coordination({origin:jira.origin,parentId:config.confluence.parentId,...config.coordination},env,get);
        await together.refresh();
        const now = together.state();
        return 'page "'+title+'", '+(now ? now.name+' is making changes now' : 'nobody is making changes now');
    }); else skip('Confluence','not configured, so nothing prevents two people from making the same change');
    if (sources.victoria) await attempt('VictoriaLogs',async () => {
        const {env} = secrets(sources.victoria.envFile,[]);
        const {rows} = await victoria(sources.victoria,env,{},sdkOf(sources.sdkRoot));
        if (!rows.length) throw Object.assign(Error(),{reason:'connected, but no logs of team '+sources.victoria.team+' in the last 24 hours'});
        return rows.length+' services and environments in the last 24 hours';
    }); else skip('VictoriaLogs','not configured');
    for (const one of config.grafana ?? []) await part('Grafana '+one.name,one.envFile,[one.passwordName],async env => {
        const client = await connect({url:one.url,user:one.user,password:env[one.passwordName],sdk:sdkOf(sources.sdkRoot)});
        try { return (await client.listTools()).tools.length+' tools'; } finally { await client.close(); }
    });
    if (config.deploy) await part('GitLab',config.deploy.envFile,[config.deploy.tokenName],async env => {
        const headers = {'PRIVATE-TOKEN':env[config.deploy.tokenName]}, {username} = await read(new URL('api/v4/user',config.deploy.url).href,headers);
        const closed = (await Promise.all(Object.entries(config.deploy.projects).map(async ([name,project]) =>
            read(new URL('api/v4/projects/'+encodeURIComponent(project),config.deploy.url).href,headers).then(() => null,() => name)))).filter(Boolean);
        if (closed.length) throw Object.assign(Error(),{reason:'signed in as '+username+', but no access to the deployment project of '+closed.join(', ')});
        return 'signed in as '+username;
    }); else skip('GitLab','not configured');
    if (config.jenkins) await part('Jenkins',config.jenkins.envFile,[config.jenkins.userName,config.jenkins.tokenName],async env => {
        const {jobs} = await read(new URL(config.jenkins.folder+'/api/json?tree=jobs[name]',config.jenkins.url).href,basic(env[config.jenkins.userName],env[config.jenkins.tokenName]));
        return jobs.length+' jobs';
    }); else skip('Jenkins','not configured');
    if (config.snyk) { const {missing} = secrets(config.snyk.envFile,[config.snyk.tokenName]);
        if (missing.length) skip('Snyk','off. To use it write '+missing[0]+' into '+config.snyk.envFile);
        else await part('Snyk',config.snyk.envFile,[config.snyk.tokenName],async env => {
            const {data} = await read(new URL('/rest/orgs/'+validateSnyk(config.snyk).org+'?version=2024-10-15',config.snyk.url).href,{authorization:'token '+env[config.snyk.tokenName].trim()});
            return 'organization "'+data.attributes.name+'", read only';
        }); } else skip('Snyk','not configured');
    if (config.daily?.teams) { const {missing} = secrets(config.daily.teams.envFile,[config.daily.teams.urlName]);
        if (missing.length) skip('Teams','off. To send messages write '+missing[0]+' into '+config.daily.teams.envFile); else good('Teams','address is set. No message was sent'); }
    for (const [name,path] of [['Local repositories',config.fixes?.repositories],['Java for tests',config.fixes?.javaHome]]) if (path) {
        if (existsSync(path)) good(name,path); else wrong(name,path+' does not exist. Change it in '+file); }
    const levels = config.analysis ? tiers(config.analysis) : [];
    if (!levels.length) skip('AI','analysis is not configured');
    for (const cli of new Set(levels.map(tier => tier.cli ?? 'claude'))) {
        if (!findCommand(commands[cli] ?? cli)) { wrong('AI '+cli,(commands[cli] ?? cli)+' is not installed or not in PATH'); continue; }
        if (!args.includes('--ai-call')) { skip('AI '+cli,'installed. Add --ai-call to test the sign-in with one short question'); continue; }
        await attempt('AI '+cli,async () => {
            const {result} = await runModel(levels.find(tier => (tier.cli ?? 'claude') === cli),'You check a connection.','Set ready to true.',undefined,
                {type:'object',additionalProperties:false,required:['ready'],properties:{ready:{type:'boolean'}}});
            if (result.ready !== true) throw Object.assign(Error(),{reason:'unexpected answer'});
            return 'answered';
        });
    }
    print(bad ? '\n'+bad+' to solve.' : '\nReady.');
    return bad ? 1 : 0;
}

module.exports = {initialise,check,usable};
