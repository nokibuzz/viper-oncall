'use strict';

// Known problems live in Confluence: an overview page and under it one page per component, with an h2 per entry.
// Playbooks stay on a single page.
const defaultTitle = 'On-call Copilot – known problems';
// Resolved: a person says that it is solved, and nobody has proved it yet.
const confirmed = 'confirmed', draft = 'draft', resolved = 'resolved';

const escape = value => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const named = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',middot:'·',hellip:'…',bdquo:'„',ldquo:'“',rdquo:'”',lsquo:'‘',rsquo:'’',dstrok:'đ',scaron:'š',Scaron:'Š',ndash:'–',mdash:'—',rarr:'→'};
const decode = value => value.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, name) => name[0] === '#' ?
    String.fromCodePoint(Number(name[1].toLowerCase() === 'x' ? '0'+name.slice(1) : name.slice(1))) : named[name] ?? all);
const plain = html => decode(html.replace(/<br\s*\/?>|<\/(p|li|h\d)>/gi,'\n').replace(/<[^>]+>/g,''))
    .replace(/\n{3,}/g,'\n\n').trim();

const sections = body => body.split(/(?=<h2[\s>])/);
function parseEntry(chunk) {
    const title = /^<h2[^>]*>([\s\S]*?)<\/h2>/.exec(chunk);
    if (!title) return null;
    const lines = plain(chunk.slice(title[0].length)).split('\n');
    const key = lines.find(line => line.startsWith('Key:'))?.slice(4).trim();
    if (!key) return null;
    const status = lines.find(line => line.startsWith('Status:')) ?? '';
    const resolvedAt = lines.find(line => line.startsWith('Resolved at:'))?.slice(12).trim();
    return {key, title:plain(title[1]), status:[confirmed,resolved].find(one => status.includes(one)) ?? draft,...(resolvedAt && {resolvedAt}),
        date:/\d{4}-\d\d-\d\d/.exec(status)?.[0] ?? '',seen:lines.find(line => line.startsWith('Seen in:'))?.slice(8).trim() ?? '',
        text:lines.filter(line => !/^(Key|Status|Seen in|Resolved at):/.test(line)).join('\n').trim()};
}
const parse = body => sections(body).map(parseEntry).filter(Boolean);
const lozenge = status => '<ac:structured-macro ac:name="status"><ac:parameter ac:name="colour">'+({[confirmed]:'Green',[resolved]:'Blue'}[status] ?? 'Yellow')+
    '</ac:parameter><ac:parameter ac:name="title">'+escape(status)+'</ac:parameter></ac:structured-macro>';
// A line such as "Cause: ..." starts a paragraph with a bold label.
const rich = line => escape(line).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/https:\/\/[^\s<]+/g,url => '<a href="'+url+'">'+url+'</a>');
function paragraphs(text) {
    const parts = [];
    for (const line of text.split(/\r?\n/)) {
        const label = /^([A-Z][\w ]{1,30}):(?= |$)/.exec(line);
        const html = label ? '<strong>'+label[0]+'</strong>'+rich(line.slice(label[0].length)) : rich(line);
        if (label || !parts.length) parts.push(html); else parts[parts.length-1] += '<br />'+html;
    }
    return parts.map(part => '<p>'+part+'</p>').join('');
}
function render({key,title,status,text,date,seen,resolvedAt}) {
    return '<h2>'+escape(title)+'</h2><p>Status: '+lozenge(status)+' · '+escape(date)+'</p>'+paragraphs(text)+
        (status === resolved && resolvedAt ? '<p>Resolved at: '+escape(resolvedAt)+'</p>' : '')+(seen ? '<p>Seen in: '+escape(seen)+'</p>' : '')+'<p>Key: <code>'+escape(key)+'</code></p>';
}
const pagePrefix = 'Known problems – ';
function componentOf(key) {
    const [type,rest] = [key.slice(0,key.indexOf(':')),key.slice(key.indexOf(':')+1)];
    return type === 'panel' ? rest.split('|')[1] : type === 'log' ? rest.split('|')[0] : type === 'jira' ? 'Tickets' : 'Alerts';
}
// Only the Overview part is rewritten. Text that people added stays.
function overview(body, entries) {
    const rest = sections(body).filter(part => !parseEntry(part) && !/^<h2[^>]*>Overview<\/h2>/.test(part));
    const lead = rest[0]?.startsWith('<h2') ? '' : rest.shift() ?? '';
    const sorted = [...entries].sort((a,b) => a.component.localeCompare(b.component) || b.date.localeCompare(a.date));
    const rows = sorted.map((entry,index) => '<tr><td>'+(entry.component === sorted[index-1]?.component ? '' :
        '<a href="'+escape(entry.url)+'"><strong>'+escape(entry.component)+'</strong></a>')+'</td><td>'+escape(entry.title)+'</td><td>'+
        lozenge(entry.status)+'</td><td>'+escape(entry.date)+'</td></tr>');
    const of = status => entries.filter(entry => entry.status === status).length, fixed = of(confirmed), marked = of(resolved);
    return lead+'<h2>Overview</h2><p>'+(entries.length-fixed-marked)+' open · '+(marked ? marked+' marked as resolved · ' : '')+fixed+' confirmed. Click a component for causes and fixes.</p>'+
        '<table><tbody><tr><th>Component</th><th>Problem</th><th>Status</th><th>Updated</th></tr>'+rows.join('')+'</tbody></table>'+rest.join('');
}
// A draft never replaces an entry that a person has confirmed, unless a person reopens it.
function upsert(body, entry) {
    const parts = sections(body);
    const index = parts.findIndex(part => parseEntry(part)?.key === entry.key);
    if (index < 0) return body + render(entry);
    if (parseEntry(parts[index]).status === confirmed && entry.status !== confirmed && !entry.reopen)
        throw Error('Entry already confirmed');
    parts[index] = render(entry);
    return parts.join('');
}

function store({origin,parentId,title=defaultTitle,single=false}, env, get = fetch) {
    const email = env.ATLASSIAN_EMAIL || env.JIRA_EMAIL;
    if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(origin) || !/^\d+$/.test(parentId) || !email || !env.JIRA_PAT)
        throw Error('Invalid Confluence configuration');
    const headers = {authorization:'Basic '+Buffer.from(email+':'+env.JIRA_PAT).toString('base64'),
        accept:'application/json','content-type':'application/json'};
    async function call(path, method = 'GET', body) {
        const response = await get(origin+'/wiki/api/v2'+path,{method,headers,redirect:'error',
            signal:AbortSignal.timeout(12000),body:body && JSON.stringify(body)});
        if (!response.ok) throw Error('Confluence HTTP '+response.status);
        return response.json();
    }
    const address = id => origin+'/wiki/pages/viewpage.action?pageId='+id;
    const children = async id => (await call('/pages/'+id+'/children?limit=100')).results;
    const page = id => call('/pages/'+id+'?body-format=storage');
    async function find() {
        const found = (await children(parentId)).find(one => one.title === title);
        return found && page(found.id);
    }
    async function write(current, parent, name, value) {
        if (current?.body.storage.value === value) return current.id;
        if (current) {
            await call('/pages/'+current.id,'PUT',{id:current.id,status:'current',title:name,
                body:{representation:'storage',value},version:{number:current.version.number+1}});
            return current.id;
        }
        const {spaceId} = await call('/pages/'+parent);
        return (await call('/pages','POST',{spaceId,parentId:parent,title:name,status:'current',body:{representation:'storage',value}})).id;
    }
    const intro = '<p>Maintained by ViperOnCall. A draft is unverified. Confirmed means that a person has checked the fix. '+
        'No fix is applied without a human decision.</p>';
    async function componentPages(index) {
        const found = (await children(index.id)).filter(one => one.title.startsWith(pagePrefix));
        return new Map(await Promise.all(found.map(async one => [one.title.slice(pagePrefix.length),await page(one.id)])));
    }
    const entriesOf = (pages, index) => {
        const placed = [...pages].flatMap(([component,one]) => parse(one.body.storage.value).map(entry => ({...entry,component,url:address(one.id)})));
        // Entries of the earlier layout are still on the overview page.
        return [...placed,...parse(index.body.storage.value).filter(entry => !placed.some(one => one.key === entry.key))
            .map(entry => ({...entry,component:componentOf(entry.key),url:address(index.id)}))];
    };
    return {
        async read() {
            const index = await find();
            if (!index) return [];
            return single ? parse(index.body.storage.value) : entriesOf(await componentPages(index),index);
        },
        async save(entry) {
            let index = await find();
            if (single) {
                const value = upsert(index?.body.storage.value ?? intro,entry);
                return {entries:parse(value),url:address(await write(index,parentId,title,value))};
            }
            index ??= await page(await write(null,parentId,title,intro));
            const pages = await componentPages(index), known = entriesOf(pages,index), changed = new Map();
            const before = known.find(one => one.key === entry.key);
            // The entry of the earlier layout moves first, so its confirmed status is respected.
            for (const old of known.filter(one => one.url === address(index.id))) changed.set(old.component,
                upsert(changed.get(old.component) ?? pages.get(old.component)?.body.storage.value ?? '',old));
            const home = before?.component ?? componentOf(entry.key);
            changed.set(home,upsert(changed.get(home) ?? pages.get(home)?.body.storage.value ?? '',entry));
            // Component pages are written before the overview drops anything.
            for (const [component,value] of changed) {
                const id = await write(pages.get(component),index.id,pagePrefix+component,value);
                pages.set(component,{id,body:{storage:{value}}});
            }
            const entries = entriesOf(pages,index);
            await write(index,parentId,title,overview(index.body.storage.value,entries));
            return {entries,url:address(pages.get(home).id)};
        }
    };
}

module.exports = {plain,escape,store,parse,render,upsert,overview,componentOf,confirmed,draft,resolved};
