'use strict';

// From a tested proposal to a test environment. Each step is one click of a person: change the local branch,
// commit and open the merge request, publish the built version. Production environments are refused here.
const {mkdtempSync,rmSync} = require('node:fs');
const {join} = require('node:path');
const {tmpdir} = require('node:os');
const {exec, baseEnv} = require('./fix.cjs');

const stop = reason => Object.assign(Error(reason),{reason});
const versionLine = /^(version:\s*)(["']?)([^\s"'#]+)\2(.*)$/m;
const id = encodeURIComponent;

function delivery({repositories,deploy,environments,production,develop:shared = 'develop'}, {gitlab,builds,commit,pods}, {run = exec,wait = ms => new Promise(done => setTimeout(done,ms))} = {}) {
    // Output of git can hold the address with its credentials, so it is never shown.
    function local(work) {
        const root = join(repositories,work.component);
        const git = async (args, timeout = 60000) => run('git',['-C',root,...args],{env:baseEnv(),timeout});
        const read = async (...args) => {
            const {code,out} = await git(args);
            if (code !== 0) throw stop('git '+args[0]+' failed in '+root);
            return out.split('\n').filter(line => !/^(warning|hint):/.test(line)).join('\n').replace(/\n$/,'');
        };
        return {root,git,read};
    }
    async function checkRepository(work, {read}) {
        const address = (await read('remote','get-url','origin')).trim().replace(/\.git$/,'').toLowerCase();
        if (!address.endsWith('/'+(deploy.services+'/'+work.component).toLowerCase())) throw stop('the local folder is another repository');
    }
    const branchOf = ({git}) => git(['symbolic-ref','--short','HEAD']).then(({code,out}) => code === 0 ? out.trim() : '');
    async function changed(work, {read}) {
        const tracked = (await read('diff','--name-only','HEAD')).split('\n');
        const added = (await read('ls-files','--others','--exclude-standard')).split('\n').filter(path => work.local?.patched?.includes(path));
        return [...new Set([...tracked,...added])].filter(Boolean).sort();
    }

    // Applies the patches to a clean branch. Own changes of the person are never stashed or overwritten.
    async function change(work, patches, save) {
        const repo = local(work);
        await checkRepository(work,repo);
        const paths = patches.map(one => one.path), patched = [...new Set(patches.flatMap(({diff}) => [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map(match => match[1])))];
        const from = await branchOf(repo);
        const finish = async () => {
            work.local = {root:repo.root,patched:[...new Set([...(work.local?.patched ?? []),...patched])],at:Date.now(),...(from !== work.hotfix && {from})};
            work.local.files = await changed(work,repo);
            save();
        };
        // After the merge request the person edits the branch, so only the list of changed files is read.
        if (work.mr) {
            if (from !== work.hotfix) throw stop('switch '+repo.root+' to '+work.hotfix+' first');
            return finish();
        }
        if (from === work.hotfix && (await repo.git(['apply','--reverse','--check',...paths])).code === 0) return finish();
        const own = (await repo.read('status','--porcelain','--untracked-files=no')).split('\n').filter(Boolean);
        if (own.length) throw stop('commit or stash your own changes in '+repo.root+' first: '+own.slice(0,5).map(line => line.slice(3)).join(', '));
        if (from !== work.hotfix) {
            if ((await repo.git(['fetch','-q','origin',work.hotfix+':refs/remotes/origin/'+work.hotfix],120000)).code !== 0) throw stop(work.hotfix+' could not be read from GitLab');
            if ((await repo.git(['switch','-q',work.hotfix])).code !== 0) throw stop('git could not switch to '+work.hotfix);
        }
        if ((await repo.git(['apply','--check',...paths])).code !== 0) throw stop('the change does not fit the code on '+work.hotfix);
        await repo.read('apply',...paths);
        await finish();
    }

    // Commits what the person saw in the list, pushes only the fix branch and opens the merge request.
    async function submit(work, message, shown, save) {
        const repo = local(work);
        await checkRepository(work,repo);
        if (await branchOf(repo) !== work.hotfix) throw stop(repo.root+' is not on '+work.hotfix);
        const files = await changed(work,repo);
        if (files.join('\n') !== [...shown].sort().join('\n')) {
            work.local.files = files;
            save();
            throw stop('the files have changed. Check the new list and click again');
        }
        if (files.length) {
            await repo.read('add','--',...files);
            await repo.read('commit','-q','-m',message);
            work.local.files = [];
        }
        const remote = 'refs/remotes/origin/'+work.hotfix;
        if ((await repo.git(['fetch','-q','origin',work.hotfix+':'+remote],120000)).code !== 0) throw stop(work.hotfix+' could not be read from GitLab');
        const [behind,ahead] = (await repo.read('rev-list','--left-right','--count',remote+'...HEAD')).split(/\s+/).map(Number);
        if (behind) throw stop('GitLab has newer commits on '+work.hotfix+'. Pull them first');
        const sha = await repo.read('rev-parse','HEAD');
        if (sha === work.base) throw stop('there is no commit on '+work.hotfix+' yet');
        const service = deploy.services+'/'+work.component;
        if (ahead) {
            // Only builds after this push count.
            const earlier = work.mr ? (await builds(work.component)).filter(one => one.branch === 'MR-'+work.mr.iid).map(one => one.number) : [];
            work.after = Math.max(0,...earlier);
            // The published develop does not have this commit yet.
            delete work.build;
            delete work.develop;
            save();
            if ((await repo.git(['push','-q','origin','HEAD:refs/heads/'+work.hotfix],120000)).code !== 0) throw stop('GitLab refused the push. The commit is on your computer');
        }
        work.sha = sha;
        save();
        const open = await gitlab(service,'merge_requests?state=opened&source_branch='+id(work.hotfix)+'&target_branch='+id(work.releaseBranch));
        const mr = open?.[0] ?? await gitlab(service,'merge_requests','POST',{source_branch:work.hotfix,target_branch:work.releaseBranch,
            title:message.split('\n')[0].slice(0,250),description:message+'\n\n'+[work.bugUrl,work.subUrl].join('\n')});
        work.mr = {iid:mr.iid,url:mr.web_url,title:mr.title};
        save();
    }

    const targetOf = running => running.find(one => environments.includes(one.environment));
    function allowed(environment) {
        const project = deploy.projects[environment];
        if (!project || !environments.includes(environment) || production.includes(environment) ||
            production.some(name => deploy.projects[name] === project)) throw stop('publishing to '+environment+' is not allowed');
        return project;
    }

    // Merges the fix branch into the newest shared branch and pushes it. The merge happens in a temporary copy, so
    // the folder of the person stays as it is. follow() publishes the build that contains the merge.
    async function develop(work, environment, save) {
        allowed(environment);
        if (work.build?.result !== 'SUCCESS') throw stop('there is no successful build of the fix yet');
        const repo = local(work), remote = 'refs/remotes/origin/';
        await checkRepository(work,repo);
        const update = async () => { if ((await repo.git(['fetch','-q','origin',...[shared,work.hotfix].map(name => '+refs/heads/'+name+':'+remote+name)],120000)).code !== 0)
            throw stop(shared+' or '+work.hotfix+' could not be read from GitLab'); };
        await update();
        const inside = async (commit, branch) => (await repo.git(['merge-base','--is-ancestor',commit,branch])).code === 0;
        if (!await inside(work.sha,remote+work.hotfix)) throw stop(work.hotfix+' in GitLab does not contain your commit');
        const already = await inside(remote+work.hotfix,remote+shared);
        if (!already) {
            const folder = mkdtempSync(join(tmpdir(),'im-merge-')), copy = join(folder,'code');
            const git = (...args) => run('git',['-C',copy,...args],{env:baseEnv(),timeout:120000});
            try {
                await repo.read('worktree','add','-q','--detach',copy,remote+shared);
                if ((await git('merge','-q','--no-ff','-m',"Merge branch '"+work.hotfix+"' into "+shared,remote+work.hotfix)).code !== 0) {
                    const files = (await git('diff','--name-only','--diff-filter=U')).out.split('\n').filter(Boolean);
                    throw stop(files.length ? work.hotfix+' conflicts with '+shared+' in '+files.slice(0,5).join(', ')+'. Merge it yourself. Nothing was pushed' :
                        'git could not merge '+work.hotfix+' into '+shared+'. Nothing was pushed');
                }
                if ((await git('push','-q','origin','HEAD:refs/heads/'+shared)).code !== 0) throw stop('GitLab refused the push to '+shared+'. Nothing was changed there. Try again');
            } finally {
                await repo.git(['worktree','remove','--force',copy]);
                rmSync(folder,{recursive:true,force:true});
            }
            await update();
        }
        work.develop = {environment,branch:shared,already,sha:(await repo.read('rev-parse',remote+shared)).trim(),status:'building',at:Date.now()};
        save();
        // The own local branch follows only when nothing can be lost.
        if (await branchOf(repo) !== shared) await repo.git(['fetch','-q','.',remote+shared+':refs/heads/'+shared]);
        else if (!(await repo.read('status','--porcelain','--untracked-files=no'))) await repo.git(['merge','-q','--ff-only',remote+shared]);
    }
    const busy = work => ['building','publishing'].includes(work.develop?.status);
    async function followDevelop(work, save) {
        const wanted = work.develop, service = deploy.services+'/'+work.component;
        const list = (await builds(work.component)).filter(one => one.branch === wanted.branch).sort((a,b) => b.number-a.number).slice(0,8);
        const found = [];
        for (const one of list) {
            const sha = await commit(work.component,one);
            // A build that has just started may not know its commit yet.
            if (!sha) { if (one.building) continue; break; }
            if (sha !== wanted.sha && (await gitlab(service,'repository/merge_base?'+[wanted.sha,sha].map(ref => 'refs[]='+id(ref)).join('&')))?.id !== wanted.sha) break;
            found.push(one);
        }
        const best = found.find(one => !one.building && one.result === 'SUCCESS') ?? found.find(one => one.building) ?? found[0];
        if (!best) return;
        wanted.build = {number:best.number,version:best.displayName,result:best.building ? 'RUNNING' : best.result,url:best.url,at:best.timestamp};
        if (best.building) return;
        if (best.result !== 'SUCCESS') { wanted.status = 'failed'; return; }
        wanted.status = 'publishing';
        save();
        try { await publish(work,wanted.environment,save,wanted.build); wanted.status = 'done'; }
        catch (error) {
            // Without a clear reason it is a connection problem and the next round tries again.
            if (!error.reason) throw error;
            Object.assign(wanted,{status:'stopped',reason:error.reason});
        }
    }
    async function publish(work, environment, save, build = work.build) {
        const project = allowed(environment);
        if (build?.result !== 'SUCCESS') throw stop('there is no successful build yet');
        const {version} = build, path = work.component+'/release-data.yaml';
        const fileOn = ref => gitlab(project,'repository/files/'+id(path)+'?ref='+id(ref));
        const contentOf = file => Buffer.from(file.content,'base64').toString('utf8');
        const file = await fileOn('master'), content = file && contentOf(file), previous = versionLine.exec(content ?? '')?.[3];
        if (!previous) throw stop('the version file of '+environment+' could not be read');
        const publishing = {environment,version,previous,at:Date.now(),status:'merged',mergedAt:Date.now()};
        if (previous === version) { work.publish = {...publishing,previous:work.publish?.previous ?? previous,before:[]}; return save(); }
        const before = await pods(work.component,environment,Date.now()-15*60000,Date.now()).catch(() => []);
        const branch = ('update-'+work.component+'-'+version).replace(/[^\w.-]+/g,'-');
        const updated = content.replace(versionLine,(all,name,quote,old,rest) => name+quote+version+quote+rest);
        if (!await gitlab(project,'repository/branches/'+id(branch))) await gitlab(project,'repository/commits','POST',{branch,start_branch:'master',
            commit_message:'chore: bump '+work.component+' to '+version+' on '+environment,actions:[{action:'update',file_path:path,content:updated,last_commit_id:file.last_commit_id}]});
        else if (versionLine.exec(contentOf(await fileOn(branch)))?.[3] !== version) throw stop('branch '+branch+' already exists with another version');
        const open = await gitlab(project,'merge_requests?state=opened&source_branch='+id(branch)+'&target_branch=master');
        const mr = open?.[0] ?? await gitlab(project,'merge_requests','POST',{source_branch:branch,target_branch:'master',remove_source_branch:true,
            title:'Bump '+work.component+' to '+version+' ('+environment+')',description:'Update `'+path+'` from `'+previous+'` to `'+version+'`. '+work.bugUrl});
        work.publish = {...publishing,status:'merging',mergedAt:undefined,before,project,iid:mr.iid,url:mr.web_url};
        save();
        // GitLab needs a moment before it accepts the merge.
        for (let i = 0; i < 20; i++) {
            const now = await gitlab(project,'merge_requests/'+mr.iid);
            if (now.state === 'merged') return;
            if (/^(ci_still_running|ci_must_pass|mergeable)$/.test(now.detailed_merge_status ?? '')) try {
                await gitlab(project,'merge_requests/'+mr.iid+'/merge','PUT',{auto_merge:true,merge_when_pipeline_succeeds:true,should_remove_source_branch:true,sha:now.sha});
                return;
            } catch { /* tried again */ }
            await wait(1500);
        }
        work.publish.manual = true;
        save();
    }

    // The last published version is that of the fix branch or of the shared branch with the fix.
    const current = work => Boolean(work.publish) && [work.build?.version,work.develop?.build?.version].includes(work.publish.version);
    const setOf = name => name.replace(/-[^-]+$/,'');
    // Reads the state of the build and of the deployment. Changes nothing outside.
    async function follow(work, save) {
        const before = JSON.stringify([work.build,work.publish,work.develop]);
        if (work.mr && (!work.build || !busy(work) && !current(work))) {
            const newest = (await builds(work.component)).filter(one => one.branch === 'MR-'+work.mr.iid && one.number > (work.after ?? 0))
                .sort((a,b) => b.number-a.number)[0];
            if (newest) work.build = {number:newest.number,version:newest.displayName,result:newest.building ? 'RUNNING' : newest.result,url:newest.url,at:newest.timestamp};
        }
        if (busy(work)) await followDevelop(work,save);
        const sent = work.publish;
        if (sent?.status === 'merging') {
            const mr = await gitlab(sent.project,'merge_requests/'+sent.iid);
            if (mr?.state === 'merged') Object.assign(sent,{status:'merged',mergedAt:Date.parse(mr.merged_at) || Date.now(),manual:undefined});
            if (mr?.state === 'closed') sent.status = 'closed';
        }
        // Running means that for two minutes only new pods have written logs.
        if (sent?.status === 'merged' && Date.now() > sent.mergedAt+120000) {
            const old = new Set(sent.before.map(setOf)), seen = await pods(work.component,sent.environment,Date.now()-120000,Date.now());
            if (seen.length && !seen.some(name => old.has(setOf(name)))) Object.assign(sent,{status:'running',runningAt:Date.now()});
        }
        if (JSON.stringify([work.build,work.publish,work.develop]) !== before) save();
    }
    const active = work => Boolean(work.mr) && (busy(work) || !current(work) || ['merging','merged'].includes(work.publish.status));
    // A test is useful only on the new version. After 15 minutes a person decides.
    const ready = (work,environment) => work.publish?.environment !== environment || work.publish.status === 'running' ||
        (work.publish.status === 'merged' && Date.now() > work.publish.mergedAt+15*60000);
    return {change,submit,publish,develop,busy,follow,active,ready,targetOf};
}

module.exports = {delivery};
