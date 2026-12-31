'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {mkdtempSync,rmSync,writeFileSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {snykChecks,parseReport,lines,fixedVersion,setting,libraries,codeComment,checksOf,describe,validate}=require('../../../scripts/im-lib/snyk.cjs');
const {redact}=require('../../../scripts/im-lib/analyze.cjs');
const {review,visible,dismiss,makeState}=require('../../../scripts/im-lib/review.cjs');
const {usable,check}=require('../../../scripts/im-lib/setup.cjs');

const project='11111111-1111-4111-8111-111111111111',org='00000000-0000-4000-8000-000000000000';
const base='b'.repeat(40),head='a'.repeat(40);
const link=(text,href)=>({type:'text',text,marks:[{type:'link',attrs:{href}}]});
const paragraph=(...content)=>({type:'paragraph',content:content.map(one=>typeof one==='string' ? {type:'text',text:one} : one)});
const issueLine=(pkg,number)=>paragraph('* '+pkg+' - ',link('Smuggling','http://security.example.invalid/vuln/SNYK-JAVA-ORGEXAMPLE-'+number),' - 710 score');
const ticket={type:'doc',content:[paragraph('Repository: team/orders'),paragraph('- pom.xml: 3 issues - ',link('details','https://app.example.invalid/org/x/project/'+project)),
    issueLine('org.example:example-http@4.2.19.Final','1000001'),issueLine('org.example:example-codec@4.2.19.Final','1000002'),issueLine('org.other:gone@1.0','1000003')]};
const service=(parent,extra='')=>'<project>\n<parent>\n<artifactId>shared-parent</artifactId>\n<version>'+parent+'</version>\n</parent>\n'+extra+'</project>';
const parentPom=client=>'<project><properties><example.version>4.2.22.Final</example.version><client.version>'+client+'</client.version></properties></project>';

test('a report ticket gives projects, libraries and issue ids',()=>{
    const [one]=parseReport(lines(ticket));
    assert.equal(one.repository,'team/orders');
    assert.equal(one.id,project);
    assert.equal(one.file,'pom.xml');
    assert.deepEqual(one.issues[0],{id:'SNYK-JAVA-ORGEXAMPLE-1000001',pkg:'org.example:example-http',version:'4.2.19.Final'});
    assert.equal(one.issues.length,3);
    assert.deepEqual(parseReport('nothing here'),[]);
});
test('the fixed version stays on the same line when there is one',()=>{
    assert.equal(fixedVersion('4.2.19.Final',['4.1.142.Final','4.2.22.Final','4.2.20.Final']),'4.2.20.Final');
    assert.equal(fixedVersion('4.1.2',['4.3.2','4.2.2']),'4.2.2');
    assert.equal(fixedVersion('5.6.5',['5.6.6','5.7']),'5.6.6');
    assert.equal(fixedVersion('2.10.0',['2.9.9']),null);
});
test('a pom sets a library directly or through a property of the same major version',()=>{
    const pom='<project><!-- <netty.version>1.0</netty.version> --><properties><json-2-bom.version>2.21.8</json-2-bom.version><json-bom.version>3.1.8</json-bom.version><netty.version>4.2.22</netty.version><db.version>42.1</db.version></properties>'+
        '<dependency><groupId>org.db</groupId><artifactId>driver</artifactId><version>${db.version}</version></dependency></project>';
    assert.deepEqual(setting(pom,'io.netty:netty-buffer','4.2.19'),{name:'netty.version',value:'4.2.22'});
    assert.deepEqual(setting(pom,'org.db/driver','42.0'),{name:'db.version',value:'42.1'});
    assert.equal(setting(pom,'org.json:json-core','2.21.0').name,'json-2-bom.version');
    assert.equal(setting(pom,'org.json:json-core','3.1.0').name,'json-bom.version');
    assert.equal(setting(pom,'org.none:thing','1.0'),null);
});
test('test libraries do not count and the worst check decides',()=>{
    assert.deepEqual([...libraries('g:root:pom:1\n+- org.a:one:jar:1.0:compile\n|  \\- org.b:two:jar:linux:2.0:runtime\n\\- org.c:three:jar:3.0:test')],['org.a/one@1.0','org.b/two@2.0']);
    const one=(name,status,id)=>({name,status,id,description:'',target_url:''});
    const jenkins=one('jenkinsci/mr-merge','success',1);
    assert.equal(checksOf([jenkins,one('security/snyk (Team)','failed',2),one('code/snyk (Team)','success',3)]).status,'failed');
    assert.equal(checksOf([jenkins,one('security/snyk (Team)','failed',2),one('security/snyk (Team)','success',9)]).status,'passed');
    assert.equal(checksOf([one('security/snyk (Team)','canceled',2)]).status,'error');
    assert.deepEqual([checksOf([jenkins]).status,checksOf([jenkins]).jenkins],['none','success']);
});
test('masking keeps the public number of a Snyk issue and hides other numbers',()=>
    assert.equal(redact('SNYK-JAVA-ORGEXAMPLE-24632900 for 24632900'),'SNYK-JAVA-ORGEXAMPLE-24632900 for <number>'));

// One company with a report ticket and a merge request that raises the shared parent.
function company(changes={}) {
    const calls=[];
    const comment={type:'DiffNote',resolved:false,author:{name:'SNYK',username:'snyk-bot'},body:'### <sub><img src="https://x.invalid/severity-medium.svg"/></sub>&nbsp; Hardcoded Password\n\nDo not hardcode.\n<a href="https://cwe.invalid">CWE-798</a>',
        position:{new_path:'src/App.java',new_line:7,old_line:null,head_sha:head}};
    const get=async(address,{method='GET',headers})=>{
        const url=new URL(address),path=decodeURIComponent(url.pathname),host=url.host.split('.')[0];
        calls.push([host,method,path]);
        const reply=value=>value===null ? new Response('',{status:404}) : typeof value==='string' ? new Response(value) : Response.json(value);
        if(host==='snyk') {
            assert.equal(headers.authorization,'token fixture-snyk');
            if(path.endsWith('/aggregated-issues')) return reply({issues:[
                {id:'SNYK-JAVA-ORGEXAMPLE-1000001',pkgVersions:['4.2.19.Final'],issueData:{severity:'critical',title:'Smuggling'},fixInfo:{fixedIn:['4.1.142.Final','4.2.22.Final']}},
                {id:'SNYK-JAVA-ORGEXAMPLE-1000002',pkgVersions:['4.2.19.Final'],issueData:{severity:'high',title:'Smuggling'},fixInfo:{fixedIn:['4.2.20.Final']},isIgnored:changes.ignored}]});
            if(path.includes('/packages/')) return reply({data:path.includes('client@5.6.5') ? [{id:'SNYK-JAVA-ORGEXAMPLE-2000001',attributes:{type:'package_vulnerability',title:'Certificate',effective_severity_level:'critical',
                coordinates:[{remedies:[{details:{upgrade_package:'5.6.6,5.7'}}]}]}}] : path.includes('/old@') ? [{id:'SNYK-JAVA-ORGEXAMPLE-3000001',attributes:{type:'package_vulnerability',title:'Older',effective_severity_level:'low',coordinates:[]}}] : []});
            if(path.endsWith('/issues')) return reply({data:changes.known ? [{attributes:{title:'Hardcoded Password',coordinates:[{representations:[{sourceLocation:{file:'src/App.java'}}]}]}}] : []});
            return reply({data:{attributes:{name:'group/services/orders(develop):pom.xml',status:changes.inactive ? 'inactive' : 'active',target_reference:'develop'}}});
        }
        if(host==='jira') {
            if(path.endsWith('/DEMO-1')) return reply({fields:{description:ticket,issuelinks:changes.unlinked ? [] : [{inwardIssue:{key:'WORK-1'}},{outwardIssue:{key:'OTHER-9'}}]}});
            if(path.endsWith('/WORK-1')) return reply({fields:{summary:'Update libraries',status:{name:'In Review'},subtasks:[{key:'WORK-2',fields:{summary:'orders'}},{key:'WORK-3',fields:{summary:'../bad'}}]}});
            if(path.endsWith('/search/jql')) return reply({issues:[{key:'WORK-8',fields:{summary:'Same library',status:{name:'Open'}}}]});
        }
        if(host==='gitlab') {
            if(path.endsWith('/statuses')) return reply([{id:1,name:'jenkinsci/mr-merge',status:'success'},{id:2,name:'security/snyk (Team)',status:changes.code ? 'success' : 'failed',description:'1 test has failed',target_url:'https://snyk.example.invalid/x'},
                {id:3,name:'code/snyk (Team)',status:changes.code ? 'failed' : 'success',target_url:'https://snyk.example.invalid/org/x/project/'+project+'/pr-check/1'}]);
            if(path.endsWith('/merge_requests')) return reply([{iid:7,source_branch:'hotfix/WORK-2',target_branch:'main',web_url:'https://gitlab.example.invalid/7',title:'Update',sha:head},{iid:8,source_branch:'hotfix/WORK-21',target_branch:'main',sha:head}]);
            if(path.endsWith('/notes')) return reply(changes.code ? [comment,{...comment,resolved:true},{...comment,author:{name:'Person',username:'p'}}] : []);
            if(path.endsWith('/merge_requests/7')) return reply({iid:7,state:'opened',sha:head,target_branch:'main',web_url:'https://gitlab.example.invalid/7',diff_refs:{base_sha:base}});
            if(path.endsWith('/tree')) return reply(changes.node ? [{type:'blob',path:'package.json'}] : [{type:'blob',path:'pom.xml'},{type:'blob',path:'api/pom.xml'}]);
            if(path.endsWith('/blame')) return reply([{commit:{id:'c'.repeat(40),message:'Raise parent\n\nmore'}}]);
            if(path.includes('shared-parent')) return reply(url.searchParams.get('ref')==='shared-parent-2.0.0' && !changes.raised ? parentPom('5.6.5').replace('4.2.22','4.2.19') : parentPom('5.6.5'));
            if(path.endsWith('/raw')) return reply(service(url.searchParams.get('ref')===base ? '1.0.0' : '2.0.0'));
        }
        return reply(null);
    };
    return {calls,get};
}
async function withDesk(changes,job) {
    const dir=mkdtempSync(join(tmpdir(),'snyk-test-')),env=join(dir,'secrets.env'),site=company(changes);
    writeFileSync(env,'SNYK_TOKEN=fixture-snyk\nGITLAB_PAT=fixture-git\nJIRA_EMAIL=a@example.org\nJIRA_PAT=fixture-jira\n',{mode:0o600});
    let resolved=0;
    // Maven answers with the versions of the base first and those of the merge request second.
    const run=async(command,args)=>{ const out=args.find(one=>one.startsWith('-DoutputFile=')).slice(13);
        writeFileSync(out,'org.example:client:jar:'+(resolved++ ? changes.same ? '5.5.2' : '5.6.5' : '5.5.2')+':compile\norg.example:old:jar:1.0:compile\n'); return {code:0,out:''}; };
    const snyk={url:'https://snyk.example.invalid',org,envFile:env,tokenName:'SNYK_TOKEN',reporter:'reports',project:'WORK',parent:{project:'group/services/shared-parent',branch:'main'}};
    const desk=snykChecks({snyk,jira:{origin:'https://jira.example.invalid',envFile:env},deploy:{url:'https://gitlab.example.invalid/',envFile:env,tokenName:'GITLAB_PAT',services:'group/services'}},{get:site.get,run,mvn:'mvn'});
    try { await job(desk,site,()=>resolved); } finally { rmSync(dir,{recursive:true,force:true}); }
    // Read-only: the one POST is the issue list of Snyk, which takes its filters in the body.
    assert.ok(site.calls.every(([host,method,path])=>method==='GET' || (host==='snyk' && path.endsWith('/aggregated-issues'))));
}

test('a report says what is left, what solves it and that the parent is the way',()=>withDesk({},async desk=>{
    const found=await desk.report('DEMO-1'),[one]=found.services,[library]=one.libraries;
    assert.deepEqual([found.open,found.gone,one.component,one.branch],[2,1,'orders','develop']);
    assert.deepEqual(library.names,['example-codec','example-http']);
    assert.deepEqual([library.fixed,library.way,library.ready],['4.2.22.Final','parent',true]);
    assert.equal(found.tickets[0].key,'WORK-1');
    assert.match(describe(found),/SNYK-JAVA-ORGEXAMPLE-1000001[\s\S]*WORK-1 \(In Review\)/);
}));
test('a branch that already has the fix only waits for the next scan',()=>withDesk({raised:true},async desk=>{
    const [library]=(await desk.report('DEMO-1')).services[0].libraries;
    assert.equal(library.done,true);
    assert.match(library.text,/already has example\.version = 4\.2\.22\.Final through shared-parent 2\.0\.0.*next scan/);
}));
test('an inactive project proves nothing, ignored is not open, and a ticket without a link is searched',()=>withDesk({inactive:true,ignored:true,unlinked:true},async desk=>{
    const found=await desk.report('DEMO-1');
    assert.deepEqual([found.open,found.ignored,found.gone,found.unknown],[1,1,0,1]);
    assert.deepEqual([found.tickets.length,found.possible[0].key],[0,'WORK-8']);
}));
test('only merge requests of the linked sub-tasks are followed, without a call to Snyk',()=>withDesk({},async(desk,site)=>{
    const {mrs}=await desk.follow('DEMO-1');
    assert.deepEqual(mrs.map(one=>one.component+'!'+one.iid),['orders!7']);
    const now=await desk.state(mrs[0]);
    assert.deepEqual([now.status,now.jenkins],['failed','success']);
    assert.ok(site.calls.every(([host])=>host!=='snyk'));
}));
test('a new library problem is explained with its change and the fix',()=>withDesk({},async desk=>{
    const {libraries:part,gaps}=await desk.mergeRequest({component:'orders',iid:7}),[one]=part.introduced;
    assert.deepEqual([part.introduced.length,one.pkg,one.before,one.version,one.fixed],[1,'org.example/client','5.5.2','5.6.5','5.6.6']);
    assert.equal(one.change.text,'shared-parent 1.0.0 → 2.0.0 in pom.xml, which sets client.version = 5.6.5');
    assert.equal(one.change.commit.title,'Raise parent');
    assert.match(one.advice,/Raise client\.version in shared-parent from 5\.6\.5 to 5\.6\.6/);
    assert.deepEqual(gaps,[]);
}));
test('when nothing is new the older problems are named',()=>withDesk({same:true},async desk=>{
    const {libraries:part}=await desk.mergeRequest({component:'orders',iid:7});
    assert.deepEqual([part.introduced.length,part.existing[0].id],[0,'SNYK-JAVA-ORGEXAMPLE-3000001']);
}));
test('a project without a pom says that the origin is not known',()=>withDesk({node:true},async(desk,site,resolved)=>{
    const found=await desk.mergeRequest({component:'orders',iid:7});
    assert.equal(found.libraries,undefined);
    assert.match(found.gaps[0],/no pom\.xml.*Open the check in Snyk/);
    assert.equal(resolved(),0);
}));
test('a problem in the code is new unless the shared branch already has it',async()=>{
    await withDesk({code:true},async(desk,site,resolved)=>{
        const {code}=await desk.mergeRequest({component:'orders',iid:7}),[one]=code.introduced;
        assert.deepEqual([code.introduced.length,one.title,one.severity,one.file,one.line,one.cwes[0]],[1,'Hardcoded Password','medium','src/App.java',7,'CWE-798']);
        assert.match(one.advice,/secret store/);
        assert.equal(one.change.commit.sha,'cccccccc');
        assert.equal(resolved(),0);
    });
    await withDesk({code:true,known:true},async desk=>{
        const {code}=await desk.mergeRequest({component:'orders',iid:7});
        assert.deepEqual([code.introduced.length,code.existing[0].where],[0,'already on develop']);
    });
});
test('a failed answer names the source and never the token',()=>withDesk({},async()=>{
    const dir=mkdtempSync(join(tmpdir(),'snyk-test-')),env=join(dir,'e');
    writeFileSync(env,'SNYK_TOKEN=fixture-snyk\nJIRA_EMAIL=a\nJIRA_PAT=b\n');
    const desk=snykChecks({snyk:{url:'https://snyk.example.invalid',org,envFile:env,tokenName:'SNYK_TOKEN',reporter:'r',project:'WORK'},jira:{origin:'https://jira.example.invalid',envFile:env}},
        {get:async url=>url.includes('jira') ? Response.json({fields:{description:ticket}}) : new Response('fixture-snyk',{status:401})});
    await assert.rejects(desk.report('DEMO-1'),error=>error.reason==='Snyk HTTP 401' && !error.message.includes('fixture'));
    rmSync(dir,{recursive:true,force:true});
    assert.throws(()=>validate({url:'http://snyk.example.invalid',org}),/Invalid Snyk/);
}));

test('a waiting ticket stays visible while its merge requests are open, unless a person hides it',async()=>{
    const state=makeState(),now=Date.parse('2026-03-30T08:00:00Z'),config={timeZone:'Etc/UTC',staleDays:5,waitingStatuses:['pending'],criticalPriorities:[]};
    const issue={key:'DEMO-1',title:'Report',status:'Open',statusId:'1',closed:false,assigned:false,severity:'High',created:now,updated:now};
    const read=status=>review(state,{'Incident Board':async()=>({issues:[{...issue,...status}]})},config,{now,scope:'board'});
    await read({});
    const [card]=state.cards;
    card.followed=true;
    await read({status:'Pending',statusId:'2',closed:true});
    assert.ok(card.hiddenAt && visible(card));
    dismiss(state,card.id,now);
    assert.equal(visible(card),false);
});
test('without a token only Snyk is off, and the check says so',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'snyk-test-')),env=join(dir,'secrets.env'),out=[];
    try {
        writeFileSync(env,'SNYK_TOKEN=\nJIRA_EMAIL=a@example.org\nJIRA_PAT=fixture\n',{mode:0o600});
        const snyk={url:'https://snyk.test.invalid',org,envFile:env,tokenName:'SNYK_TOKEN',reporter:'r',project:'WORK'},sources=join(dir,'sources.json'),im=join(dir,'im.json');
        assert.deepEqual(usable({port:1,snyk}),{port:1});
        writeFileSync(sources,JSON.stringify({jira:{origin:'https://jira.test.invalid',filterId:'1',envFile:env}}),{mode:0o600});
        writeFileSync(im,JSON.stringify({sourcesFile:sources,snyk}),{mode:0o600});
        const get=async(url,{headers})=>{ if(url.includes('/rest/orgs/')) { assert.equal(headers.authorization,'token fixture-snyk'); return Response.json({data:{attributes:{name:'Demo team'}}}); } return Response.json({displayName:'A',name:'F'}); };
        assert.equal(await check(['--config',im],im,line=>out.push(line),get),0);
        assert.match(out.join('\n'),/– Snyk: off\. To use it write SNYK_TOKEN/);
        writeFileSync(env,'SNYK_TOKEN=fixture-snyk\nJIRA_EMAIL=a@example.org\nJIRA_PAT=fixture\n',{mode:0o600});
        assert.equal(await check(['--config',im],im,line=>out.push(line),get),0);
        assert.match(out.join('\n'),/✓ Snyk: organization "Demo team", read only/);
        assert.ok(!out.join('\n').includes('fixture-snyk'));
    } finally { rmSync(dir,{recursive:true,force:true}); }
});
test('the desk reads Snyk only after a click and shows a failed check next to a green build',{timeout:20000},async()=>{
    const child=spawn(process.execPath,[join(__dirname,'../../../scripts/im.cjs'),'--demo'],{stdio:['ignore','pipe','inherit']});
    try {
        const origin=await new Promise(done=>child.stdout.on('data',chunk=>{ const found=/http:\/\/127\.0\.0\.1:\d+/.exec(chunk); if(found) done(found[0]); }));
        const read=async()=>(await (await fetch(origin+'/api/state')).json()).cards.find(card=>card.key==='jira:DEMO-1');
        const until=async good=>{ for(let i=0;i<100;i++) { const card=await read(); if(card && good(card)) return card; await new Promise(done=>setTimeout(done,50)); } assert.fail('no answer'); };
        const post=path=>fetch(origin+path,{method:'POST',headers:{origin}});
        const card=await until(one=>one.snyk?.mrs.length);
        assert.deepEqual([card.snyk.mrs[0].status,card.snyk.mrs[0].jenkins,card.snyk.check,card.snyk.mrs[0].found],['failed','success',undefined,undefined]);
        assert.equal((await post('/api/snyk?id='+card.id+'&mr=other!1')).status,404);
        assert.equal((await post('/api/snyk?id='+card.id)).status,202);
        assert.equal((await until(one=>one.snyk.check?.status==='done')).snyk.check.result.open,2);
        assert.equal((await post('/api/snyk?id='+card.id+'&mr='+encodeURIComponent('example-api!7'))).status,202);
        assert.equal((await until(one=>one.snyk.mrs[0].found?.status==='done')).snyk.mrs[0].found.result.libraries.introduced.length,1);
    } finally { child.kill(); }
});
