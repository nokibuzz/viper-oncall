'use strict';

// Two running tools, two people, one incident. The servers of the company are one local server here.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {spawn}=require('node:child_process');
const {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');

const im=join(__dirname,'../../../scripts/im.cjs');
const free=()=>new Promise(done=>{ const one=createServer().listen(0,'127.0.0.1',()=>{ const {port}=one.address(); one.close(()=>done(port)); }); });

function company() {
    const site={page:null,issues:[],branches:new Set(['main']),others:[]};
    const answer=(user,method,host,url,body)=>{
        const path=url.pathname;
        if(path==='/rest/api/3/myself') return {accountId:'id-'+user,displayName:user};
        if(path==='/rest/api/3/search/jql') return {issues:[{key:'DEMO-1',fields:{summary:'Orders are late',status:{name:'Open',id:'1',statusCategory:{key:'new'}},assignee:null,
            priority:{name:'Highest'},created:new Date().toISOString(),updated:new Date().toISOString(),components:[{name:'svc'}],reporter:{displayName:'R'}}}],isLast:true};
        if(path==='/rest/api/3/project/DEMO/versions') return [{name:'svc-1.2.3'}];
        if(path==='/rest/api/3/issue' && method==='POST') { site.issues.push(user); return {key:'DEMO-'+(100+site.issues.length)}; }
        if(path==='/rest/api/3/issueLink') return {};
        if(path==='/wiki/api/v2/pages/1/children') return {results:site.page ? [{id:'9',title:'On-call Copilot – who is working',status:'current'}] : []};
        if(path==='/wiki/api/v2/pages/1') return {id:'1',title:'Base',spaceId:'5'};
        if(path==='/wiki/api/v2/pages/9' && method==='GET') return site.page;
        if(path.startsWith('/wiki/api/v2/pages') && method!=='GET') {
            if(body.title!=='On-call Copilot – who is working') { site.others.push(body.title); return {id:'10'}; }
            const number=(site.page?.version.number ?? 0)+1;
            // A space has one page with a title, and a page takes only its next version.
            if(method==='POST' && site.page) return 400;
            if(method==='PUT' && body.version.number!==number) return 409;
            site.page={id:'9',version:{number},body:{storage:{value:body.body.value}}};
            return {id:'9'};
        }
        if(host==='gitlab.example.invalid') {
            if(path.endsWith('/raw')) return 'version: 1.2.3\n';
            if(path.includes('/repository/tags/')) return {name:'svc-1.2.3'};
            if(method==='POST') { site.branches.add(url.searchParams.get('branch')); return {}; }
            const name=/branches\/(.+)$/.exec(path)?.[1];
            return name && site.branches.has(decodeURIComponent(name)) ? {commit:{id:'a'.repeat(40)}} : 404;
        }
        return 404;
    };
    site.server=createServer(async(req,res)=>{
        let text=''; for await(const chunk of req) text+=chunk;
        const {user,target}=req.headers, url=new URL(target), value=answer(user,req.method,url.host,url,text && JSON.parse(text));
        res.writeHead(typeof value==='number' ? value : 200).end(typeof value==='string' ? value : JSON.stringify(typeof value==='number' ? {} : value));
    });
    return site;
}

test('the second person gets the name of the first one and no second ticket is created',{timeout:50000},async()=>{
    const dir=mkdtempSync(join(tmpdir(),'together-')),site=company(),running=[];
    await new Promise(done=>site.server.listen(0,'127.0.0.1',done));
    const start=async name=>{
        const home=join(dir,name),port=await free();
        for(const folder of ['repositories/svc','fixes/one','work']) mkdirSync(join(home,folder),{recursive:true,mode:0o700});
        writeFileSync(join(home,'repositories/svc/pom.xml'),'<project/>');
        writeFileSync(join(home,'fixes/one/fix.json'),JSON.stringify({key:'jira:DEMO-1',status:'tested',at:1,cause:'c',change:'x',folder:join(home,'fixes/one/code'),diff:'+++ b/src/main/java/A.java\n'}));
        const secrets=join(home,'secrets.env'),keep=(file,value)=>{ writeFileSync(join(home,file),JSON.stringify(value),{mode:0o600}); return join(home,file); };
        writeFileSync(secrets,'ATLASSIAN_EMAIL='+name+'@example.org\nJIRA_PAT=p\nT=t\n');
        const sourcesFile=keep('sources.json',{jira:{origin:'https://example.atlassian.net',filterId:'1',envFile:secrets}});
        const config=keep('im.json',{sourcesFile,port,timeZone:'Etc/UTC',staleDays:5,waitingStatuses:[],criticalPriorities:['Highest'],mute:true,
            environments:[{name:'PROD',members:['prod.west']},{name:'TEST',members:['test.west']}],confluence:{parentId:'1'},analysis:{},
            deploy:{url:'https://gitlab.example.invalid/',envFile:secrets,tokenName:'T',services:'g/s',repositories:join(home,'repositories'),projects:{'prod.west':'d/prod','test.west':'d/test'}},
            fixes:{repositories:join(home,'repositories'),folder:join(home,'fixes'),productionBranch:'main'},
            tickets:{project:'DEMO',sprintField:'customfield_1',branchFrom:'main',folder:join(home,'work'),bug:{type:'Bug',sprint:1,impactField:'customfield_2',impacts:['Low'],fields:{}},
                sub:{type:'Sub-task'},release:{type:'Task',sprint:2,link:'Relates'}}});
        const stub=join(home,'stub.cjs');
        writeFileSync(stub,'const real=fetch;globalThis.fetch=(url,options={})=>real("http://127.0.0.1:'+site.server.address().port+'/",{method:options.method,body:options.body,headers:{user:'+JSON.stringify(name)+',target:String(url)}});');
        const child=spawn(process.execPath,['--require',stub,im,'--live',config],{stdio:['ignore','pipe','pipe']});
        let out=''; child.stdout.on('data',chunk=>{ out+=chunk; }); child.stderr.on('data',chunk=>{ out+=chunk; });
        running.push(child);
        const origin='http://127.0.0.1:'+port;
        const post=async(path,body)=>{ const reply=await fetch(origin+path,{method:'POST',headers:{origin},body:body && JSON.stringify(body)}); return {status:reply.status,...await reply.json()}; };
        const state=async()=>(await fetch(origin+'/api/state')).json();
        for(let i=0;i<100;i++) {
            try { const {cards,busy}=await state(); if(!busy && cards[0]?.tracking?.version) return {post,state,child,id:cards[0].id}; } catch { /* starting */ }
            await new Promise(done=>setTimeout(done,100));
        }
        throw Error('did not start: '+out);
    };
    try {
        const [ada,boris]=await Promise.all([start('Ada'),start('Boris')]);
        const ticket={title:'Orders are late',description:'d',impact:'Low'};
        const create=one=>one.post('/api/work?id='+encodeURIComponent(one.id),ticket);
        // Both click at the same moment.
        const replies=await Promise.all([create(ada),create(boris)]);
        assert.deepEqual(replies.map(one=>one.status).sort(),[200,502]);
        const [first,second,name]=replies[0].status===200 ? [ada,boris,'Ada'] : [boris,ada,'Boris'];
        assert.match(replies.find(one=>one.status===502).reason,new RegExp('^check with '+name));
        assert.deepEqual(site.issues,[name,name,name]);
        assert.equal((await first.state()).working.mine,true);
        // Other changes wait too, and nothing reaches Confluence.
        const note=one=>one.post('/api/knowledge?id='+encodeURIComponent(one.id),{text:'t'});
        assert.match((await note(second)).reason,new RegExp('^check with '+name));
        assert.deepEqual(site.others,[]);
        assert.equal((await second.state()).working.name,name);
        // The first person is done. Other work is possible again, the same tickets are not.
        assert.equal((await first.post('/api/release')).status,200);
        assert.match((await create(second)).reason,new RegExp('^check with '+name+', who already did this .*DEMO-101 DEMO-102 DEMO-103'));
        assert.equal(site.issues.length,3);
        // Closing the tool frees the page.
        await second.post('/api/knowledge?id='+encodeURIComponent(second.id),{text:'t'});
        assert.match(site.page.body.storage.value,/Knowledge base/);
        const closed=new Promise(done=>second.child.once('exit',done));
        second.child.kill('SIGHUP');
        await closed;
        assert.doesNotMatch(site.page.body.storage.value,/Knowledge base/);
    } finally {
        for(const child of running) child.kill('SIGKILL');
        site.server.closeAllConnections(); site.server.close();
        rmSync(dir,{recursive:true,force:true});
    }
});
