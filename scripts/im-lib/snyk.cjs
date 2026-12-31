'use strict';

// Snyk on request, read-only. A report ticket is compared with what Snyk finds now, and a failed check of a merge
// request is explained. Snyk is asked only after a click. The state of a check comes from GitLab.
const {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} = require('node:fs');
const {homedir, tmpdir} = require('node:os');
const {dirname, join} = require('node:path');
const {parseEnv} = require('node:util');
const {findCommand} = require('./analyze.cjs');
const {exec, baseEnv} = require('./fix.cjs');

const stop = reason => Object.assign(Error(reason),{reason});
const id = encodeURIComponent;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const safe = value => typeof value === 'string' && /^[\w][\w.-]*$/.test(value);
const ranks = {critical:4,high:3,medium:2,low:1};
const bySeverity = (a,b) => (ranks[b.severity] ?? 0)-(ranks[a.severity] ?? 0);
const nameOf = pkg => pkg.split(/[:/]/).at(-1);
const groupOf = pkg => pkg.split(/[:/]/)[0];

function validate(snyk) {
    if (new URL(snyk.url).protocol !== 'https:' || !uuid.test(snyk.org ?? '') || !snyk.envFile || !snyk.tokenName ||
        typeof snyk.reporter !== 'string' || !/^[A-Z][A-Z_0-9]*$/.test(snyk.project ?? '') ||
        (snyk.parent && typeof snyk.parent.project !== 'string')) throw Error('Invalid Snyk configuration');
    return snyk;
}

const numbers = version => (String(version).match(/\d+/g) ?? []).map(Number);
function compare(a, b) {
    const [x,y] = [numbers(a),numbers(b)];
    for (let i = 0; i < Math.max(x.length,y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0)-(y[i] ?? 0);
    return 0;
}
// The smallest fixed version above the current one, on the same line when there is one.
function fixedVersion(current, versions) {
    const above = [...new Set(versions)].filter(one => compare(one,current) > 0).sort(compare), [major,minor] = numbers(current);
    const same = (one,...parts) => parts.every((part,index) => numbers(one)[index] === part);
    return above.find(one => same(one,major,minor)) ?? above.find(one => same(one,major)) ?? above[0] ?? null;
}
const highest = versions => versions.filter(Boolean).sort(compare).at(-1) ?? null;

// Text of a Jira document with the addresses of its links, one line per paragraph.
function lines(node) {
    if (!node) return '';
    if (node.type === 'text') return node.text+(node.marks ?? []).filter(mark => mark.type === 'link').map(mark => ' <'+mark.attrs?.href+'>').join('');
    if (node.type === 'hardBreak') return '\n';
    return (node.content ?? []).map(lines).join('')+(/^(paragraph|heading|listItem|codeBlock)$/.test(node.type) ? '\n' : '');
}
// The projects of a report with the issues that it lists.
function parseReport(text) {
    const projects = [];
    let repository = '', project;
    for (const line of text.split('\n')) {
        const named = /Repository:\s*(\S+)/.exec(line);
        if (named) { repository = named[1]; project = undefined; }
        const found = /\/project\/([0-9a-f-]{36})/.exec(line);
        if (found && uuid.test(found[1])) projects.push(project = {id:found[1],repository,file:/^\W*(\S+?):/.exec(line)?.[1] ?? '',issues:[]});
        const issue = /(SNYK-[A-Z0-9]+-[A-Z0-9]+-\d+|npm:[\w.-]+:\d+)/.exec(line), pkg = /(\S+)@([^\s@]+) - /.exec(line);
        if (issue && pkg && project) project.issues.push({id:issue[1],pkg:pkg[1],version:pkg[2]});
    }
    return projects;
}

const tag = (xml, name) => new RegExp('<'+name+'>\\s*([^<]+?)\\s*</'+name+'>').exec(xml)?.[1];
const withoutComments = xml => xml.replace(/<!--[\s\S]*?-->/g,'');
const properties = xml => [...(/<properties>([\s\S]*?)<\/properties>/.exec(withoutComments(xml))?.[1] ?? '').matchAll(/<([\w.-]+)>\s*([^<\s]+)\s*<\/\1>/g)].map(([,name,value]) => ({name,value}));
// Where a pom sets the version of a library: a dependency of its own, or a property such as netty.version that an
// imported list of versions reads. A property is matched by its name, on the same major version.
function setting(pom, pkg, current) {
    const xml = withoutComments(pom), own = properties(pom), group = groupOf(pkg), name = nameOf(pkg);
    for (const [,block] of xml.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) if (tag(block,'groupId') === group && tag(block,'artifactId') === name) {
        const version = tag(block,'version'), property = /^\$\{(.+)\}$/.exec(version ?? '')?.[1];
        const value = property ? own.find(one => one.name === property)?.value : version;
        if (value) return {name:property ?? group+':'+name,value};
    }
    const stem = one => one.replace(/[.-]?version$/,'').replace(/-bom$/,'').replace(/-\d+$/,'').toLowerCase();
    const parts = [...group.split('.'),name].map(one => one.toLowerCase());
    return own.filter(one => /[.-]version$/.test(one.name) && /^\d/.test(one.value) && numbers(one.value)[0] === numbers(current)[0] &&
        (parts.includes(stem(one.name)) || name.toLowerCase().startsWith(stem(one.name)+'-')))
        .sort((a,b) => (stem(b.name) === name)-(stem(a.name) === name))[0] ?? null;
}
const parentOf = pom => { const block = /<parent>([\s\S]*?)<\/parent>/.exec(withoutComments(pom))?.[1];
    return block ? {artifact:tag(block,'artifactId'),version:tag(block,'version')} : null; };
const lineOf = (text, part) => text.split('\n').findIndex(line => line.includes(part))+1;

// Libraries in the output of dependency:tree. Test libraries are left out, as in the checks of Snyk.
const libraries = tree => new Set([...tree.matchAll(/([\w.-]+):([\w.-]+):[\w-]+:(?:[\w.-]+:)?([\w.-]+):(compile|runtime|provided|system)\b/g)].map(([,group,name,version]) => group+'/'+name+'@'+version));

const advice = [[/^(259|321|798)$/,'Move the value to the secret store and read it from the configuration. If it is only a test value, a person can ignore it in Snyk with a reason.'],
    [/^(295|297)$/,'Use the default certificate check, or a trust store with the needed certificate.'],
    [/^(22|23|36|73)$/,'Check the path against an allowed folder before it is used.'],[/^(89|564)$/,'Use query parameters instead of joining text into SQL.'],
    [/^(79|80)$/,'Encode the value before it is written to the page.'],[/^918$/,'Allow only known addresses for this call.'],
    [/^(326|327|328|916)$/,'Use a current algorithm, for example SHA-256 or AES-GCM.'],[/^(117|532)$/,'Do not log this value, or clean it first.'],
    [/^(502)$/,'Accept only known types when the data is read.'],[/^611$/,'Turn off external entities in the XML parser.']];
// Snyk writes a problem in the code as a comment on the line of the merge request.
function codeComment(note) {
    const body = note.body.replace(/\r/g,''), cwes = [...new Set([...body.matchAll(/CWE-(\d+)/g)].map(match => match[1]))];
    const plain = body.replace(/<[^>]*>/g,'').replace(/&nbsp;/g,' ').split('\n').map(line => line.replace(/^#+\s*/,'').trim()).filter(Boolean);
    return {title:plain[0]?.slice(0,200) ?? 'Problem in the code',severity:/severity-(critical|high|medium|low)/.exec(body)?.[1] ?? 'unknown',
        text:plain[1]?.slice(0,400) ?? '',cwes:cwes.map(one => 'CWE-'+one),file:note.position.new_path,line:note.position.new_line ?? note.position.old_line,
        added:Boolean(note.position.new_line && !note.position.old_line),sha:note.position.head_sha,
        advice:cwes.map(one => advice.find(([rule]) => rule.test(one))?.[1]).find(Boolean) ?? 'Correct this line. If it is a false alarm, a person can ignore it in Snyk with a reason.'};
}

const kinds = {security:'libraries',code:'code',license:'licences'};
// The newest check of each kind on one commit.
function checksOf(statuses) {
    const newest = new Map();
    for (const one of [...statuses].sort((a,b) => (a.id ?? 0)-(b.id ?? 0))) {
        const kind = /^(security|code|license)\/snyk\b/.exec(one.name)?.[1] ?? (/jenkins/i.test(one.name) ? 'jenkins' : null);
        if (kind) newest.set(kind,{kind,name:kinds[kind] ?? 'Jenkins',status:one.status,text:one.description ?? '',url:one.target_url ?? ''});
    }
    const all = [...newest.values()], checks = all.filter(one => one.kind !== 'jenkins'), has = (...values) => checks.some(one => values.includes(one.status));
    return {checks,jenkins:all.find(one => one.kind === 'jenkins')?.status ?? null,
        status:has('failed') ? 'failed' : has('canceled') ? 'error' : has('running','pending','created') ? 'running' : checks.length ? 'passed' : 'none'};
}

function snykChecks({snyk,deploy,jira,fixes}, {get = fetch,run = exec,wait = ms => new Promise(done => setTimeout(done,ms)),mvn = findCommand('mvn')} = {}) {
    validate(snyk);
    const secret = (file, name) => { const value = parseEnv(readFileSync(file,'utf8'))[name]?.trim(); if (!value) throw stop(name+' is missing'); return value; };
    async function ask(name, url, headers, options) {
        for (let attempt = 0; ; attempt++) {
            let response;
            try { response = await get(url,{headers:{accept:'application/json',...headers},redirect:'error',signal:AbortSignal.timeout(30000),...options}); }
            catch (error) { throw stop(name+' did not answer'+(/timeout/i.test(error.name) ? ' in time' : '')); }
            if (response.status === 429 && attempt < 2) { await wait(Math.min(Number(response.headers.get('retry-after')) || 5,30)*1000); continue; }
            if (response.status === 404) return null;
            if (!response.ok) throw stop(name+' HTTP '+response.status);
            return response;
        }
    }
    const json = async (...args) => { const response = await ask(...args); return response && response.json(); };
    const version = 'version=2024-10-15';
    const snykGet = path => json('Snyk',new URL(path,snyk.url).href,{authorization:'token '+secret(snyk.envFile,snyk.tokenName)});
    // This address needs POST for its filters. It reads and changes nothing.
    const projectIssues = async project => (await json('Snyk',new URL('/v1/org/'+snyk.org+'/project/'+project+'/aggregated-issues',snyk.url).href,
        {authorization:'token '+secret(snyk.envFile,snyk.tokenName),'content-type':'application/json'},
        {method:'POST',body:JSON.stringify({includeDescription:false,filters:{}})}))?.issues ?? null;
    const jiraGet = path => { const env = parseEnv(readFileSync(jira.envFile,'utf8'));
        return json('Jira',jira.origin+'/rest/api/3/'+path,{authorization:'Basic '+Buffer.from((env.ATLASSIAN_EMAIL || env.JIRA_EMAIL)+':'+env.JIRA_PAT).toString('base64')}); };
    // Only GET is possible here.
    const gitlab = (project, path) => { if (!deploy) throw stop('GitLab is not configured');
        return ask('GitLab',new URL('api/v4/projects/'+id(project)+'/'+path,deploy.url).href,{'PRIVATE-TOKEN':secret(deploy.envFile,deploy.tokenName)}); };
    const git = async (...args) => { const response = await gitlab(...args); return response && response.json(); };
    const raw = async (project, file, ref) => { const response = await gitlab(project,'repository/files/'+id(file)+'/raw?ref='+id(ref)); return response && response.text(); };
    async function pages(project, path) {
        const all = [];
        for (let page = 1; page <= 10; page++) {
            const part = await git(project,path+(path.includes('?') ? '&' : '?')+'per_page=100&page='+page) ?? [];
            all.push(...part);
            if (part.length < 100) break;
        }
        return all;
    }
    async function each(list, job, size = 8) {
        let next = 0;
        await Promise.all(Array.from({length:Math.min(size,list.length)},async () => { while (next < list.length) await job(list[next++]); }));
    }
    const browse = key => jira.origin+'/browse/'+key;
    const isReport = card => card.source === 'Incident Board' && card.reporter === snyk.reporter && /^[A-Z][A-Z_0-9]*-\d+$/.test(card.identity);

    // The work tickets linked to a report, and the open merge requests of their sub-tasks. Jira and GitLab only.
    async function follow(key) {
        // The status of the report does not matter: it can count as done while the fix still waits for a review.
        const issue = await jiraGet('issue/'+key+'?fields=issuelinks');
        if (!issue) return {tickets:[],mrs:[]};
        const linked = [...new Set((issue.fields.issuelinks ?? []).map(link => (link.inwardIssue ?? link.outwardIssue)?.key))].filter(one => one?.startsWith(snyk.project+'-'));
        const tickets = [], mrs = [];
        for (const one of linked.slice(0,10)) {
            const found = await jiraGet('issue/'+one+'?fields=summary,status,subtasks');
            if (!found) continue;
            tickets.push({key:one,summary:found.fields.summary,status:found.fields.status?.name,url:browse(one)});
            if (!deploy) continue;
            await each((found.fields.subtasks ?? []).filter(sub => safe(sub.fields?.summary)),async sub => {
                const component = sub.fields.summary, own = new RegExp('(?<![\\w-])'+sub.key+'(?!\\d)');
                for (const mr of await pages(deploy.services+'/'+component,'merge_requests?state=opened')) if (own.test(mr.source_branch))
                    mrs.push({component,iid:mr.iid,url:mr.web_url,title:mr.title,target:mr.target_branch,sha:mr.sha,ticket:sub.key});
            },4);
        }
        return {tickets,mrs:mrs.sort((a,b) => a.component.localeCompare(b.component) || a.iid-b.iid)};
    }
    async function state({component,iid,sha}) {
        const project = deploy.services+'/'+component, mr = sha ? null : await git(project,'merge_requests/'+iid);
        const commit = sha ?? mr?.sha;
        if (!commit) throw stop('merge request !'+iid+' was not found');
        return {...(mr && {mr:mr.state}),sha:commit,...checksOf(await pages(project,'repository/commits/'+commit+'/statuses'))};
    }

    // What the shared parent and the service say about one library.
    const parentPom = () => snyk.parent && deploy ? raw(snyk.parent.project,'pom.xml',snyk.parent.branch ?? 'master') : null;
    // The parent as the service uses it now, from its release tag.
    const usedParent = async xml => { const parent = parentOf(xml ?? ''), artifact = nameOf(snyk.parent?.project ?? '');
        return parent?.version && parent.artifact === artifact ? raw(snyk.parent.project,'pom.xml',artifact+'-'+parent.version).catch(() => null) : null; };
    function route(pkg, current, needed, parentXml, serviceXml, usedXml) {
        if (!serviceXml) return {way:'unknown',text:'No pom.xml was found, so the version is set in the service itself.'};
        const artifact = nameOf(snyk.parent?.project ?? ''), parent = parentOf(serviceXml), own = setting(serviceXml,pkg,current);
        const uses = Boolean(parentXml) && parent?.artifact === artifact, shared = uses ? setting(parentXml,pkg,current) : null;
        const inUse = own ?? (uses && usedXml ? setting(usedXml,pkg,current) : null);
        if (needed && inUse && compare(inUse.value,needed) >= 0) return {way:own ? 'service' : 'parent',ready:true,done:true,text:'Nothing to change here: the branch already has '+inUse.name+' = '+inUse.value+
            (own ? '' : ' through '+artifact+' '+parent.version)+'. Snyk still shows '+current+'. Check again after its next scan.'};
        if (own && (!needed || compare(own.value,needed) < 0)) return {way:'service',text:'The service sets '+own.name+' = '+own.value+' itself'+(shared ?
            ', and that wins over '+artifact+'. Remove it and use the parent.' : '. Raise it there'+(needed ? ' to '+needed : '')+'.')};
        if (!uses) return {way:'service',text:'The service does not use '+(artifact || 'a shared parent')+'. Raise the version in the service'+(needed ? ' to '+needed : '')+'.'};
        if (!shared) return {way:'unknown',text:artifact+' does not set this library by name. It comes from another library or from an imported list of versions. Check dependency:tree.'};
        const ready = needed && compare(shared.value,needed) >= 0;
        return {way:'parent',ready:Boolean(ready),text:ready ? artifact+' already has '+shared.name+' = '+shared.value+' on '+(snyk.parent.branch ?? 'master')+
            '. The service uses '+artifact+' '+parent.version+'. Raise the parent version in the service.' :
            'Raise '+shared.name+' in '+artifact+' from '+shared.value+(needed ? ' to '+needed : '')+', release it, then raise the parent version in the service.'};
    }

    // Does each reported problem still exist, where, and what solves it?
    async function report(key) {
        const issue = await jiraGet('issue/'+key+'?fields=description');
        const wanted = parseReport(lines(issue?.fields.description));
        if (!wanted.length) throw stop('the ticket lists no Snyk projects');
        const services = new Map(), parentXml = await Promise.resolve(parentPom()).catch(() => null);
        await each(wanted,async one => {
            const [about,found] = await Promise.all([snykGet('/rest/orgs/'+snyk.org+'/projects/'+one.id+'?'+version),projectIssues(one.id)]);
            const at = about?.data.attributes, path = at?.name.split(/[(:]/)[0] ?? one.repository;
            if (!services.has(path)) services.set(path,{component:nameOf(path),path,branch:at?.target_reference ?? null,files:0,open:0,gone:0,ignored:0,unknown:0,libraries:new Map()});
            const service = services.get(path);
            service.files++;
            for (const {id:issueId,pkg,version:reported} of one.issues) {
                const now = found?.find(entry => entry.id === issueId);
                // An inactive or removed project is not scanned, so a missing issue proves nothing there.
                if (!now && (!found || at?.status !== 'active')) { service.unknown++; continue; }
                if (!now) { service.gone++; continue; }
                service[now.isIgnored ? 'ignored' : 'open']++;
                if (now.isIgnored) continue;
                const current = now.pkgVersions?.[0] ?? reported, name = groupOf(pkg)+'@'+current;
                if (!service.libraries.has(name)) service.libraries.set(name,{group:groupOf(pkg),version:current,names:new Set,ids:new Map,pkg});
                const library = service.libraries.get(name);
                library.names.add(nameOf(pkg));
                library.ids.set(issueId,{severity:now.issueData?.severity,title:now.issueData?.title,fixed:fixedVersion(current,now.fixInfo?.fixedIn ?? [])});
            }
        },6);
        const found = await Promise.all([...services.values()].map(async service => {
            let xml = null, used = null, gap;
            if (service.libraries.size && deploy) try { xml = await raw(service.path,'pom.xml',service.branch ?? 'HEAD'); used = await usedParent(xml); } catch (error) { gap = error.reason; }
            return {...service,libraries:[...service.libraries.values()].map(({names,ids,pkg,...one}) => {
                const all = [...ids].map(([issueId,value]) => ({id:issueId,...value})).sort(bySeverity), fixed = highest(all.map(value => value.fixed));
                return {...one,names:[...names].sort(),issues:all,fixed,unfixed:all.filter(value => !value.fixed).length,
                    ...(gap || !deploy ? {way:'unknown',text:'GitLab could not be read'+(gap ? ': '+gap : '')+'.'} : route(pkg,one.version,fixed,parentXml,xml,used))};
            })};
        }));
        const {tickets} = await follow(key), possible = [];
        if (!tickets.length) {
            const ids = [...new Set(wanted.flatMap(one => one.issues.map(entry => entry.id)))].slice(0,10);
            if (ids.length) for (const one of (await jiraGet('search/jql?fields=summary,status&maxResults=5&jql='+id('project = '+snyk.project+' AND ('+
                ids.map(value => 'text ~ "\\"'+value+'\\""').join(' OR ')+') ORDER BY updated DESC')))?.issues ?? [])
                possible.push({key:one.key,summary:one.fields.summary,status:one.fields.status?.name,url:browse(one.key)});
        }
        const sum = field => found.reduce((total,one) => total+one[field],0);
        return {kind:'report',key,open:sum('open'),gone:sum('gone'),ignored:sum('ignored'),unknown:sum('unknown'),
            services:found.sort((a,b) => b.open-a.open || a.component.localeCompare(b.component)),tickets,possible};
    }

    // The library versions that Maven really chooses. It needs only the pom files, so no code is copied.
    async function resolve(project, sha) {
        const files = (await pages(project,'repository/tree?recursive=true&ref='+sha)).filter(one => one.type === 'blob' && /(^|\/)pom\.xml$/.test(one.path)).map(one => one.path);
        if (!files.includes('pom.xml')) throw stop('the project has no pom.xml, so its libraries cannot be compared');
        if (files.some(path => path.split('/').some(part => part === '..' || part === '')) || files.length > 200) throw stop('unexpected pom files');
        const folder = mkdtempSync(join(tmpdir(),'im-snyk-'));
        try {
            await each(files,async path => {
                mkdirSync(dirname(join(folder,'code',path)),{recursive:true});
                writeFileSync(join(folder,'code',path),await raw(project,path,sha));
            });
            const out = join(folder,'tree.txt');
            const {code,timedOut} = await run(mvn,['-B','-ntp','-q','org.apache.maven.plugins:maven-dependency-plugin:3.6.1:tree','-DappendOutput=true','-DoutputFile='+out],
                {cwd:join(folder,'code'),env:{...baseEnv(),...(fixes?.javaHome && {JAVA_HOME:fixes.javaHome})},timeout:240000});
            if (code !== 0) throw stop(timedOut ? 'Maven did not finish in time' : 'Maven could not resolve the libraries. Is the VPN on?');
            return libraries(readFileSync(out,'utf8'));
        } finally { rmSync(folder,{recursive:true,force:true}); }
    }
    async function known(list) {
        const found = new Map();
        await each(list,async one => {
            const reply = await snykGet('/rest/orgs/'+snyk.org+'/packages/'+id('pkg:maven/'+one)+'/issues?'+version+'&limit=1000');
            const at = one.lastIndexOf('@'), pkg = one.slice(0,at), current = one.slice(at+1);
            for (const {id:issueId,attributes:a} of reply?.data ?? []) if (a.type === 'package_vulnerability') {
                const fixes = (a.coordinates ?? []).flatMap(where => (where.remedies ?? []).flatMap(remedy => String(remedy.details?.upgrade_package ?? '').split(','))).map(value => value.trim()).filter(Boolean);
                found.set(issueId,{id:issueId,pkg,version:current,title:a.title,severity:a.effective_severity_level,fixed:fixedVersion(current,fixes)});
            }
        });
        return found;
    }
    async function lastChange(project, file, line, ref) {
        if (!line) return null;
        const [part] = await git(project,'repository/files/'+id(file)+'/blame?ref='+ref+'&range[start]='+line+'&range[end]='+line) ?? [];
        return part && {sha:part.commit.id.slice(0,8),title:part.commit.message.split('\n')[0].slice(0,200)};
    }
    // The change in the poms of the merge request that brought this version.
    async function origin(project, base, head, issue, before) {
        const [old,next] = await Promise.all([raw(project,'pom.xml',base),raw(project,'pom.xml',head)]);
        const [was,now] = [parentOf(old ?? ''),parentOf(next ?? '')], own = setting(next ?? '',issue.pkg,issue.version), earlier = setting(old ?? '',issue.pkg,issue.version);
        const commit = part => lastChange(project,'pom.xml',lineOf(next,part),head).catch(() => null);
        if (own && own.value !== earlier?.value) return {text:own.name+' '+(earlier ? earlier.value+' → ' : '')+own.value+' in pom.xml',commit:await commit('<'+own.name+'>')};
        if (was && now && was.version !== now.version) {
            const at = /<parent>[\s\S]*?<\/parent>/.exec(next), line = at ? next.slice(0,at.index).split('\n').length-1+lineOf(at[0],'<version>') : 0;
            let detail = '';
            if (now.artifact === nameOf(snyk.parent?.project ?? '')) {
                const xml = await raw(snyk.parent.project,'pom.xml',now.artifact+'-'+now.version).catch(() => null), set = xml && setting(xml,issue.pkg,issue.version);
                if (set?.value === issue.version) detail = ', which sets '+set.name+' = '+set.value;
            }
            return {text:now.artifact+' '+was.version+' → '+now.version+' in pom.xml'+detail,commit:await lastChange(project,'pom.xml',line,head).catch(() => null)};
        }
        return {text:(before ? nameOf(issue.pkg)+' '+before+' → '+issue.version : nameOf(issue.pkg)+' '+issue.version+' is new')+'. The exact line was not found.',commit:null};
    }
    async function libraryProblems(project, base, head) {
        if (!mvn) throw stop('mvn was not found on this computer, so the libraries cannot be compared');
        // One after the other, because both use the same local Maven repository.
        const before = await resolve(project,base), after = await resolve(project,head);
        const [added,removed] = [[...after].filter(one => !before.has(one)),[...before].filter(one => !after.has(one))];
        const [now,then] = await Promise.all([known(added),known(removed)]);
        const introduced = [...now.values()].filter(one => !then.has(one.id)).sort(bySeverity);
        const existing = [...now.values()].filter(one => then.has(one.id));
        // Without a new problem the cause can only be an older one, so the unchanged libraries are read as well.
        if (!introduced.length) existing.push(...(await known([...after].filter(one => before.has(one)))).values());
        const parentXml = await Promise.resolve(parentPom()).catch(() => null), serviceXml = await raw(project,'pom.xml',head), usedXml = await usedParent(serviceXml);
        for (const one of introduced.slice(0,20)) {
            const old = removed.find(value => value.startsWith(one.pkg+'@'));
            one.before = old ? old.slice(one.pkg.length+1) : null;
            one.change = await origin(project,base,head,one,one.before);
            one.advice = one.fixed ? route(one.pkg,one.version,one.fixed,parentXml,serviceXml,usedXml).text : 'There is no fixed version yet. A person decides whether to wait, go back to '+(one.before ?? 'the earlier version')+' or ignore it in Snyk.';
        }
        return {introduced,existing:existing.sort(bySeverity).slice(0,40),existingCount:existing.length,solved:[...then.keys()].filter(one => !now.has(one)).length,compared:added.length};
    }
    async function codeProblems(project, iid, head, link) {
        const notes = (await pages(project,'merge_requests/'+iid+'/notes')).filter(note => note.type === 'DiffNote' && note.position && !note.resolved && /snyk/i.test(note.author?.name+' '+note.author?.username));
        const scanned = /\/project\/([0-9a-f-]{36})\//.exec(link)?.[1];
        let known = null, branch = null;
        if (scanned && uuid.test(scanned)) try {
            const [list,about] = await Promise.all([snykGet('/rest/orgs/'+snyk.org+'/issues?'+version+'&limit=100&type=code&status=open&scan_item.type=project&scan_item.id='+scanned),snykGet('/rest/orgs/'+snyk.org+'/projects/'+scanned+'?'+version)]);
            known = (list?.data ?? []).map(({attributes:a}) => ({title:a.title,file:a.coordinates?.[0]?.representations?.[0]?.sourceLocation?.file}));
            branch = about?.data.attributes.target_reference ?? null;
        } catch { /* the comparison is then left out */ }
        const problems = await Promise.all(notes.map(async note => {
            const one = codeComment(note), same = known?.some(entry => entry.file === one.file && one.title.startsWith(entry.title));
            const commit = await lastChange(project,one.file,one.line,one.sha).catch(() => null);
            return {...one,older:one.sha !== head,isNew:one.added && !same,where:same ? 'already on '+branch : one.added ? 'new in this merge request' : 'on a line that this merge request did not add',
                change:{text:one.file+':'+one.line,commit}};
        }));
        return {introduced:problems.filter(one => one.isNew).sort(bySeverity),existing:problems.filter(one => !one.isNew).sort(bySeverity),branch};
    }
    // Why the check failed. "sha" explains an earlier commit of the same merge request.
    async function mergeRequest({component,iid,sha}) {
        if (!safe(component) || !Number.isSafeInteger(iid)) throw stop('invalid merge request');
        const project = deploy.services+'/'+component, mr = await git(project,'merge_requests/'+iid);
        if (!mr?.diff_refs?.base_sha) throw stop('merge request !'+iid+' could not be read');
        const head = sha ?? mr.sha, base = mr.diff_refs.base_sha, now = await state({component,iid,sha:head});
        const result = {kind:'merge request',component,iid,url:mr.web_url,sha:head,target:mr.target_branch,...now,gaps:[]};
        const failed = kind => now.checks.find(one => one.kind === kind && one.status === 'failed');
        if (failed('security')) try { result.libraries = await libraryProblems(project,base,head); } catch (error) { result.gaps.push('Libraries: '+(error.reason ?? 'the comparison failed')+'. Open the check in Snyk.'); }
        if (failed('code')) try {
            result.code = await codeProblems(project,iid,head,failed('code').url);
            if (!result.code.introduced.length && !result.code.existing.length) result.gaps.push('Code: Snyk left no comment on a line. Open the check in Snyk.');
        } catch (error) { result.gaps.push('Code: '+(error.reason ?? 'the comments could not be read')+'. Open the check in Snyk.'); }
        if (failed('license')) result.gaps.push('Licences: open the check in Snyk.');
        return result;
    }
    return {isReport,follow,state,report,mergeRequest};
}

// Plain text of a result for the evidence of an analysis.
function describe(result) {
    if (!result) return '';
    const ticket = one => one.key+' ('+one.status+') '+one.summary;
    if (result.kind === 'report') return ['Snyk now: '+result.open+' open, '+result.gone+' solved, '+result.ignored+' ignored, '+result.unknown+' not known.',
        ...result.services.flatMap(one => [one.component+' ('+(one.branch ?? 'unknown branch')+'): '+one.open+' open, '+one.gone+' solved',
            ...one.libraries.map(lib => '  '+lib.group+' ['+lib.names.join(', ')+'] '+lib.version+', fixed in '+(lib.fixed ?? 'no version yet')+'. '+lib.text+' '+lib.issues.map(issue => issue.id).join(' '))]),
        'Work tickets: '+(result.tickets.map(ticket).join('; ') || (result.possible.length ? 'none linked, possibly '+result.possible.map(ticket).join('; ') : 'none found'))].join('\n');
    const list = (name, part) => part ? [...part.introduced.map(one => name+' new in the merge request: '+one.severity+' '+one.title+(one.pkg ? ' '+one.pkg+' '+one.version+', fixed in '+(one.fixed ?? 'no version yet')+' '+one.id : '')+
        '. Change: '+one.change.text+(one.change.commit ? ' (commit '+one.change.commit.sha+')' : '')+'. '+one.advice),
    ...part.existing.slice(0,10).map(one => name+' already there before: '+one.severity+' '+one.title+' '+(one.pkg ? one.pkg+' '+one.version : one.file+':'+one.line))] : [];
    return ['Snyk check of '+result.component+' !'+result.iid+' at '+result.sha.slice(0,8)+': '+result.status+', Jenkins '+(result.jenkins ?? 'unknown'),
        ...list('Library',result.libraries),...list('Code',result.code),...result.gaps].join('\n');
}

module.exports = {snykChecks,validate,parseReport,lines,compare,fixedVersion,setting,libraries,codeComment,checksOf,describe};
