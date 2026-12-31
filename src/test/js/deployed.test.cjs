'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,writeFileSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {deployments}=require('../../../scripts/im-lib/deployed.cjs');

test('a version leads to its tag or to the branch and commit of its build, never to a guess',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'dep-')), envFile=join(dir,'x.env'), sha='a'.repeat(40), seen=[];
    try {
        writeFileSync(envFile,'T=t\nU=u\nP=p\n');
        const versions={prod:'2.0.5',test:'2.1.0-feature-x.3',old:'1.0.0'};
        const get=async(url,options)=>{
            seen.push([url,options.method]);
            const path=decodeURIComponent(new URL(url).pathname), reply=value=>({ok:true,status:200,text:async()=>value,json:async()=>value});
            const env=/deploy\/(\w+)\/repository/.exec(path)?.[1];
            if(env) return versions[env] ? reply('chart: x\nversion: "'+versions[env]+'"\n') : {ok:false,status:404};
            if(path.includes('/tags/')) return path.endsWith('app-2.0.5') ? reply({}) : {ok:false,status:404};
            if(path.endsWith('/7/api/json')) return reply({actions:[{},{lastBuiltRevision:{SHA1:'b'.repeat(40)},remoteUrls:['https://git.example/g/library.git']},
                {lastBuiltRevision:{SHA1:sha},remoteUrls:['https://git.example/g/s/app.git']}]});
            return reply({jobs:[{name:'feature%2FX',builds:[{number:7,displayName:'2.1.0-feature-x.3',result:'SUCCESS',url:'https://ci.example/job/t/job/app/job/f/7/'}]},
                {name:'master',builds:[{number:1,displayName:'2.0.4',result:'SUCCESS'},{number:2,displayName:'2.0.5',result:'FAILURE'}]}]});
        };
        const projects={prod:'g/deploy/prod',test:'g/deploy/test',old:'g/deploy/old',none:'g/deploy/none'};
        const {read}=deployments({deploy:{url:'https://git.example/',envFile,tokenName:'T',services:'g/s',projects},
            jenkins:{url:'https://ci.example/',folder:'job/t',envFile,userName:'U',tokenName:'P'}},get);
        const result=await read('app',Object.keys(projects));
        assert.deepEqual(result.running,[{environment:'prod',version:'2.0.5',ref:'app-2.0.5',kind:'release tag'},
            {environment:'test',version:'2.1.0-feature-x.3',ref:'feature/X',kind:'branch',sha},{environment:'old',version:'1.0.0'}]);
        assert.deepEqual([result.build.version,result.build.result],['2.0.5','FAILURE']);
        assert.ok(seen.every(([url,method])=>url.startsWith('https://') && method===undefined));
        assert.deepEqual((await read('../x',['prod'])).running,[]);
    } finally { rmSync(dir,{recursive:true,force:true}); }
});
