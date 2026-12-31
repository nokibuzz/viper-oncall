'use strict';

const {createServer} = require('node:http');
const {join, dirname, resolve} = require('node:path');
const {homedir} = require('node:os');
const {existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, writeFileSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {parseEnv} = require('node:util');
const {acknowledge, see, dismiss, visible, tone, eye, due, environmentLines, makeState, review, shouldBeep, lookup,solution,handlings,snoozeUntil,ignored,unreadAgain,restore,recover,hiddenTickets} = require('./im-lib/review.cjs');
const {liveSources,readPrivate,readConfig,knowledgeStore,logReader,podNames} = require('./im-lib/sources.cjs');
const {demoSources,demoAnalysis,demoSnyk} = require('./im-lib/demo.cjs');
const {snykChecks,describe} = require('./im-lib/snyk.cjs');
const {analyze,problemKey,related,seenIn,findCommand,commands,withClient,tiers,liveEvidence} = require('./im-lib/analyze.cjs');
const {confirmed,resolved,draft:draftStatus} = require('./im-lib/knowledge.cjs');
const {trackResolved,withHistory,resolvedText,history} = require('./im-lib/resolved.cjs');
const {groupsOf,groupIndex,place,sitesOf,validate} = require('./im-lib/environments.cjs');
const {deployments} = require('./im-lib/deployed.cjs');
const {records,ticketing,watch,report} = require('./im-lib/work.cjs');
const {delivery} = require('./im-lib/delivery.cjs');
const {proposeFix,savedFixes,fixable} = require('./im-lib/fix.cjs');
const {failureReason} = require('./kafka.cjs');
const {migrate} = require('./im-lib/migrate.cjs');
const {dailyDesk} = require('./im-lib/daily.cjs');
const {dailySource,demoDaily,validate:validateDaily} = require('./im-lib/daily-source.cjs');
const {planningSource,planningDesk,demoPlanning,validate:validatePlanning} = require('./im-lib/planning.cjs');
const {groomingSource,groomingDesk,demoGrooming,validate:validateGrooming} = require('./im-lib/grooming.cjs');
const {teamsChannel} = require('./im-lib/teams.cjs');
const {coordination} = require('./im-lib/coordination.cjs');
const {initialise,check,usable} = require('./im-lib/setup.cjs');

const demo = process.argv[2] === '--demo';
const live = process.argv[2] === '--live';
const defaultFile = join(homedir(),'.config','oncall-copilot','im.private.json');
// The packaged application has its pages next to the program.
const pages = [join(__dirname,'pages'),join(__dirname,'../src/main/resources/im')].find(existsSync);
const assets = new Map([
    ['/viper.png', ['viper.png','image/png']],
    ['/', ['index.html','text/html']], ['/im.js',['im.js','text/javascript']], ['/im.css',['im.css','text/css']], ['/icon.svg',['icon.svg','image/svg+xml']],
    ['/daily',['daily.html','text/html']], ['/daily.js',['daily.js','text/javascript']], ['/ceremony.css',['ceremony.css','text/css']],
    ['/grooming',['grooming.html','text/html']], ['/grooming.js',['grooming.js','text/javascript']],
    ['/planning',['planning.html','text/html']], ['/planning.js',['planning.js','text/javascript']], ['/common.js',['common.js','text/javascript']],
    ...['urgent','prod','unknown','closed'].map(name=>['/icon-'+name+'.svg',['icon-'+name+'.svg','image/svg+xml']])
].map(([url,[file,type]])=>[url,{data:readFileSync(join(pages,file)),type}]));

function run() {
    if ((!demo && !live) || process.argv.length > (live?4:3))
        throw Error('Usage: scripts/im --demo | --live [private-config.json] | --init [--from folder] [--ai claude|cursor] | --check [--ai-call]');
    const config = demo ? {timeZone:Intl.DateTimeFormat().resolvedOptions().timeZone,
        staleDays:5,waitingStatuses:['pending confirmation','pending rfc','pending 3rd party'],criticalPriorities:['highest'],
        environments:[{name:'PROD',members:['prod.west']},{name:'NON-PROD',members:['test.west','stage.west']}]} :
        usable(withClient(readConfig(resolve(process.argv[3] || defaultFile))),text=>console.log(text));
    validate(config.environments);
    if (live) {
        const {jira} = readConfig(config.sourcesFile);
        let env = {};
        try { env = parseEnv(readFileSync(jira.envFile,'utf8')); } catch { /* the same message */ }
        if (!(env.ATLASSIAN_EMAIL || env.JIRA_EMAIL) || !env.JIRA_PAT) throw Error('Write your ATLASSIAN_EMAIL and JIRA_PAT into '+jira.envFile+' first.');
    }
    config.workStart ??= '09:00';
    config.workEnd ??= '17:00';
    config.pausedSources ??= [];
    if (!Array.isArray(config.pausedSources) || config.pausedSources.some(s=>typeof s!=='string' || !s.trim()))
        throw Error('Invalid paused sources');
    // staleStatuses is the earlier name of waitingStatuses.
    config.waitingStatuses ??= config.staleStatuses;
    for (const field of ['waitingStatuses','criticalPriorities']) {
        if (!Array.isArray(config[field]) || config[field].some(s=>typeof s!=='string')) throw Error('Invalid IM configuration');
        config[field]=config[field].map(s=>s.trim().toLowerCase());
    }
    Intl.DateTimeFormat('en',{timeZone:config.timeZone});
    if (typeof config.timeZone!=='string' || !Number.isSafeInteger(config.staleDays) || config.staleDays<1 ||
        [config.workStart,config.workEnd].some(s=>!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) || config.workStart>=config.workEnd)
        throw Error('Invalid time zone, working hours or stale age');
    const port = demo ? 0 : config.port ?? 8742;
    if (!demo && (!Number.isInteger(port) || port < 1024 || port > 65535)) throw Error('Invalid port');
    const stateFile = demo ? join(mkdtempSync(join(tmpdir(),'im-demo-')),'state.json') :
        resolve(config.stateFile || join(dirname(resolve(process.argv[3] || defaultFile)),'im-state.private.json'));
    mkdirSync(dirname(stateFile),{recursive:true,mode:0o700});
    const dir = statSync(dirname(stateFile));
    if ((dir.mode & 0o077)!==0 || dir.uid!==process.getuid()) throw Error('State directory must be private');
    let state;
    try {
        state = migrate(readPrivate(stateFile));
        if (state.version!==2) throw Error('Unsupported IM state version');
    } catch (error) {
        if (error.code!=='ENOENT') throw error;
        state=makeState();
    }
    state.dismissed ??= {};
    state.analyses ??= {};
    state.knowledge ??= [];
    state.handling ??= {};
    state.saved ??= {};
    state.releases ??= {};
    state.resolved ??= {};
    // Followed merge requests by ticket, the state of their checks, and what a click has found.
    state.snyk ??= {follow:{},checks:{},results:{}};
    for (const [key,value] of Object.entries(state.snyk.results)) if (value.status==='running') delete state.snyk.results[key];
    // Overviews of an earlier version.
    for (const field of ['board','gitlab','themes','themeError']) delete state[field];
    for (const name of ['GitLab','Jira dashboard']) delete state.coverage[name];
    for (const [key,value] of Object.entries(state.analyses)) if (value.status==='running') delete state.analyses[key];
    // The daily, the planning and the grooming are separate pages. They read Jira when opened and write only after a click.
    const dailyConfig = demo ? {boardId:'1',project:'DEMO',releaseStatuses:['Pending Go Live']} : config.daily;
    const planningConfig = demo ? {readySprint:1,sprintField:'customfield_1'} : config.planning;
    // Grooming sends redacted ticket text to a model provider, so it is opt-in as well.
    const groomingConfig = demo ? {} : config.grooming;
    if (groomingConfig && !dailyConfig?.pointsField && !demo) throw Error('Grooming needs the board and points field from the daily configuration');
    if (planningConfig && !dailyConfig) throw Error('Planning needs the board from the daily configuration');
    const jiraAccess = () => { const {jira} = readConfig(config.sourcesFile); return [jira,parseEnv(readFileSync(jira.envFile,'utf8'))]; };
    const productionVersions = () => { const production = groupsOf(config)[0]?.members ?? [];
        return Object.fromEntries(Object.entries(state.releases).flatMap(([name,{running}]) => { const one = running.find(place => production.includes(place.environment)); return one ? [[name,one.version]] : []; })); };
    // Changes in shared systems go through one page in Confluence, so two people do not make the same ones.
    const together = !demo && config.coordination !== false && config.confluence?.parentId ? (() => { const [jira,env] = jiraAccess();
        return coordination({origin:jira.origin,parentId:config.confluence.parentId,...config.coordination},env); })() : null;
    const begin = async (what,key,options) => { await together?.begin({what,key,...options}); };
    const guarded = (job,what,keyOf = () => undefined) => job && (async (...args) => { await begin(what,keyOf(...args)); return job(...args); });
    // A message is sent once per day and kind, whoever has the tool open.
    const announced = channel => channel && (async (message,kind) => {
        await begin('Daily message to Teams','teams|'+message.thread+'|'+kind,{hold:false});
        return channel(message,kind);
    });
    const desks = {};
    if (dailyConfig) {
        const [jira,env] = demo ? [] : jiraAccess();
        desks.daily = dailyDesk({settings:{timeZone:config.timeZone,waitingStatuses:(config.waitingStatuses ?? []).map(one => one.toLowerCase()),waitDays:config.staleDays,...validateDaily(dailyConfig)},file:join(dirname(stateFile),'im-daily.private.json'),versions:productionVersions,
            source:demo ? demoDaily() : (source => ({...source,create:guarded(source.create,'Daily: create a task'),save:guarded(source.save,'Daily: save the notes')}))(dailySource({daily:dailyConfig,jira},env)),
            teams:demo ? async () => {} : dailyConfig.teams ? announced(teamsChannel(dailyConfig.teams,jira.origin)) : null});
        if (planningConfig) desks.planning = planningDesk({settings:{timeZone:config.timeZone,...validatePlanning(planningConfig,dailyConfig)},file:join(dirname(stateFile),'im-planning.private.json'),
            source:demo ? demoPlanning() : (source => ({...source,save:guarded(source.save,'Planning: save the notes')}))(planningSource({planning:planningConfig,board:dailyConfig,jira},env)),browse:(demo ? 'https://jira.example.invalid' : jira.origin)+'/issues/?jql='});
        if (groomingConfig) { const {source,model} = demo ? demoGrooming() : {source:(source => ({...source,comment:guarded(source.comment,'Grooming: write to Jira',key=>'grooming|'+key),mark:guarded(source.mark,'Grooming: write to Jira')}))(
                groomingSource({grooming:groomingConfig,board:dailyConfig,jira,sprintField:planningConfig?.sprintField},env))};
            desks.grooming = groomingDesk({settings:validateGrooming(groomingConfig),file:join(dirname(stateFile),'im-grooming.private.json'),source,model}); }
    }
    const save = () => {
        const tmp=join(dirname(stateFile),'.im-'+randomUUID());
        writeFileSync(tmp,JSON.stringify(state)+'\n',{mode:0o600,flag:'wx'});
        renameSync(tmp,stateFile);
    };
    const checklist = config.knowledge ?? [];
    if (!Array.isArray(checklist) || checklist.some(entry=>!entry || typeof entry.check!=='string' ||
        typeof entry.version!=='string' || typeof entry.url!=='string')) throw Error('Invalid runbook references');
    const sources = demo ? demoSources() : liveSources(config);
    // Model analysis sends redacted evidence to a model provider, so live use is opt-in.
    const demoTools = demo ? demoAnalysis() : null;
    if (demoTools) state.releases = demoTools.deployed;
    const analysis = demoTools ?? (config.analysis && {settings:config.analysis,collect:liveEvidence(config,readConfig)});
    const knowledge = demoTools?.knowledge ?? (config.confluence?.parentId ? {save:(entry,title)=>knowledgeStore(config,title).save(entry)} : null);
    config.playbooks ??= [];
    if (!Array.isArray(config.playbooks) || config.playbooks.some(p=>typeof p?.reporter!=='string' || typeof p.title!=='string'))
        throw Error('Invalid playbooks');
    const snyk = demo ? demoSnyk() : config.snyk ? snykChecks({...config,jira:readConfig(config.sourcesFile).jira}) : null;
    if (!snyk) for (const card of state.cards) delete card.followed;
    const refOf = ({component,iid}) => component+'!'+iid;
    const ownRequest = work => work?.mr && {component:work.component,iid:work.mr.iid,url:work.mr.url,title:work.mr.title,target:work.releaseBranch};
    const refsOf = card => [...new Set([...(snyk?.isReport(card) ? state.snyk.follow[card.identity]?.mrs ?? [] : []),...(works[problemKey(card)]?.mr ? [refOf(ownRequest(works[problemKey(card)]))] : [])])];
    // A check that fails is news, also when the build is green. The ticket or problem is unread again.
    const readCheck = async mr => {
        const ref = refOf(mr), before = state.snyk.checks[ref], now = {...mr,...await snyk.state(mr),at:Date.now()};
        state.snyk.checks[ref] = now;
        if (now.status==='failed' && (before?.status!=='failed' || before.sha!==now.sha))
            for (const card of state.cards) if (visible(card) && refsOf(card).includes(ref)) unreadAgain(card);
    };
    // Jira names the merge requests and GitLab has the state of the check. Snyk itself is not asked here.
    const readChecks = async () => {
        if (!snyk) return;
        const failed = [], requests = new Map();
        const reports = state.cards.filter(card=>snyk.isReport(card) && !card.replacedAt && Date.now()-card.at<60*86400000);
        for (const card of reports) {
            if (state.dismissed[card.identity]!==undefined) { delete card.followed; continue; }
            try {
                const {tickets,mrs} = await snyk.follow(card.identity);
                state.snyk.follow[card.identity] = {tickets,mrs:mrs.map(refOf)};
                for (const mr of mrs) requests.set(refOf(mr),mr);
            } catch (error) {
                failed.push({text:card.identity+': '+(error.reason ?? failureReason(error))});
                for (const ref of state.snyk.follow[card.identity]?.mrs ?? []) if (state.snyk.checks[ref]) { const {component,iid,url,title,target,ticket} = state.snyk.checks[ref]; requests.set(ref,{component,iid,url,title,target,ticket}); }
            }
            if (state.snyk.follow[card.identity]?.mrs.length) card.followed = true; else delete card.followed;
        }
        for (const identity of Object.keys(state.snyk.follow)) if (!reports.some(card=>card.identity===identity)) delete state.snyk.follow[identity];
        const kept = new Set(requests.keys());
        for (const mr of Object.values(works).map(ownRequest).filter(Boolean)) {
            kept.add(refOf(mr));
            if (!['merged','closed'].includes(state.snyk.checks[refOf(mr)]?.mr)) requests.set(refOf(mr),mr);
        }
        const list = [...requests.values()];
        for (let i=0;i<list.length;i+=6) await Promise.all(list.slice(i,i+6).map(mr=>readCheck(mr).catch(error=>{ failed.push({text:refOf(mr)+': '+(error.reason ?? failureReason(error))}); })));
        for (const ref of Object.keys(state.snyk.checks)) if (!kept.has(ref)) { delete state.snyk.checks[ref]; delete state.snyk.results[ref]; }
        state.coverage['Snyk checks'] = {status:failed.length ? 'partial' : 'checked',at:Date.now(),...(failed.length && {gaps:failed})};
    };
    const runSnyk = async (key,job) => {
        const previous = state.snyk.results[key];
        state.snyk.results[key] = {...previous,status:'running'};
        try { state.snyk.results[key] = {status:'done',at:Date.now(),result:await job()}; }
        catch (error) { state.snyk.results[key] = {...previous,status:'failed',reason:error.reason ?? failureReason(error),at:Date.now()}; }
        save();
    };
    // Analyze gets what Snyk says first. A report without a recent check is checked now, because this is a click too.
    const withSnyk = async card => {
        if (!snyk) return analysis.collect(card);
        const key = problemKey(card);
        if (snyk.isReport(card) && state.snyk.results[key]?.status!=='running' && !(state.snyk.results[key]?.status==='done' && Date.now()-state.snyk.results[key].at<15*60000)) await runSnyk(key,()=>snyk.report(card.identity));
        const found = [key,...refsOf(card)].map(one=>describe(state.snyk.results[one]?.result)).filter(Boolean);
        return [...found,...(snyk.isReport(card) && !state.snyk.results[key]?.result ? ['Snyk could not be read: '+(state.snyk.results[key]?.reason ?? 'the check is still running')] : []),await analysis.collect(card)].join('\n\n');
    };
    const snykOf = card => {
        const report = Boolean(snyk?.isReport(card)), refs = snyk ? refsOf(card) : [];
        return report || refs.length ? {snyk:{report,check:report ? state.snyk.results[problemKey(card)] : undefined,tickets:report ? state.snyk.follow[card.identity]?.tickets ?? [] : [],
            mrs:refs.filter(ref=>state.snyk.checks[ref]).map(ref=>({ref,...state.snyk.checks[ref],found:state.snyk.results[ref]}))}} : {};
    };
    const runAnalysis = async (card,stronger) => {
        const key = problemKey(card), previous = state.analyses[key], began = Date.now();
        state.analyses[key] = {...previous,status:'running'};
        try {
            const result = await analyze({card,entries:state.knowledge,settings:analysis.settings,
                collect:async one=>[history(state.knowledge.find(entry=>entry.key===key),state.resolved[key]),await withSnyk(one)].filter(Boolean).join('\n\n'),model:analysis.model,stronger,level:previous?.level});
            state.analyses[key] = {...result,status:'done',at:Date.now()};
            state.runs.push({at:began,scope:'analysis '+result.model,durationMs:Date.now()-began,sourceReads:result.calls?1:0,
                modelCalls:result.calls,inputTokens:result.inputTokens,outputTokens:result.outputTokens,costUsd:result.costUsd});
            state.runs = state.runs.slice(-100);
        } catch (error) {
            state.analyses[key] = {...previous,status:'failed',reason:failureReason(error),at:Date.now()};
        }
        save();
    };
    const fixing = demoTools?.fixes ?? (analysis && config.fixes);
    if (fixing && !demo && [fixing.repositories,fixing.folder].some(path=>typeof path!=='string' || !path.startsWith('/')))
        throw Error('Invalid fixes configuration');
    const fixes = demo ? {} : savedFixes(fixing), fixRuns = {};
    const canFix = card => demo ? Boolean(card.count) : Boolean(card.filter) && fixable(fixing,card.component);
    const releases = !demo && config.deploy ? deployments(config) : null;
    // Versions of the listed components in every configured environment, and their latest master build.
    const readReleases = async only => {
        if (!releases) return;
        const names = only ?? [...new Set(state.cards.filter(card=>listed(card) && fixable({repositories:config.deploy.repositories},card.component))
            .map(card=>card.component))].slice(0,20);
        const failed = [];
        const found = only ? state.releases : {};
        await Promise.all(names.map(async name => {
            try { found[name] = await releases.read(name,Object.keys(config.deploy.projects)); }
            catch (error) { failed.push({text:name+': '+failureReason(error)}); if (state.releases[name]) found[name]=state.releases[name]; }
        }));
        state.releases = found;
        const status = {status:failed.length ? 'partial' : 'checked',at:Date.now(),...(failed.length && {gaps:failed})};
        state.coverage.Deployments = status;
        if (config.jenkins) state.coverage.Jenkins = {...status,links:[{title:'Jenkins',url:new URL(config.jenkins.folder+'/',config.jenkins.url).href}]};
    };
    // Production fixes start from the latest master. Elsewhere any branch can be deployed, so it is looked up.
    const baseOf = async card => {
        const production = groupIndex(groupsOf(config,state.coverage.VictoriaLogs?.environments),card.environment)===0;
        if (releases) await readReleases([card.component]);
        const running = state.releases[card.component]?.running.find(one=>one.environment===card.environment);
        const where = card.environment+' runs '+(running ? running.version+(running.ref ? ' ('+running.kind+' '+running.ref+')' : '') : 'an unknown version');
        if (production) return {ref:fixing.productionBranch ?? 'master',text:where+'. The fix starts from the latest '+(fixing.productionBranch ?? 'master')+'.'};
        if (!running?.ref) throw Object.assign(Error(),{reason:where+', so the code to fix is not known'});
        return {ref:running.ref,sha:running.sha,text:where+'. The fix starts from that code.'};
    };
    const runFix = async card => {
        const key = problemKey(card), began = Date.now();
        const stage = text => { fixRuns[key] = {status:'running',stage:text,since:began}; };
        stage('Starting');
        try {
            const base = demo ? {ref:'master'} : await baseOf(card);
            const result = await (fixing.propose ?? proposeFix)({key,problem:card.problem+' ('+card.reasons.join(', ')+')',component:card.component,
                base,settings:fixing,collect:()=>analysis.collect(card),analysis:state.analyses[key]?.text,
                notes:state.drafts[card.id],stage});
            fixes[key] = [result,...(fixes[key] ?? [])];
            delete fixRuns[key];
            const {model,attempts,inputTokens,outputTokens,costUsd,durationMs} = result;
            state.runs = [...state.runs,{at:began,scope:'fix '+model,durationMs,sourceReads:1,modelCalls:attempts,
                inputTokens,outputTokens,costUsd}].slice(-100);
            save();
        } catch (error) { fixRuns[key] = {status:'failed',reason:failureReason(error),at:Date.now()}; }
    };
    const tracking = demoTools?.tracking ?? (config.tickets && releases && fixing ? {
        ...ticketing({...config,jira:readConfig(config.sourcesFile).jira}),store:records(config.tickets.folder),
        impacts:config.tickets.bug.impacts,releases,models:tiers(config.analysis),
        read:(...args)=>logReader(config,...args)} : null);
    const flow = tracking && (demoTools?.steps ?? delivery({repositories:fixing.repositories,deploy:config.deploy,
        environments:config.tickets.publish ?? [],production:groupsOf(config)[0].members},
    {gitlab:tracking.gitlab,builds:releases.builds,commit:releases.commit,pods:(...args)=>podNames(config,...args)}));
    const works = tracking?.store.load() ?? {}, creating = new Set();
    const linksOf = work => [work.bug,work.sub,work.release,work.mr?.url].filter(Boolean).join(' ');
    // Tickets that this computer created before the shared page existed.
    const ownTickets = () => Object.values(works).filter(work=>work.bug && work.at).map(work=>({key:'tickets|'+work.key,what:'Create tickets · '+work.component,links:linksOf(work),at:work.at}));
    // The newest tested fix wins where two of them change the same file.
    const chosenFixes = key => {
        const taken = new Set();
        return (fixes[key] ?? []).filter(fix => {
            if (fix.status!=='tested') return false;
            const paths = [...fix.diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(match=>match[1]);
            if (paths.some(path=>taken.has(path))) return false;
            paths.forEach(path=>taken.add(path));
            return true;
        });
    };
    const finished = work => Boolean(work?.hotfix && work.releaseBranch);
    // The affected version in Jira is a released one: that of the card's environment, or of production.
    const affected = card => {
        const running = (state.releases[card.component]?.running ?? []).filter(one=>one.kind==='release tag');
        return (running.find(one=>one.environment===card.environment) ??
            running.find(one=>groupIndex(groupsOf(config,state.coverage.VictoriaLogs?.environments),one.environment)===0))?.version;
    };
    const trackingOf = (card,key) => {
        const chosen = tracking && card.component ? chosenFixes(key) : [], work = works[key];
        if (!chosen.length && !work) return {};
        const passed = work?.tests?.find(test=>test.status==='fixed');
        return {work,tracking:{version:affected(card),impacts:tracking?.impacts ?? [],places:(state.releases[card.component]?.running ?? []).map(({environment,version})=>({environment,version})),
            target:flow?.targetOf(state.releases[card.component]?.running ?? []),
            title:card.problem.split(' · ').at(-1),
            description:['Found on '+card.environment+', version '+(affected(card) ?? 'unknown')+'. '+card.reasons.join(', ')+'.',
                ...chosen.map(fix=>'Cause: '+fix.cause+'\nFix: '+fix.change)].join('\n\n'),
            steps:/^Test[^\n]*\n[\s\S]*/m.exec(state.drafts[card.id] ?? '')?.[0] ?? ''},
            ...(passed && {report:report(work,chosen,passed)})};
    };
    const runTest = async (key,work,test,chosen) => {
        const began = Date.now();
        const classes = [...new Set(chosen.flatMap(fix=>[...fix.diff.matchAll(/^\+\+\+ b\/.*?(\w+)\.\w+$/gm)].map(match=>match[1])))]
            .filter(name=>!/(Test|Tests|IT)$/.test(name));
        const persist = () => tracking.store.save(work);
        try {
            await watch(test,{problem:work.title,changes:chosen.map(fix=>fix.change).join('\n'),classes,models:tracking.models,save:persist,
                read:tracking.read(work.component,test.environment,classes),...(tracking.model && {model:tracking.model,every:tracking.every})});
        } catch (error) { Object.assign(test,{status:'failed',reason:failureReason(error),at:Date.now()}); persist(); }
        if (test.calls) {
            state.runs = [...state.runs,{at:began,scope:'test '+test.environment+(test.model ? ' '+test.model : ''),durationMs:Date.now()-began,sourceReads:1,
                modelCalls:test.calls,inputTokens:test.inputTokens,outputTokens:test.outputTokens,costUsd:test.costUsd}].slice(-100);
            save();
        }
    };
    // Work in progress stays in the list after its signal has gone.
    const listed = card => visible(card) || (card.source==='Grafana' && Boolean(card.hiddenAt) && !card.replacedAt && !card.recovered &&
        Boolean(state.handling[problemKey(card)]));
    const body = async (req,limit) => {
        let text='';
        for await (const chunk of req) {
            text += chunk;
            if (Buffer.byteLength(text)>limit) return null;
        }
        return text;
    };
    // What is ignored now, so nothing disappears without a word.
    const snoozed = () => {
        if (!(state.snooze?.until>Date.now())) return null;
        const cards = state.cards.filter(card=>listed(card) && ignored(card,state,config));
        return {until:state.snooze.until,count:new Set(cards.map(problemKey)).size,unread:new Set(cards.filter(card=>card.readAt===null).map(problemKey)).size};
    };
    let busy = false, lastBeep = 0, followed = 0, looked = 0;
    const following = new Set();
    const intervals = {board:30*60000,signals:15*60000,all:120*60000};
    const times = {};
    let origin;
    const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g,' ').slice(0,240);
    const execute = async scope => {
        if (busy) return;
        busy = true;
        const now = Date.now();
        try {
            const cards = await review(state,sources,config,{now,scope});
            trackResolved(state,problemKey,now);
            if (scope === 'all') await readReleases();
            await readChecks();
            save();
            if (scope !== 'signals') times.board=now;
            if (scope !== 'board') times.signals=now;
            if (scope === 'all') times.all=now;
            console.log(new Date(now).toLocaleTimeString('en-GB',{timeZone:config.timeZone})+' · '+scope+' · '+cards.length+' new · $0 AI');
            if (scope==='all') for (const [source,status] of Object.entries(state.coverage))
                console.log('  '+source+' · '+status.status+(status.reason?' ('+status.reason+')':'')+
                    (status.gaps ?? []).map(gap=>'\n    '+clean(gap.text)).join(''));
            const logs = state.coverage.VictoriaLogs;
            if (scope!=='board' && logs) {
                if (scope!=='all' && logs.reason) console.log('  VictoriaLogs · unavailable ('+logs.reason+')');
                for (const line of environmentLines(logs.environments)) console.log('  '+clean(line));
            }
            for (const c of cards) console.log([c.problem,c.severity,c.action].map(clean).join(' | '));
        } finally { busy = false; }
    };
    const reportFailure = () => console.error('IM run could not be saved or completed.');
    const server = createServer(async (req,res) => {
        const send=(status,body,type='application/json')=>{
            res.writeHead(status,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
                'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
                'X-Content-Type-Options':'nosniff'});
            res.end(body);
        };
        try {
            if (req.headers.host !== new URL(origin).host) return send(403,'{}');
            const url=new URL(req.url,origin);
            if (req.method==='GET' && assets.has(url.pathname)) {
                const asset=assets.get(url.pathname);
                return send(200,asset.data,asset.type);
            }
            if (req.method==='GET' && url.pathname==='/api/state') {
                const groups=groupsOf(config,state.coverage.VictoriaLogs?.environments);
                return send(200,JSON.stringify({demo,busy,working:together?.state() ?? null,last:state.last,coverage:state.coverage,runs:state.runs.slice(-6),
                    canAnalyze:Boolean(analysis),canSave:Boolean(knowledge),eye:eye(state,config),
                    environments:groups.map(group=>({name:group.name,members:group.members,
                        sites:sitesOf(group).length>1 ? sitesOf(group).map(site=>site.toUpperCase()) : []})),
                    hidden:hiddenTickets(state),snooze:snoozed(),
                    cards:state.cards.filter(card=>listed(card) && !ignored(card,state,config)).map(({filter,...card})=>{
                        const key=problemKey(card), color=tone(card,state,config);
                        const known=state.knowledge.find(entry=>entry.key===key), analysed=state.analyses[key];
                        const playbook=config.playbooks.find(p=>p.reporter===card.reporter)?.title;
                        const mark=known?.status===resolved ? state.resolved[key] : undefined;
                        const held=card.hiddenAt && card.followed;
                        return {...card,...(mark && {resolved:{at:mark.at,returned:mark.returned}}),canResolve:Boolean(knowledge) && card.source!=='Incident Board',...(held && {reasons:['Waiting, merge requests are open'],action:'The fix waits for its merge requests. Check them below.'}),...snykOf(card),gone:Boolean(card.hiddenAt) && !held,fix:fixRuns[key] ?? fixes[key]?.[0],
                            earlierFixes:(fixes[key] ?? []).slice(fixRuns[key] ? 0 : 1).filter(fix=>fix.status==='tested'),release:state.releases[card.component],canFix:canFix({...card,filter}),saved:state.saved[key],draft:state.drafts[card.id],knowledge:lookup(card,checklist),
                            key,...trackingOf(card,key),analysis:analysed,known,playbook,handling:state.handling[key],
                            place:place(groups,card.scope?.[1] ?? card.environment),
                            similar:related(key,state.knowledge,card.reporter).filter(entry=>entry.key!==key).slice(0,3)
                                .map(({title,status,text})=>({title,status,text})),
                            solution:solution({playbook},known,analysed,Boolean(mark?.returned)),tone:color,urgent:!card.hiddenAt && color.endsWith('-high') && !(mark && !mark.returned)};
                    }).reverse()}));
            }
            const [,deskName,step] = /^\/api\/(daily|planning|grooming)(?:\/(\w+))?$/.exec(url.pathname) ?? [], desk = desks[deskName];
            if (req.method==='GET' && deskName && !step) return desk ? send(200,JSON.stringify({demo,...desk.state()})) : send(404,'{}');
            if (req.method !== 'POST' || req.headers.origin!==origin) return send(403,'{}');
            if (desk && step) {
                const text = await body(req,16000);
                if (text===null) return send(413,'{}');
                try {
                    const input = text ? JSON.parse(text) : {};
                    if (step==='read') await desk.read(input);
                    else if (!await desk.act(step,input)) return send(404,'{}');
                } catch (error) { return send(error instanceof SyntaxError ? 400 : 502,JSON.stringify({reason:failureReason(error)})); }
                return send(200,'{}');
            }
            if (url.pathname==='/api/release') {
                if (!together) return send(404,'{}');
                if (creating.size || Object.values(works).some(work=>flow?.busy(work))) return send(400,JSON.stringify({reason:'wait until the current change is finished'}));
                try { await together.release(); } catch (error) { return send(502,JSON.stringify({reason:failureReason(error)})); }
                return send(200,'{}');
            }
            if (url.pathname==='/api/run') {
                if (busy) return send(409,'{}');
                void execute('all').catch(reportFailure);
                return send(202,'{}');
            }
            const id = url.searchParams.get('id');
            if (url.pathname==='/api/read' || url.pathname==='/api/seen') {
                // One card by id, or a whole group as a JSON list of ids.
                const text = id ? '' : await body(req,200000);
                if (text===null) return send(413,'{}');
                const ids = id ? [id] : JSON.parse(text).ids;
                if (!Array.isArray(ids) || !ids.length) return send(400,'{}');
                const mark = url.pathname==='/api/seen' ? see : acknowledge;
                if (!ids.map(one=>mark(state,one)).some(Boolean)) return send(404,'{}');
                save();
                return send(200,'{}');
            }
            if (url.pathname==='/api/snooze') {
                const text = await body(req,200);
                if (text===null) return send(413,'{}');
                const span = JSON.parse(text).span, until = snoozeUntil(span,Date.now(),config.timeZone);
                if (span!=='' && !until) return send(400,'{}');
                if (until) state.snooze = {until}; else delete state.snooze;
                save();
                return send(200,'{}');
            }
            if (url.pathname==='/api/dismiss') {
                if (!dismiss(state,id)) return send(404,'{}');
                save();
                return send(200,'{}');
            }
            if (url.pathname==='/api/recover') {
                const reason = recover(state,id);
                if (reason) return send(400,JSON.stringify({reason}));
                save();
                return send(200,'{}');
            }
            if (url.pathname==='/api/restore') {
                if (!restore(state,url.searchParams.get('key'))) return send(404,'{}');
                save();
                return send(200,'{}');
            }
            const card = state.cards.find(found=>found.id===id);
            if (url.pathname==='/api/handling' && card) {
                const text = await body(req,200);
                if (text===null) return send(413,'{}');
                const value = JSON.parse(text).value;
                if (!handlings.includes(value)) return send(400,'{}');
                if (value) state.handling[problemKey(card)] = {value,at:Date.now()};
                else delete state.handling[problemKey(card)];
                save();
                return send(200,'{}');
            }
            if (url.pathname==='/api/analyze' && card) {
                if (!analysis) return send(404,'{}');
                if (Object.values(state.analyses).some(value=>value.status==='running')) return send(409,'{}');
                void runAnalysis(card,url.searchParams.get('stronger')==='1').catch(reportFailure);
                return send(202,'{}');
            }
            if (url.pathname==='/api/snyk' && card) {
                const ref = url.searchParams.get('mr'), key = ref ?? problemKey(card);
                if (!snyk || (ref ? !refsOf(card).includes(ref) || !state.snyk.checks[ref] : !snyk.isReport(card))) return send(404,'{}');
                if (Object.values(state.snyk.results).some(value=>value.status==='running')) return send(409,'{}');
                const {component,iid} = ref ? state.snyk.checks[ref] : {};
                void runSnyk(key,()=>ref ? snyk.mergeRequest({component,iid}) : snyk.report(card.identity)).catch(reportFailure);
                return send(202,'{}');
            }
            if (url.pathname==='/api/fix' && card) {
                if (!fixing || !canFix(card)) return send(404,'{}');
                if (Object.values(fixRuns).some(value=>value.status==='running')) return send(409,'{}');
                void runFix(card);
                return send(202,'{}');
            }
            if (url.pathname==='/api/work' && card) {
                const key = problemKey(card), text = await body(req,32000);
                if (!tracking || !chosenFixes(key).length || finished(works[key])) return send(404,'{}');
                if (text===null) return send(413,'{}');
                if (creating.has(key)) return send(409,'{}');
                const {title,description,impact} = JSON.parse(text), version = affected(card);
                if ([title,description].some(value=>typeof value!=='string' || !value.trim()) || title.length>200 || /[\r\n]/.test(title) ||
                    !tracking.impacts.includes(impact)) return send(400,JSON.stringify({reason:'fill in the title, description and impact'}));
                if (!version) return send(400,JSON.stringify({reason:'the released version is not known'}));
                creating.add(key);
                const work = works[key] ?? {key,component:card.component,tests:[]};
                try {
                    await begin('Create tickets · '+card.component,'tickets|'+key,{seeds:ownTickets()});
                    try { await tracking.create(work,{title:title.trim(),description:description.trim(),impact,version},()=>{ works[key]=work; tracking.store.save(work); }); }
                    finally { if (work.bug) await together?.done('tickets|'+key,linksOf(work)); }
                } catch (error) { return send(502,JSON.stringify({reason:error.reason ?? failureReason(error)})); }
                finally { creating.delete(key); }
                return send(200,'{}');
            }
            if (['/api/local','/api/submit','/api/publish','/api/develop'].includes(url.pathname) && card) {
                const key = problemKey(card), work = works[key], text = await body(req,16000), persist = () => tracking.store.save(work);
                if (!flow || !finished(work)) return send(404,'{}');
                if (text===null) return send(413,'{}');
                if (creating.has(key)) return send(409,'{}');
                if (flow.busy(work)) return send(400,JSON.stringify({reason:'wait until '+work.develop.branch+' is built and published'}));
                const input = text ? JSON.parse(text) : {};
                creating.add(key);
                try {
                    // The local branch is on this computer only. Everything else changes GitLab.
                    if (url.pathname!=='/api/local') await begin({submit:'Merge request',publish:'Publish',develop:'Merge and publish'}[url.pathname.slice(5)]+' · '+work.component,'tickets|'+key,{seeds:ownTickets()});
                    if (url.pathname==='/api/local') await flow.change(work,chosenFixes(key).map(fix=>({path:fix.folder.replace(/code$/,'fix.patch'),diff:fix.diff})),persist);
                    else if (url.pathname==='/api/submit') {
                        if (typeof input.message!=='string' || !input.message.trim() || !Array.isArray(input.files)) return send(400,JSON.stringify({reason:'write a commit message'}));
                        if (!work.local) return send(400,JSON.stringify({reason:'click Change on local branch first'}));
                        await flow.submit(work,input.message.trim(),input.files,persist);
                        await together?.done('tickets|'+key,linksOf(work));
                    } else if (url.pathname==='/api/develop') await flow.develop(work,input.environment,persist);
                    else {
                        // The person confirmed one version, so a newer build needs a new click.
                        if (input.version!==work.build?.version) return send(400,JSON.stringify({reason:'the build has changed. Check the version and click again'}));
                        await flow.publish(work,input.environment,persist);
                    }
                } catch (error) { return send(502,JSON.stringify({reason:error.reason ?? failureReason(error)})); }
                finally { creating.delete(key); }
                return send(200,'{}');
            }
            if (url.pathname==='/api/test' && card) {
                const key = problemKey(card), work = works[key], text = await body(req,16000);
                if (!tracking || !finished(work)) return send(404,'{}');
                if (text===null) return send(413,'{}');
                if (creating.has(key) || work.tests.some(test=>test.status==='watching')) return send(409,'{}');
                const {environment,steps} = JSON.parse(text);
                if (typeof steps!=='string' || !steps.trim()) return send(400,JSON.stringify({reason:'write the test and the expected result'}));
                if (!flow.ready(work,environment)) return send(400,JSON.stringify({reason:'the new version is not running on '+clean(environment)+' yet'}));
                creating.add(key);
                try {
                    const running = (await tracking.releases.read(work.component,[environment])).running[0];
                    if (!running) return send(400,JSON.stringify({reason:'the version on '+clean(environment)+' is not known'}));
                    const found = await tracking.includes(work,running);
                    if (!found) return send(400,JSON.stringify({reason:environment+' runs '+running.version+', which does not contain the fix'}));
                    const since = Date.now();
                    const test = {status:'watching',environment,version:running.version,contains:found,steps:steps.trim(),since,until:since+20*60000};
                    work.tests = [test,...work.tests].slice(0,10);
                    tracking.store.save(work);
                    void runTest(key,work,test,chosenFixes(key)).catch(reportFailure);
                } catch (error) { return send(502,JSON.stringify({reason:error.reason ?? failureReason(error)})); }
                finally { creating.delete(key); }
                return send(202,'{}');
            }
            if (url.pathname==='/api/knowledge' && card) {
                if (!knowledge) return send(404,'{}');
                const text = await body(req,32000);
                if (text===null) return send(413,'{}');
                const input = JSON.parse(text);
                if (typeof input.text!=='string' || !input.text.trim()) return send(400,'{}');
                const mark = input.resolved===true, key = problemKey(card);
                if (mark && (card.source==='Incident Board' || typeof (input.note ?? '')!=='string')) return send(400,'{}');
                try {
                    // Tickets with a playbook are saved on that page; the other entries stay as they are.
                    const playbook = config.playbooks.find(p=>p.reporter===card.reporter);
                    const status = mark ? resolved : input.confirmed===true ? confirmed : draftStatus;
                    const before = state.knowledge.find(entry=>entry.key===key);
                    await begin('Knowledge base in Confluence');
                    const saved = await knowledge.save({key:problemKey(card),title:clean(card.scope ? card.scope[0]+' · '+card.scope[1] : card.problem),
                        status,reopen:mark || input.reopen===true,text:mark ? resolvedText(input.text,input.note ?? '',before,state.resolved[key]) : withHistory(input.text,before,state.resolved[key]),...(mark && {resolvedAt:new Date().toISOString()}),
                        seen:seenIn(state.cards.filter(visible),problemKey(card)),
                        date:new Date().toISOString().slice(0,10)},playbook?.title);
                    state.knowledge = [...state.knowledge.filter(entry=>entry.reporter!==playbook?.reporter),
                        ...saved.entries.map(entry=>playbook ? {...entry,reporter:playbook.reporter} : entry)];
                    state.saved[key] = {status,at:Date.now(),url:saved.url};
                    trackResolved(state,problemKey);
                    if (mark) {
                        delete state.handling[key];
                        for (const one of state.cards) if (problemKey(one)===key) acknowledge(state,one.id);
                    }
                } catch (error) {
                    return send(502,JSON.stringify({reason:error.message==='Entry already confirmed' ?
                        'already confirmed' : failureReason(error)}));
                }
                save();
                return send(200,'{}');
            }
            if (url.pathname==='/api/draft' && state.cards.some(card=>card.id===id)) {
                const text=await body(req,16000);
                if(text===null) return send(413,'{}');
                const draft=JSON.parse(text).text;
                if(typeof draft!=='string') return send(400,'{}');
                state.drafts[id]=draft;
                save();
                return send(200,'{}');
            }
            return send(404,'{}');
        } catch { if (!res.headersSent) send(500,'{}'); }
    });
    let timer;
    const show = address => { if (process.env.ONCALL_OPEN && process.platform==='darwin') spawn('/usr/bin/open',[address],{stdio:'ignore'}).on('error',()=>{}); };
    server.on('error', error => {
        console.error(error.code==='EADDRINUSE' ? 'Port '+port+' is in use. The tool is probably running already: http://127.0.0.1:'+port : 'IM server: '+error.code);
        if (error.code==='EADDRINUSE') show('http://127.0.0.1:'+port);
        process.exitCode=1;
    });
    server.listen(port,'127.0.0.1',() => {
        origin='http://127.0.0.1:'+server.address().port;
        console.log('IM · '+(demo?'demo':'live')+' · '+origin);
        show(origin);
        // Say at startup, not at the first click, that a configured model cannot run.
        if (!demo && config.analysis) for (const cli of new Set(tiers(config.analysis).map(tier=>commands[tier.cli ?? 'claude'] ?? tier.cli)))
            if (!findCommand(cli)) console.log('Analysis: '+cli+' CLI not found. Install it or add it to PATH.');
        if (demo) console.log('Synthetic data. Click Run now to repeat the checks.');
        void execute('all').catch(reportFailure);
        timer=setInterval(()=>{
            const now=Date.now();
            if (flow && now-followed>(demo ? 1000 : 30000)) {
                followed=now;
                for (const [key,work] of Object.entries(works)) if (flow.active(work) && !creating.has(key) && !following.has(key)) {
                    following.add(key);
                    void flow.follow(work,()=>tracking.store.save(work)).then(()=>{ delete work.gap; },error=>{ work.gap='Jenkins or GitLab could not be read: '+failureReason(error)+'.'; })
                        .finally(()=>following.delete(key));
                    const mr = snyk && ownRequest(work), check = mr && state.snyk.checks[refOf(mr)];
                    if (mr && (!check || check.sha!==work.sha || ['running','none'].includes(check.status))) void readCheck(mr).then(save,()=>{});
                }
            }
            if (together && now-looked>120000) {
                looked=now;
                // A build that is being published keeps the page reserved.
                const running=Object.values(works).find(work=>flow?.busy(work));
                void (running ? begin('Merge and publish · '+running.component) : together.refresh()).catch(()=>{});
            }
            if (shouldBeep(state,now,lastBeep,config) && !config.mute) {
                lastBeep=now;
                if (process.platform==='darwin') {
                    const audio=spawn('/usr/bin/afplay',['/System/Library/Sounds/Ping.aiff'],{stdio:'ignore'});
                    audio.on('error',()=>{if(process.stdout.isTTY)process.stdout.write('\x07');});
                } else if (process.stdout.isTTY) process.stdout.write('\x07');
            }
            if (live && desks.daily) void desks.daily.tick().then(sent=>{ if (sent) console.log('Daily sent to Teams.'); },error=>console.error('Daily was not sent to Teams: '+failureReason(error)));
            if (live && !busy) {
                const scope=due(times,now,intervals,config);
                if (scope) void execute(scope).catch(reportFailure);
            }
        },1000);
    });
    // The page is free again when the tool is closed.
    const close = async () => {
        clearInterval(timer);
        server.close();
        if (together?.state()?.mine) await Promise.race([together.release().catch(()=>{}),new Promise(done=>setTimeout(done,8000))]);
        process.exit();
    };
    for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.once(signal,()=>void close());
}

const failed = error => {
    console.error(error instanceof SyntaxError ? 'Invalid IM JSON configuration.' : error.code==='ENOENT' && live ? 'No configuration yet. Run the setup first: --init' : error.message);
    process.exitCode=2;
};
const setup = {'--init':initialise,'--check':check}[process.argv[2]];
if (setup) setup(process.argv.slice(3),defaultFile).then(code=>{ process.exitCode=code; },failed);
else try { run(); } catch(error) { failed(error); }
