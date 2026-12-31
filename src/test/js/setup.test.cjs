'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync,existsSync}=require('node:fs');
const {tmpdir,homedir}=require('node:os');
const {join}=require('node:path');
const {runModel,mismatch,withClient,analyze}=require('../../../scripts/im-lib/analyze.cjs');
const {atHome}=require('../../../scripts/im-lib/sources.cjs');
const {initialise,check,usable}=require('../../../scripts/im-lib/setup.cjs');

const shape={type:'object',additionalProperties:false,required:['ok','level'],properties:{ok:{type:'boolean'},level:{type:'string',enum:['low','high']},points:{type:['integer','null']}}};

test('answers are checked against their schema',()=>{
    assert.equal(mismatch({ok:true,level:'low',points:null},shape),null);
    assert.match(mismatch({ok:true},shape),/level is missing/);
    assert.match(mismatch({ok:'yes',level:'low'},shape),/ok must be boolean/);
    assert.match(mismatch({ok:true,level:'mid'},shape),/one of low, high/);
    assert.match(mismatch({ok:true,level:'low',more:1},shape),/more is not allowed/);
});

test('Cursor gets the evidence on standard input, no tools, and one more try for a wrong answer',async()=>{
    const calls=[];
    const answers=['Sure! ```json\n{"ok":true,"level":"mid"}\n```','{"ok":true,"level":"high"}'];
    const run=async(command,args,input,cwd,timeout,extra)=>{
        const rules=JSON.parse(readFileSync(join(cwd,'.cursor','cli.json'),'utf8')).permissions;
        calls.push({command,args,input,rules,settings:existsSync(join(extra.CURSOR_CONFIG_DIR,'cli-config.json'))});
        return JSON.stringify({type:'result',subtype:'success',is_error:false,result:answers.shift(),usage:{inputTokens:10,outputTokens:2,cacheReadTokens:5}});
    };
    const reply=await runModel({cli:'cursor',model:'auto'},'sys','secret evidence',run,shape);
    assert.deepEqual(reply,{result:{ok:true,level:'high'},costUsd:null,inputTokens:30,outputTokens:4});
    assert.equal(calls.length,2);
    assert.match(calls[1].input,/previous answer was rejected: answer.level must be one of/);
    assert.equal(calls[0].command,'cursor-agent');
    assert.ok(!calls[0].args.some(arg=>/secret|--force|--yolo|--model/.test(arg)));
    assert.equal(calls[0].args[calls[0].args.indexOf('--mode')+1],'ask');
    assert.deepEqual(calls[0].rules.allow,[]);
    for(const tool of ['Shell','Read','Write','WebFetch','Mcp']) assert.ok(calls[0].rules.deny.some(rule=>rule.startsWith(tool+'(')));
    assert.ok(calls[0].settings);
    await assert.rejects(runModel({cli:'cursor'},'s','p',async()=>JSON.stringify({result:'no'}),shape),error=>/expected form/.test(error.reason));
});

test('one setting chooses Cursor everywhere, and named models stay',async()=>{
    const config=withClient({ai:'cursor',analysis:{standard:{cli:'claude',model:'opus'}},grooming:{label:'x'},fixes:{folder:'/f'}});
    assert.equal(config.analysis.cheap.cli,'cursor');
    assert.equal(config.analysis.standard.model,'opus');
    assert.equal(config.grooming.stronger.cli,'cursor');
    assert.equal(config.fixes.model.cli,'cursor');
    assert.deepEqual(withClient({analysis:{}}),{analysis:{}});
    assert.throws(()=>withClient({ai:'other'}),/Invalid ai/);
    // The same model is not asked twice after a low confidence.
    let calls=0;
    const result={summary:'s',cause:'c',steps:[],verify:'v',missing:[],ourSide:'no',confidence:'low'};
    await analyze({card:{identity:'DEMO-1',problem:'p',reporter:'r'},entries:[{key:'jira:DEMO-2',reporter:'r',status:'draft',title:'t',text:'x'}],
        settings:withClient({ai:'cursor',analysis:{}}).analysis,collect:async()=>'e',model:async()=>{ calls++; return {result,costUsd:null,inputTokens:1,outputTokens:1}; }});
    assert.equal(calls,1);
});

test('setup writes private files once, and the check names what is missing without a secret',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'setup-')),file=join(dir,'conf','im.private.json'),lines=[];
    try {
        await initialise(['--ai','cursor'],file,()=>{});
        assert.equal(JSON.parse(readFileSync(file,'utf8')).ai,'cursor');
        for(const name of ['im.private.json','sources.private.json','secrets.env']) assert.equal(statSync(join(dir,'conf',name)).mode & 0o777,0o600);
        writeFileSync(join(dir,'conf','secrets.env'),'JIRA_PAT=very-secret\n');
        await initialise([],file,()=>{});
        assert.equal(readFileSync(join(dir,'conf','secrets.env'),'utf8'),'JIRA_PAT=very-secret\n');
        // The configuration of the test must not point to the home directory.
        for(const name of ['im.private.json','sources.private.json']) writeFileSync(join(dir,'conf',name),readFileSync(join(dir,'conf',name),'utf8').replaceAll('~/.config/oncall-copilot',join(dir,'conf')));
        const sources=JSON.parse(readFileSync(join(dir,'conf','sources.private.json'),'utf8'));
        delete sources.victoria;
        writeFileSync(join(dir,'conf','sources.private.json'),JSON.stringify(sources));
        const code=await check([],file,line=>lines.push(line),async()=>{ throw Error('no network'); });
        const text=lines.join('\n');
        assert.equal(code,1);
        assert.match(text,/✗ Example values left: /);
        assert.match(text,/✗ Jira: write ATLASSIAN_EMAIL into /);
        assert.match(text,/✗ GitLab: write GITLAB_PAT into /);
        assert.ok(!text.includes('very-secret'));
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('missing tokens switch off only their own part, and home paths fit every computer',()=>{
    const off=[],config={jenkins:{envFile:'/none'},deploy:{envFile:'/none'},tickets:{},daily:{boardId:'1',teams:{envFile:'/none',urlName:'X'}},fixes:{}};
    assert.deepEqual(usable(config,text=>off.push(text)),{daily:{boardId:'1'},fixes:{}});
    assert.equal(off.length,3);
    assert.ok(config.daily.teams);
    assert.deepEqual(atHome({a:['~/x',1,null],b:'a~/x'}),{a:[join(homedir(),'x'),1,null],b:'a~/x'});
});
