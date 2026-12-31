'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {delivery}=require('../../../scripts/im-lib/delivery.cjs');

const deploy={services:'g',projects:{'prod.a':'d/prod','test.a':'d/test','sneaky':'d/prod'}};
async function withRepository(run) {
    const dir=mkdtempSync(join(tmpdir(),'delivery-')),origin=join(dir,'g','app.git'),root=join(dir,'work','app');
    const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    try {
        mkdirSync(join(dir,'g'));
        execFileSync('git',['init','-q','--bare','-b','master',origin]);
        execFileSync('git',['clone','-q',origin,root],{stdio:'ignore'});
        git('config','user.name','Demo');
        git('config','user.email','demo@example.org');
        writeFileSync(join(root,'a.txt'),'old\n');
        git('add','.'); git('commit','-q','-m','first'); git('push','-q','origin','master','master:hotfix/D-1','master:release/D-2');
        writeFileSync(join(root,'a.txt'),'new\n'); writeFileSync(join(root,'b.txt'),'added\n');
        git('add','.');
        const diff=git('diff','--cached')+'\n',path=join(dir,'fix.patch');
        writeFileSync(path,diff);
        git('reset','-q','--hard');
        const work={component:'app',base:git('rev-parse','HEAD'),hotfix:'hotfix/D-1',releaseBranch:'release/D-2',bugUrl:'B',subUrl:'S'};
        await run({root,git,work,patches:[{path,diff}],settings:{repositories:join(dir,'work'),deploy,environments:['test.a'],production:['prod.a']}});
    } finally { rmSync(dir,{recursive:true,force:true}); }
}
test('the change goes to the fix branch, own changes are never touched, and only seen files are committed',()=>withRepository(async({root,git,work,patches,settings})=>{
    const calls=[];
    const gitlab=async(project,path,method,body)=>{ if(method) { calls.push([project,path,body]); return {iid:5,web_url:'https://mr',title:body.title}; } return []; };
    const {change,submit}=delivery(settings,{gitlab,builds:async()=>[]}),save=()=>{};
    writeFileSync(join(root,'a.txt'),'mine\n');
    await assert.rejects(change(work,patches,save),/commit or stash your own changes .*a\.txt/);
    assert.equal(readFileSync(join(root,'a.txt'),'utf8'),'mine\n');
    git('checkout','-q','a.txt');
    await assert.rejects(submit(work,'m',[],save),/is not on hotfix/);
    await change(work,patches,save);
    assert.deepEqual([git('branch','--show-current'),work.local.from,work.local.files],['hotfix/D-1','master',['a.txt','b.txt']]);
    await change(work,patches,save);
    assert.equal(git('rev-parse','HEAD'),work.base);
    writeFileSync(join(root,'private.txt'),'x');
    await assert.rejects(submit(work,'m',['a.txt'],save),/files have changed/);
    await submit(work,'D-1 my message',['b.txt','a.txt'],save);
    assert.equal(git('log','-1','--format=%s|%an'),'D-1 my message|Demo');
    assert.equal(git('status','--porcelain'),'?? private.txt');
    assert.equal(git('ls-remote','origin','hotfix/D-1').slice(0,40),work.sha);
    assert.equal(git('ls-remote','origin','master').slice(0,40),work.base);
    assert.equal(git('ls-remote','origin','release/D-2').slice(0,40),work.base);
    assert.deepEqual(calls.map(([project,path,body])=>[project,path,body.source_branch,body.target_branch]),[['g/app','merge_requests','hotfix/D-1','release/D-2']]);
    assert.equal(work.mr.iid,5);
    // More changes after the merge request: they are listed, not overwritten, and update the same request.
    writeFileSync(join(root,'a.txt'),'second\n');
    await change(work,patches,save);
    assert.deepEqual([work.local.files,readFileSync(join(root,'a.txt'),'utf8')],[['a.txt'],'second\n']);
    const first=work.sha;
    await submit(work,'D-1 more',['a.txt'],save);
    assert.deepEqual([git('ls-remote','origin','hotfix/D-1').slice(0,40)===work.sha,work.sha!==first],[true,true]);
    git('config','remote.origin.url','https://demo.example/other/app.git');
    await assert.rejects(change(work,patches,save),/another repository/);
}));
test('only a successful build goes to an allowed environment and it counts as running when the old pods are silent',async()=>{
    const file='chart: x\nversion: "1.0.0" # keep\nother: 1.0.0\n',calls=[];
    let merged=false,names=['app-old1-a','app-old1-b'],list=[];
    const gitlab=async(project,path,method,body)=>{
        if(method) { calls.push([project,path,method,body]); return {iid:9,web_url:'https://mr'}; }
        if(path.startsWith('repository/files/')) return {content:Buffer.from(file).toString('base64'),last_commit_id:'c1'};
        if(path.startsWith('repository/branches/')) return null;
        if(path==='merge_requests/9') return {state:merged ? 'merged' : 'opened',merged_at:'2026-01-01T00:00:00Z',detailed_merge_status:'mergeable',sha:'s'};
        return [];
    };
    const steps=delivery({repositories:'/none',deploy,environments:['test.a','sneaky','prod.a'],production:['prod.a']},
        {gitlab,builds:async()=>list,pods:async()=>names},{wait:async()=>{}});
    const work={component:'app',mr:{iid:4},after:1,bugUrl:'B'},save=()=>{};
    list=[{branch:'MR-4',number:1,displayName:'0.9',result:'SUCCESS'},{branch:'MR-5',number:7,displayName:'x',result:'SUCCESS'}];
    await steps.follow(work,save);
    assert.equal(work.build,undefined);
    list.push({branch:'MR-4',number:2,displayName:'1.0.1',result:'FAILURE'});
    await steps.follow(work,save);
    await assert.rejects(steps.publish(work,'test.a',save),/no successful build/);
    list.push({branch:'MR-4',number:3,displayName:'1.0.1-mr-4.3',result:'SUCCESS'});
    await steps.follow(work,save);
    for(const name of ['prod.a','sneaky','other']) await assert.rejects(steps.publish(work,name,save),/not allowed/);
    assert.equal(calls.length,0);
    await steps.publish(work,'test.a',save);
    assert.deepEqual(calls.map(([project,path,method])=>[project,path,method]),[['d/test','repository/commits','POST'],['d/test','merge_requests','POST'],['d/test','merge_requests/9/merge','PUT']]);
    assert.equal(calls[0][3].actions[0].content,file.replace('"1.0.0"','"1.0.1-mr-4.3"'));
    assert.equal(steps.ready(work,'test.a'),false);
    await steps.follow(work,save);
    assert.equal(work.publish.status,'merging');
    merged=true;
    names=['app-old1-a','app-new2-c'];
    await steps.follow(work,save);
    assert.equal(work.publish.status,'merged');
    names=['app-new2-c'];
    await steps.follow(work,save);
    assert.deepEqual([work.publish.status,work.publish.previous,steps.ready(work,'test.a'),steps.active(work)],['running','1.0.0',true,false]);
});
test('the fix is merged into the newest develop outside the own folder and its build is published',()=>withRepository(async({root,git,work,patches,settings})=>{
    const other=join(root,'..','other'),calls=[],save=()=>{},commits={};
    let list=[];
    const gitlab=async(project,path,method)=>{
        if(method) { calls.push([project,path,method]); return {iid:9,web_url:'https://mr'}; }
        if(path.startsWith('repository/files/')) return {content:Buffer.from('version: 1.0.0\n').toString('base64'),last_commit_id:'c'};
        if(path.startsWith('repository/branches/')) return null;
        if(path.startsWith('repository/merge_base')) { const [a,b]=[...new URLSearchParams(path.split('?')[1]).getAll('refs[]')];
            try { return {id:git('merge-base',a,b)}; } catch { return null; } }
        if(path==='merge_requests/9') return {state:'opened',detailed_merge_status:'mergeable',sha:'s'};
        return [];
    };
    const flow=delivery(settings,{gitlab,builds:async()=>list,commit:async(name,build)=>commits[build.number],pods:async()=>[]},{wait:async()=>{}});
    // Someone else has pushed a feature to develop.
    git('push','-q','origin','master:develop');
    execFileSync('git',['clone','-q','-b','develop',git('remote','get-url','origin'),other],{stdio:'ignore'});
    const theirs=(...args)=>execFileSync('git',['-C',other,'-c','user.name=O','-c','user.email=o@example.org',...args],{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim();
    const feature=(name,text)=>{ writeFileSync(join(other,name),text); theirs('add','.'); theirs('commit','-q','-m','feature'); theirs('push','-q','origin','develop'); return theirs('rev-parse','HEAD'); };
    const before=feature('feature.txt','x\n');
    await flow.change(work,patches,save);
    await flow.submit(work,'D-1 fix',['a.txt','b.txt'],save);
    await assert.rejects(flow.develop(work,'test.a',save),/no successful build/);
    work.build={number:1,version:'mr',result:'SUCCESS'};
    await assert.rejects(flow.develop(work,'prod.a',save),/not allowed/);
    writeFileSync(join(root,'a.txt'),'my unsaved work\n');
    await flow.develop(work,'test.a',save);
    const head=git('ls-remote','origin','develop').slice(0,40);
    assert.deepEqual([head,git('show','-s','--format=%P',head)],[work.develop.sha,before+' '+work.sha]);
    assert.deepEqual([git('branch','--show-current'),readFileSync(join(root,'a.txt'),'utf8'),git('worktree','list').split('\n').length],['hotfix/D-1','my unsaved work\n',1]);
    // Only a successful build that contains the merge is published.
    const build=(number,sha,result,building=false)=>{ commits[number]=sha; list.push({branch:'develop',number,displayName:'1.1.'+number,result,building,url:'u'}); };
    build(5,before,'SUCCESS');
    await flow.follow(work,save);
    assert.deepEqual([work.develop.status,work.develop.build,calls.filter(([project])=>project==='d/test').length],['building',undefined,0]);
    build(6,head,null,true);
    await flow.follow(work,save);
    assert.deepEqual([work.develop.build.result,flow.busy(work)],['RUNNING',true]);
    list.pop(); build(6,head,'SUCCESS');
    await flow.follow(work,save);
    assert.deepEqual([work.develop.status,work.publish.version,work.publish.status,flow.busy(work)],['done','1.1.6','merging',false]);
    assert.ok(calls.some(([project,path])=>project==='d/test' && path==='merge_requests/9/merge'));
    // A second click does not merge again, and a conflict pushes nothing.
    await flow.develop(work,'test.a',save);
    assert.deepEqual([work.develop.already,git('ls-remote','origin','develop').slice(0,40)],[true,head]);
    git('checkout','-q','a.txt'); theirs('pull','-q');
    const changed=feature('a.txt','theirs\n');
    writeFileSync(join(root,'a.txt'),'ours again\n');
    await flow.submit(work,'D-1 more',['a.txt'],save);
    assert.deepEqual([work.develop,flow.active(work)],[undefined,true]);
    work.build={number:2,version:'mr2',result:'SUCCESS'};
    await assert.rejects(flow.develop(work,'test.a',save),/conflicts with develop in a\.txt.*Nothing was pushed/);
    assert.deepEqual([git('ls-remote','origin','develop').slice(0,40),git('worktree','list').split('\n').length],[changed,1]);
}));
