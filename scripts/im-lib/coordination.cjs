'use strict';

// Two people must not create the same tickets or merge requests. One Confluence page says who is making changes now
// and what was created recently. Confluence accepts a page update only with the next version number, so of two
// simultaneous writes one is refused, and that person reads the page again and sees the other name.
const {plain, escape} = require('./knowledge.cjs');

const defaultTitle = 'On-call Copilot – who is working';
const stop = reason => Object.assign(Error(reason),{reason});
const day = 86400000;
const intro = '<p>Maintained by ViperOnCall. One person at a time makes changes. Everyone else is told whom to ask. '+
    'If a computer was switched off in the middle, delete the row or wait until the time under Until. Times are in UTC.</p>';
const heads = {now:['Person','Since','Until','Last change','Id'],done:['When','Person','Change','Links','Id','Key']};

const table = (head, rows) => '<table><tbody><tr>'+head.map(one => '<th>'+one+'</th>').join('')+'</tr>'+
    rows.map(cells => '<tr>'+cells.map(one => '<td>'+escape(one ?? '')+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
const iso = at => new Date(at).toISOString();
function render({holder,changes}) {
    return intro+'<h2>Working now</h2>'+table(heads.now,holder ? [[holder.name,iso(holder.since),iso(holder.until),holder.what,holder.id]] : [])+
        '<h2>Recent changes</h2><p>Kept for 14 days. Delete a row to allow the same change again.</p>'+
        table(heads.done,changes.map(one => [iso(one.at),one.name,one.what,one.links,one.id,one.key]));
}
// People may open the page in the editor, which adds attributes and paragraphs, so only rows and cells are read.
function parse(body) {
    const rows = [...body.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)].map(([,row]) =>
        [...row.matchAll(/<td\b[^>]*?(?:\/>|>([\s\S]*?)<\/td>)/g)].map(([,cell]) => plain(cell ?? ''))).filter(cells => cells.some(Boolean));
    const time = value => { const at = Date.parse(value); if (!Number.isFinite(at)) throw stop('the page about who is working cannot be read. Check its tables in Confluence'); return at; };
    let holder = null;
    const changes = [];
    for (const cells of rows) {
        if (cells.length === heads.now.length) {
            const [name,since,until,what,id] = cells;
            // With two rows the later one counts.
            if (!holder || time(until) > holder.until) holder = {name,since:time(since),until:time(until),what,id};
        } else if (cells.length === heads.done.length) {
            const [at,name,what,links,id,key] = cells;
            changes.push({at:time(at),name,what,links,id,key});
        } else throw stop('the page about who is working cannot be read. Check its tables in Confluence');
    }
    return {holder,changes};
}

function coordination({origin,parentId,title = defaultTitle,minutes = 60}, env, get = fetch, clock = Date.now) {
    const email = env.ATLASSIAN_EMAIL || env.JIRA_EMAIL;
    if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(origin) || !/^\d+$/.test(parentId) || !email || !env.JIRA_PAT ||
        !Number.isFinite(minutes) || minutes < 5 || minutes > 480) throw Error('Invalid coordination configuration');
    const headers = {authorization:'Basic '+Buffer.from(email+':'+env.JIRA_PAT).toString('base64'),accept:'application/json','content-type':'application/json'};
    async function call(path, method = 'GET', body) {
        const response = await get(origin+path,{method,headers,redirect:'error',signal:AbortSignal.timeout(12000),body:body && JSON.stringify(body)});
        if (!response.ok) throw Object.assign(Error('Confluence HTTP '+response.status),{status:response.status});
        return response.json();
    }
    const url = id => origin+'/wiki/pages/viewpage.action?pageId='+id;
    let person = null, pageId = null, shown = null, queue = Promise.resolve();
    const me = async () => {
        if (!person) {
            const {accountId,displayName} = await call('/rest/api/3/myself');
            if (!accountId || !displayName) throw Error('Jira did not say who you are');
            person = {id:accountId,name:displayName};
        }
        return person;
    };
    async function find() {
        if (!pageId) for (let next = '/wiki/api/v2/pages/'+parentId+'/children?limit=250'; next && !pageId;) {
            const found = await call(next);
            pageId = found.results.find(one => one.title === title)?.id ?? null;
            next = found._links?.next;
        }
        if (!pageId) return null;
        try { return await call('/wiki/api/v2/pages/'+pageId+'?body-format=storage'); }
        catch (error) { if (error.status === 404) pageId = null; throw error; }
    }
    async function load() {
        const page = await find(), now = clock(), read = page ? parse(page.body.storage.value) : {holder:null,changes:[]};
        const state = {holder:read.holder?.until > now ? read.holder : null,changes:read.changes.filter(one => now-one.at < 14*day)};
        shown = {...state,at:now};
        return {page,state};
    }
    async function write(page, state) {
        const value = render(state);
        if (page) await call('/wiki/api/v2/pages/'+page.id,'PUT',{id:page.id,status:'current',title,
            body:{representation:'storage',value},version:{number:page.version.number+1,message:'ViperOnCall'}});
        else {
            const {spaceId} = await call('/wiki/api/v2/pages/'+parentId);
            pageId = (await call('/wiki/api/v2/pages','POST',{spaceId,parentId,title,status:'current',body:{representation:'storage',value}})).id;
        }
        shown = {...state,at:clock()};
    }
    // Reads, applies the change and writes. After a refused or unanswered write it reads again, because someone else
    // may have been faster. Without a confirmed write nothing is allowed.
    async function update(change) {
        let failed;
        for (let attempt = 0; attempt < 4; attempt++) {
            const {page,state} = await load();
            const next = change(structuredClone(state));
            if (!next) return;
            try { return await write(page,next); }
            catch (error) {
                if (error.status && ![400,409].includes(error.status)) throw error;
                failed = error;
            }
        }
        throw failed;
    }
    // Actions of one computer wait for each other, so they do not refuse each other.
    const inOrder = job => { const run = queue.then(job); queue = run.catch(() => {}); return run; };
    const until = at => new Date(at).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'});
    const closed = async job => {
        try { return await job(); }
        catch (error) {
            if (error.reason) throw error;
            throw stop('nothing was changed, because the page about who is working could not be updated ('+(error.name === 'TimeoutError' ? 'timeout' : error.message)+')');
        }
    };
    return {
        // Called before every change. key names a thing that must exist once, such as the tickets of one problem.
        // hold: false checks only the key. seeds are own earlier changes that the page does not know yet.
        begin:({what,key,hold = true,seeds = []}) => inOrder(() => closed(async () => {
            const {id,name} = await me();
            await update(state => {
                const now = clock(), before = JSON.stringify(state), {holder} = state;
                if (hold && holder && holder.id !== id)
                    throw stop('check with '+holder.name+', who is making changes until '+until(holder.until)+' ('+holder.what+')');
                const same = key && state.changes.find(one => one.key === key && one.id !== id);
                if (same) throw stop('check with '+same.name+', who already did this on '+iso(same.at).slice(0,10)+': '+(same.links || same.what));
                // Not every click needs a new page version.
                if (hold && (!holder || holder.what !== what || holder.until-now < (minutes-10)*60000))
                    state.holder = {id,name,since:holder?.since ?? now,until:now+minutes*60000,what};
                for (const one of [...seeds,...(key ? [{key,what,at:now}] : [])])
                    if (now-one.at < 14*day && !state.changes.some(known => known.key === one.key)) state.changes.unshift({links:'',...one,id,name});
                return JSON.stringify(state) === before ? null : state;
            });
        })),
        // Adds the links after the change. The change itself is done, so a failure here must not look like one.
        done:(key, links) => inOrder(async () => {
            const {id} = await me();
            await update(state => {
                const one = state.changes.find(known => known.key === key && known.id === id);
                if (!one || one.links === links) return null;
                one.links = links;
                return state;
            });
        }).catch(() => {}),
        release:() => inOrder(async () => {
            const {id} = await me();
            await update(state => state.holder?.id === id ? {...state,holder:null} : null);
        }),
        refresh:() => inOrder(async () => { await me(); await load(); }),
        state() {
            const holder = shown?.holder;
            return holder && holder.until > clock() ? {name:holder.name,what:holder.what,until:holder.until,mine:holder.id === person?.id,...(pageId && {url:url(pageId)})} : null;
        }
    };
}

module.exports = {coordination,parse,render,defaultTitle};
