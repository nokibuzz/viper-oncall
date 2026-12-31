'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync,existsSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const {join,dirname}=require('node:path');
const {tmpdir}=require('node:os');
const {reports,pickFiles,checkEdits,proposeFix,savedFixes}=require('../../../scripts/im-lib/fix.cjs');
const {redact}=require('../../../scripts/im-lib/analyze.cjs');
const {upsert}=require('../../../scripts/im-lib/knowledge.cjs');

const main='app/src/main/java/a/b/Worker.java', spec='app/src/test/java/a/b/WorkerTest.java';
const sources={[main]:'package a.b;\nimport a.b.Helper;\nclass Worker { int x = 1; }\n',
    'app/src/main/java/a/b/Helper.java':'package a.b;\nclass Helper {}\n','app/src/main/java/a/b/Other.java':'class Other {}\n',
    [spec]:'package a.b;\nclass WorkerTest { }\n'};
function project(root) {
    for(const [path,text] of Object.entries(sources)) {
        mkdirSync(dirname(join(root,path)),{recursive:true});
        writeFileSync(join(root,path),text);
    }
    const git=(...args)=>execFileSync('git',['-C',root,'-c','user.name=t','-c','user.email=t@example.invalid',...args],{stdio:'ignore'});
    git('init','-q'); git('add','.'); git('commit','-qm','x');
}
const good=[{path:main,find:'x = 1',replace:'x = 2'},{path:spec,find:'{ }',replace:'{ /* $& two */ }'}];
const answer=(edits,canFix=true)=>({costUsd:0.01,inputTokens:1,outputTokens:1,result:{canFix,edits,cause:'c',change:'d',risks:[],remaining:[],confidence:'high'}});
async function run(answers,test,broken) {
    const folder=mkdtempSync(join(tmpdir(),'fix-test-')), prompts=[], branches=[];
    try {
        const settings={folder,repositories:'/none'};
        const result=await proposeFix({key:'k',problem:'p',component:'app',base:{ref:'master',text:'b'},settings,collect:async()=>'at a.b.Worker = 3 password=abc',
            copy:async(from,base,root)=>{ branches.push(base.ref); mkdirSync(root); project(root); return {commit:'abc',date:'2026-01-01'}; },
            model:async(tier,system,prompt)=>{ prompts.push(prompt); return answers[prompts.length-1]; },
            test:async(root,modules,classes)=>readFileSync(join(root,spec),'utf8')===sources[spec] && !broken ? {ok:!classes ? test(false,classes).ok : true,
                tests:4,failures:classes ? [] : test(false,classes).failures,problems:''} : test(readFileSync(join(root,main),'utf8').includes('x = 2'),classes)});
        return {result,prompts,branches,saved:savedFixes(settings),patch:existsSync(join(dirname(result.folder),'fix.patch'))};
    } finally { rmSync(folder,{recursive:true,force:true}); }
}
const honest=(fixed)=>fixed ? {ok:true,tests:4,failures:[],problems:''} : {ok:false,tests:4,failures:['T.new'],problems:'x'};

test('the model sees the named classes, their tests and direct imports only',()=>{
    const root=mkdtempSync(join(tmpdir(),'fix-test-'));
    try {
        project(root);
        assert.deepEqual([...pickFiles(root,'Example from a.b.Worker: org.lib.Thing').keys()],[main,spec,'app/src/main/java/a/b/Helper.java']);
    } finally { rmSync(root,{recursive:true,force:true}); }
});
test('edits must match once, stay in the given files and include a test and a fix',()=>{
    const files=new Map(Object.entries(sources));
    assert.match(checkEdits([{path:'../x',find:'a',replace:'b'}],files),/not given/);
    assert.match(checkEdits([{path:main,find:'Worker {',replace:''},{path:main,find:'Worker {',replace:''}],files),/0 times/);
    assert.match(checkEdits([good[0]],files),/test .* missing/);
    assert.match(checkEdits([good[1]],files),/Only tests/);
    assert.match(checkEdits(good,files).get(spec),/\$& two/);
});
test('a fix counts only when its test fails without it and passes with it',async()=>{
    const {result,saved,patch,branches,prompts}=await run([answer(good)],honest);
    assert.equal(result.status,'tested');
    assert.deepEqual([result.tests.reproduced,result.tests.all,branches,patch],[['T.new'],4,['master'],true]);
    assert.match(result.diff,/\+class Worker \{ int x = 2/);
    assert.equal(saved.k[0].status,'tested');
    assert.ok(!prompts[0].includes('abc'));
});
test('a rejected answer is returned to the model with the reason, at most three times',async()=>{
    const second=await run([answer([good[0]]),answer(good)],honest);
    assert.deepEqual([second.result.status,second.result.attempts],['tested',2]);
    assert.match(second.prompts[1],/rejected:\nA test that fails/);
    const never=await run([answer(good),answer(good),answer(good)],()=>({ok:true,tests:1,failures:[]}));
    assert.deepEqual([never.result.status,never.result.attempts],['rejected',3]);
    assert.match(never.result.error,/passes without the fix/);
    const outside=await run([answer([],false)],honest);
    assert.deepEqual([outside.result.status,outside.patch],['outside',false]);
});
test('user names are masked and only a person reopens a confirmed entry',()=>{
    assert.ok(!redact('for qualifiedUsername=brand_123@brand, page=1').includes('brand_123'));
    assert.equal(redact('GET http://h.example/x/user/brand_1591033%40brand?a=1 and brand_1591033@brand'),'GET http://h.example/x/user/<user>?<query> and <user>');
    const entry={key:'k',title:'t',text:'x',date:'d'}, page=upsert('',{...entry,status:'confirmed'});
    assert.throws(()=>upsert(page,{...entry,status:'draft'}),/already confirmed/);
    assert.match(upsert(page,{...entry,status:'draft',reopen:true}),/>draft</);
});
test('failed tests are read from the reports, because a build can succeed with them',()=>{
    const root=mkdtempSync(join(tmpdir(),'fix-test-')), dir=join(root,'app/target/surefire-reports');
    try {
        mkdirSync(dir,{recursive:true});
        writeFileSync(join(dir,'TEST-a.xml'),'<testsuite tests="3"><testcase name="one" classname="a.b.T" time="0"/>'+
            '<testcase name="two[a>b]" classname="a.b.T"><failure message="x">y</failure></testcase>'+
            '<testcase name="three" classname="a.b.T"><system-out>z</system-out></testcase></testsuite>');
        assert.deepEqual(reports(root,['app']),{tests:3,failures:['T.two[a>b]']});
        assert.deepEqual(reports(root,['none']),{tests:0,failures:[]});
    } finally { rmSync(root,{recursive:true,force:true}); }
});
test('a test that already fails on the branch is reported, a new failure rejects the fix',async()=>{
    const suite=broken=>(fixed,classes)=>classes ? honest(fixed) : {ok:false,tests:9,failures:fixed ? ['T.old',...broken] : ['T.old'],problems:'x'};
    const old=await run([answer(good)],suite([]));
    assert.deepEqual([old.result.status,old.result.tests.existing],['tested',['T.old']]);
    assert.match(old.result.diff,/x = 2/);
    const worse=await run([answer(good),answer(good),answer(good)],suite(['T.other']));
    assert.equal(worse.result.status,'rejected');
});
test('failing existing tests stop the run instead of counting as proof',async()=>{
    await assert.rejects(run([answer(good)],()=>({ok:false,tests:4,failures:['T.one'],problems:'x'}),true),/already fail/);
    const adapted=await run([answer(good)],fixed=>fixed ? honest(true) : {ok:false,tests:4,failures:['T.WorkerTest'],problems:'x'});
    assert.deepEqual(adapted.result.tests.adapted,['T.WorkerTest']);
});
