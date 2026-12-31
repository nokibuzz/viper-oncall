'use strict';

function demoSources(clock = Date.now) {
    const start = clock();
    return {
        'Incident Board': async () => ({issues:[
            {key:'DEMO-1',title:'New report without an owner',status:'Open',statusId:'1',
                closed:false,assigned:false,severity:'Unknown',created:start-1200000,updated:start-1200000},
            {key:'DEMO-2',title:'Investigation needs a follow-up',status:'In Progress',statusId:'2',
                closed:false,assigned:true,owner:'On-call',severity:'Medium',created:start-7*86400000,
                updated:start-1200000,statusSince:start-6*86400000},
            {key:'DEMO-3',title:'Waiting for confirmation',status:'Pending Confirmation',statusId:'3',
                closed:false,assigned:true,owner:'On-call',severity:'Low',created:start-9*86400000,
                updated:start-7*86400000,statusSince:start-8*86400000}
        ],partial:false}),
        'Grafana': async () => ({gaps:[],partial:false,links:[],signals:[
            {id:'demo/rule-1',revision:['firing'],problem:'Alert · Queue lag is growing',environment:'PROD',component:'example-worker',
                severity:'P2',reason:'Alert firing',action:'Inform the IM. Open the alert and check its panel.',
                origin:'Grafana demo · alert rule',evidence:['Synthetic rule'],link:'https://grafana.example.invalid/alert'},
            {id:'demo/panel/errors/test.west/example-api',revision:['panel'],issueKey:'panel:errors|example-api',
                problem:'example-api · Logged errors',environment:'test.west',component:'example-api',severity:'Unknown',count:120,surge:true,
                reason:'120 in 24 h, usual day 10',action:'Test environment. Analyze reads the matching log lines.',
                origin:'Grafana demo · panel "Errors", counted over the last 24 hours',evidence:[]},
            {id:'demo/panel/errors/prod.west/example-api',revision:['panel'],issueKey:'panel:errors|example-api',
                problem:'example-api · Logged errors',environment:'prod.west',component:'example-api',severity:'Unknown',count:80,
                reason:'80 in 24 h, usual day 10',action:'Inform the IM. Analyze reads the matching log lines.',
                origin:'Grafana demo · panel "Errors", counted over the last 24 hours',evidence:[]}]}),
        'VictoriaLogs': async ({since}) => ({reports:[{environment:'prod.west',events:start-600000 >= since ? [{
            service:'example-worker',thread:'listener-1',category:'RETRY_TOPIC_METADATA',
            signals:['processing','shutdown'],times:[new Date(start-600000).toISOString()]
        }] : []}],partial:false})
    };
}

// Synthetic analysis and an in-memory knowledge base. No model is called.
function demoAnalysis() {
    const {upsert,parse} = require('./knowledge.cjs');
    let page = '';
    return {
        settings:{},
        collect:async () => 'Synthetic evidence',
        model:async () => ({costUsd:0,inputTokens:0,outputTokens:0,result:{summary:'Demo analysis.',
            cause:'Unknown.',steps:['Check the evidence.'],verify:'Run the check again.',missing:[],ourSide:'unknown',
            confidence:'low'}}),
        knowledge:{save:async entry => { page = upsert(page,entry); return {entries:parse(page)}; }},
        deployed:{'example-api':{running:['prod.west','test.west'].map(environment => ({environment,version:'1.0.0',ref:'example-api-1.0.0',kind:'release tag'}))}},
        steps:{targetOf:running => running.at(-1),ready:() => true,busy:work => work.develop?.status === 'building',active:work => Boolean(work.mr) && (!work.build || work.develop?.status === 'building'),
            change:async (work,patches,save) => { work.local = {root:'/demo/example-api',files:['Worker.java'],at:Date.now()}; save(); },
            submit:async (work,message,files,save) => { work.local.files = []; work.mr = {iid:1,url:'https://git.example.invalid/mr/1',title:message}; save(); },
            develop:async (work,environment,save) => { work.develop = {environment,branch:'develop',sha:'0'.repeat(40),status:'building',at:Date.now()}; save(); },
            follow:async (work,save) => { if (work.develop?.status === 'building') {
                const build = {number:2,version:'1.1.0-develop.2',result:'SUCCESS',url:'https://ci.example.invalid/2',at:Date.now()};
                Object.assign(work.develop,{build,status:'done'}); work.publish = {environment:work.develop.environment,version:build.version,previous:'1.0.0',status:'running',at:Date.now()}; return save(); }
                work.build = {number:1,version:'1.0.1',result:'SUCCESS',url:'https://ci.example.invalid/1',at:Date.now()}; save(); },
            publish:async (work,environment,save) => { work.publish = {environment,version:work.build.version,previous:'1.0.0',status:'running',at:Date.now()}; save(); }},
        tracking:{impacts:['Low','High'],models:[{model:'demo'}],every:20,store:{load:() => ({}),save() {}},
            create:async (work,{title,version},save) => { Object.assign(work,{title,version,bug:'DEMO-10',sub:'DEMO-11',release:'DEMO-12',hotfix:'hotfix/DEMO-11',
                releaseBranch:'release/DEMO-12',repository:'https://git.example.invalid/example-api',at:Date.now(),
                ...Object.fromEntries([['bugUrl','10'],['subUrl','11'],['releaseUrl','12']].map(([name,id]) => [name,'https://jira.example.invalid/browse/DEMO-'+id]))}); save(); },
            includes:async (work,running) => running.environment === 'test.west' ? work.hotfix : null,
            releases:{read:async (component,[environment]) => ({running:[{environment,version:'1.0.1'}]})},
            read:() => async () => [{_time:new Date().toISOString(),level:'ERROR',logger_name:'demo.Worker',_msg:'Retry event'}],
            model:async () => ({costUsd:0,inputTokens:0,outputTokens:0,result:{verdict:'fixed',reason:'Demo verdict.',evidence:['Retry event']}})},
        fixes:{propose:async ({key,component}) => ({key,component,status:'tested',branch:'master',commit:'0000000',date:'2026-01-01',
            folder:'/demo',model:'demo',attempts:1,costUsd:0,inputTokens:0,outputTokens:0,durationMs:0,at:Date.now(),
            cause:'Demo cause.',change:'Demo change.',risks:[],remaining:[],confidence:'high',
            tests:{reproduced:['DemoTest.shows'],related:2,all:3,existing:[]},diff:'+++ b/Worker.java\n-old\n+new'})}
    };
}

// A synthetic report and a merge request with a failed check. Snyk is not called.
function demoSnyk() {
    const mr = {component:'example-api',iid:7,url:'https://git.example.invalid/mr/7',title:'Update shared-parent to 2.0.1',target:'main',sha:'1'.repeat(40),ticket:'DEMO-21'};
    const tickets = [{key:'DEMO-20',summary:'Update example-http',status:'In Review',url:'https://jira.example.invalid/browse/DEMO-20'}];
    const checks = {mr:'opened',sha:mr.sha,status:'failed',jenkins:'success',checks:[{kind:'security',name:'libraries',status:'failed',text:'1 test has failed',url:'https://snyk.example.invalid/check'},
        {kind:'code',name:'code',status:'success',text:'No new issues',url:''}]};
    return {
        isReport:card => card.identity === 'DEMO-1',
        follow:async () => ({tickets,mrs:[mr]}),
        state:async one => one.iid === 7 ? checks : {...checks,status:'passed',checks:checks.checks.map(check => ({...check,status:'success'}))},
        report:async key => ({kind:'report',key,open:2,gone:1,ignored:0,unknown:0,tickets,possible:[],services:[{component:'example-api',path:'group/example-api',branch:'develop',files:1,open:2,gone:1,ignored:0,unknown:0,
            libraries:[{group:'org.example',names:['example-http'],version:'1.2.0',fixed:'1.2.4',unfixed:0,way:'parent',ready:true,text:'shared-parent already has example-http.version = 1.2.4 on main. Raise the parent version in the service.',
                issues:[{id:'SNYK-JAVA-ORGEXAMPLE-1000001',severity:'high',title:'Request Smuggling',fixed:'1.2.4'}]}]}]}),
        mergeRequest:async () => ({kind:'merge request',...mr,...checks,gaps:[],libraries:{existing:[],existingCount:0,solved:3,compared:5,introduced:[{id:'SNYK-JAVA-ORGEXAMPLE-1000002',pkg:'org.example/example-client',
            version:'5.0.1',before:'4.9.0',severity:'critical',title:'Improper Certificate Validation',fixed:'5.0.2',change:{text:'shared-parent 2.0.0 → 2.0.1 in pom.xml',commit:{sha:'11111111',title:'Update shared-parent'}},
            advice:'Raise example-client.version in shared-parent from 5.0.1 to 5.0.2, release it, then raise the parent version in the service.'}]}})
    };
}

module.exports = {demoSources,demoAnalysis,demoSnyk};
