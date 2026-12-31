'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {coordination,parse,render,defaultTitle}=require('../../../scripts/im-lib/coordination.cjs');

const env=name=>({ATLASSIAN_EMAIL:name+'@example.org',JIRA_PAT:'p'});
const minute=60000;
// Confluence in memory. A page takes only its next version, as the real one does.
function wiki() {
    const site={page:null,writes:0,clock:Date.UTC(2026,0,12,10),before:null,down:false};
    site.fetch=async(url,{method,headers,body})=>{
        if(site.down) throw Error('fetch failed');
        const user=Buffer.from(headers.authorization.slice(6),'base64').toString().split('@')[0], path=new URL(url).pathname;
        const reply=(status,value)=>({ok:status<400,status,json:async()=>value});
        if(path==='/rest/api/3/myself') return reply(200,{accountId:'id-'+user,displayName:user});
        if(path.endsWith('/children')) return reply(200,{results:site.page ? [{id:'9',title:defaultTitle}] : []});
        if(path==='/wiki/api/v2/pages/1') return reply(200,{spaceId:'5'});
        if(method==='GET') return site.page ? reply(200,structuredClone(site.page)) : reply(404);
        const sent=JSON.parse(body);
        await site.before?.();
        if(method==='POST') { if(site.page) return reply(400); site.page={id:'9',version:{number:1},body:{storage:{value:sent.body.value}}}; }
        else { if(sent.version.number!==site.page.version.number+1) return reply(409); site.page={id:'9',version:{number:sent.version.number},body:{storage:{value:sent.body.value}}}; }
        site.writes++;
        return reply(200,{id:'9'});
    };
    site.person=name=>coordination({origin:'https://demo.atlassian.net',parentId:'1'},env(name),site.fetch,()=>site.clock);
    return site;
}

test('while one person makes changes the other is told whom to ask, until release or timeout',async()=>{
    const site=wiki(),ada=site.person('Ada'),boris=site.person('Boris');
    await ada.begin({what:'Create tickets · worker'});
    await assert.rejects(boris.begin({what:'x'}),error=>/^check with Ada, who is making changes until/.test(error.reason));
    assert.equal(ada.state().mine,true);
    assert.equal(boris.state().mine,false);
    const writes=site.writes;
    await ada.begin({what:'Create tickets · worker'});
    assert.equal(site.writes,writes);
    await ada.release();
    await boris.begin({what:'y'});
    await assert.rejects(ada.begin({what:'z'}),error=>/check with Boris/.test(error.reason));
    // The computer of Boris was switched off.
    site.clock+=61*minute;
    await ada.begin({what:'z'});
    await boris.release();
    assert.equal(parse(site.page.body.storage.value).holder.name,'Ada');
});

test('of two simultaneous clicks only one may continue',async()=>{
    for(const exists of [false,true]) {
        const site=wiki(),ada=site.person('Ada'),boris=site.person('Boris');
        if(exists) { await ada.begin({what:'first'}); await ada.release(); }
        // Both have read the free page before either of them writes.
        let waiting=0,go; const both=new Promise(done=>{ go=done; });
        site.before=async()=>{ if(++waiting===2) go(); if(waiting<=2) await both; };
        const results=await Promise.allSettled([ada.begin({what:'a',key:'tickets|k'}),boris.begin({what:'b',key:'tickets|k'})]);
        assert.deepEqual(results.map(one=>one.status).sort(),['fulfilled','rejected']);
        assert.match(results.find(one=>one.status==='rejected').reason.reason,/^check with (Ada|Boris)/);
    }
});

test('the same tickets are not created again after the first person has finished',async()=>{
    const site=wiki(),ada=site.person('Ada'),boris=site.person('Boris');
    await ada.begin({what:'Create tickets',key:'tickets|k',seeds:[{key:'tickets|old',what:'Create tickets',links:'DEMO-1',at:site.clock-3*86400000}]});
    await ada.done('tickets|k','DEMO-7 DEMO-8');
    await ada.release();
    await assert.rejects(boris.begin({what:'t',key:'tickets|k'}),error=>/check with Ada, who already did this on 2026-01-12: DEMO-7 DEMO-8/.test(error.reason));
    await assert.rejects(boris.begin({what:'t',key:'tickets|old'}),/DEMO-1|./);
    await boris.begin({what:'t',key:'tickets|other'});
    await boris.release();
    await ada.begin({what:'t',key:'tickets|k'});
    await ada.release();
    site.clock+=15*86400000;
    await boris.begin({what:'t',key:'tickets|k'});
});

test('a daily message is refused only when it was already sent, not while someone works',async()=>{
    const site=wiki(),ada=site.person('Ada'),boris=site.person('Boris');
    await ada.begin({what:'tickets'});
    await boris.begin({what:'Daily',key:'teams|d|ask',hold:false});
    await assert.rejects(ada.begin({what:'Daily',key:'teams|d|ask',hold:false}),/./);
    assert.equal(parse(site.page.body.storage.value).holder.name,'Ada');
});

test('without the page nothing is allowed, and an unreadable page is not treated as free',async()=>{
    const site=wiki(),ada=site.person('Ada');
    site.down=true;
    await assert.rejects(ada.begin({what:'x'}),error=>/^nothing was changed/.test(error.reason));
    site.down=false;
    await ada.begin({what:'x'});
    site.page.body.storage.value='<table><tr><td>Ada</td><td>soon</td><td>later</td><td>x</td><td>id</td></tr></table>';
    await assert.rejects(site.person('Boris').begin({what:'y'}),error=>/cannot be read/.test(error.reason));
});

test('the page keeps special characters and survives the Confluence editor',()=>{
    const state={holder:{name:'Š & <b>',since:0,until:minute,what:'a · b',id:'1'},changes:[{at:0,name:'N',what:'w',links:'',id:'2',key:'log:a|B|C'}]};
    assert.deepEqual(parse(render(state)),state);
    const edited=render(state).replaceAll('<td>','<td data-local-id="a"><p local-id="b">').replaceAll('</td>','</p></td>').replaceAll('<tr>','<tr ac:local-id="c">');
    assert.deepEqual(parse(edited),state);
});
