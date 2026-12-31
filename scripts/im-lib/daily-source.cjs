'use strict';

// Reads the sprint board, incidents and release tickets for the daily. Writing happens only in create and save,
// and both run after a person clicks.
const {documentOf} = require('./work.cjs');

const stop = reason => Object.assign(Error(reason),{reason});
const quote = value => '"'+String(value).replace(/["\\]/g,'\\$&')+'"';
const escape = value => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const time = value => { const at = Date.parse(value); if (!Number.isFinite(at)) throw Error('Invalid observation'); return at; };

// Atlassian document format to plain text, with the people it mentions.
function plain(node, mentions = []) {
    if (!node) return '';
    if (node.type === 'text') return node.text;
    if (node.type === 'mention') { const name = String(node.attrs?.text ?? '').replace(/^@/,''); mentions.push({id:node.attrs?.id,name}); return '@'+name; }
    if (node.type === 'inlineCard') return node.attrs?.url ?? '';
    if (node.type === 'hardBreak') return '\n';
    return (node.content ?? []).map(child => plain(child,mentions)).join('')+(['paragraph','heading','codeBlock'].includes(node.type) ? '\n' : '');
}

function validate(daily) {
    const texts = value => Array.isArray(value) && value.every(one => typeof one === 'string');
    if (!daily || typeof daily !== 'object' || !/^\d+$/.test(daily.boardId) || !/^[A-Z][A-Z_0-9]*$/.test(daily.project) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(daily.time ?? '10:00') || !texts(daily.blockedStatuses ?? []) || !texts(daily.releaseStatuses ?? []) ||
        ['sendAt','replyAt'].some(one => daily.teams?.[one] !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(daily.teams[one])) ||
        (daily.teams?.replyAt !== undefined && !(daily.teams.sendAt < daily.teams.replyAt)) ||
        [daily.pointsField,daily.flagField].some(one => one !== undefined && !/^customfield_\d+$/.test(one)) ||
        (daily.releaseSprint !== undefined && !Number.isSafeInteger(daily.releaseSprint)) || (daily.notesParentId !== undefined && !/^\d+$/.test(daily.notesParentId)))
        throw Error('Invalid daily configuration');
    return {blockedStatuses:(daily.blockedStatuses ?? ['Blocked','On Hold']).map(one => one.toLowerCase()),
        readyStatuses:(daily.releaseStatuses ?? []).map(one => one.toLowerCase()),time:daily.time ?? '10:00',sendAt:daily.teams?.sendAt,replyAt:daily.teams?.replyAt,quietDays:daily.quietDays ?? 3};
}

// Reading and writing that the daily and the planning share.
function boardClient({board:daily,jira,extra = []}, env, get = fetch) {
    const {origin} = jira, email = env.ATLASSIAN_EMAIL || env.JIRA_EMAIL;
    if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/.test(origin) || !email || !env.JIRA_PAT) throw Error('Invalid Jira configuration');
    const headers = {authorization:'Basic '+Buffer.from(email+':'+env.JIRA_PAT).toString('base64'),accept:'application/json','content-type':'application/json'};
    async function call(path, method = 'GET', body) {
        let response;
        try { response = await get(origin+path,{method,headers,redirect:'error',signal:AbortSignal.timeout(20000),body:body && JSON.stringify(body)}); }
        // The request may have arrived, so a blind retry could write twice.
        catch (error) { throw method === 'GET' || path.includes('/search/') ? error : stop('no answer. Check in Atlassian before you try again'); }
        if (response.ok) return response.status === 204 ? null : response.json();
        let why = '';
        if (method !== 'GET') try { const reply = await response.json(); why = [...(reply.errorMessages ?? []),...Object.entries(reply.errors ?? {}).map(one => one.join(': '))].join('; ').slice(0,300); } catch { /* not JSON */ }
        throw Object.assign(Error('HTTP '+response.status),why && {reason:'HTTP '+response.status+' · '+why});
    }
    const fields = ['summary','status','assignee','issuetype','created','updated','priority','parent','comment','issuelinks','components','subtasks',
        ...[daily.pointsField,daily.flagField,...extra].filter(Boolean)];
    // With a limit the newest results are enough. Without one, a cut list would mislead.
    async function search(jql, limit) {
        const found = [];
        let token;
        for (let page = 0; page < 5; page++) {
            const data = await call('/rest/api/3/search/jql','POST',{jql,fields,expand:'changelog',maxResults:100,...(token && {nextPageToken:token})});
            if (!Array.isArray(data.issues)) throw Error('Invalid observation');
            found.push(...data.issues);
            token = data.nextPageToken;
            if (!token || found.length >= limit) return limit ? found.slice(0,limit) : found;
        }
        throw stop('more than 500 tickets');
    }
    async function commentsOf(key, comment) {
        const all = comment?.total > comment?.comments.length ? (await call('/rest/api/3/issue/'+key+'/comment?orderBy=-created&maxResults=30')).comments : comment?.comments ?? [];
        return all.map(one => { const mentions = []; return {at:time(one.created),by:one.author?.displayName ?? 'Unknown',byId:one.author?.accountId,app:one.author?.accountType === 'app',text:plain(one.body,mentions).trim(),mentions}; })
            .sort((a,b) => a.at-b.at);
    }
    const url = key => origin+'/browse/'+key;
    // "14 sub-RFCs", from Jira itself, because a reading does not hold every sub-task.
    function contains(list = []) {
        const types = new Set(list.map(one => one.fields?.issuetype?.name)), name = types.size === 1 && [...types][0] || 'Sub-task';
        return list.length ? list.length+' '+name.replace(/^S/,'s')+(list.length > 1 ? 's' : '') : undefined;
    }
    async function ticket({key,fields:f,changelog}, columns) {
        const moves = (changelog?.histories ?? []).flatMap(entry => entry.items.filter(item => item.field === 'status')
            .map(item => ({from:item.fromString,to:item.toString,at:time(entry.created),by:entry.author?.displayName}))).sort((a,b) => a.at-b.at);
        const complete = (changelog?.histories?.length ?? 0) >= (changelog?.total ?? 0);
        const index = columns.findIndex(one => one.ids.includes(f.status.id)), category = f.status.statusCategory?.key;
        const phase = index < 0 ? {new:'todo',done:'done'}[category] ?? 'work' : index === 0 ? 'todo' : index === columns.length-1 ? 'done' : 'work';
        return {key,url:url(key),title:f.summary.trim(),type:f.issuetype?.name,sub:Boolean(f.issuetype?.subtask),contains:contains(f.subtasks),parent:f.parent && {key:f.parent.key,title:f.parent.fields?.summary},
            status:f.status.name,column:columns[index]?.name,phase,owner:f.assignee?.displayName ?? null,ownerId:f.assignee?.accountId,severity:f.priority?.name,
            points:daily.pointsField ? f[daily.pointsField] ?? null : undefined,flagged:Boolean(daily.flagField && f[daily.flagField]?.length),
            sprintIds:(f[daily.sprintField] ?? []).map(one => one.id),criteria:f.description === undefined ? undefined : /acceptance criteria/i.test(plain(f.description)),
            description:f.description === undefined ? undefined : plain(f.description).trim(),labels:f.labels,
            created:time(f.created),updated:time(f.updated),components:(f.components ?? []).map(one => one.name),
            statusSince:moves.at(-1)?.at ?? (complete ? time(f.created) : undefined),moves,comments:await commentsOf(key,f.comment),
            links:(f.issuelinks ?? []).map(link => { const other = link.outwardIssue ?? link.inwardIssue;
                return {phrase:link.outwardIssue ? link.type.outward : link.type.inward,key:other.key,url:url(other.key),status:other.fields.status.name,done:other.fields.status.statusCategory?.key === 'done'}; })};
    }
    const columnsOf = async () => (await call('/rest/agile/1.0/board/'+daily.boardId+'/configuration')).columnConfig.columns
        .map(one => ({name:one.name,ids:one.statuses.map(status => status.id)})).filter(one => one.ids.length);
    // One page per title, one h2 per saved part. Saving a part again replaces only that part.
    async function saveNotes(notes, title, parent, intro) {
        const wiki = (path,method,body) => call('/wiki/api/v2'+path,method,body);
        const found = (await wiki('/pages/'+parent+'/children?limit=250')).results.find(one => one.title === title);
        const page = found && await wiki('/pages/'+found.id+'?body-format=storage');
        const linked = text => escape(text).replace(/\b[A-Z][A-Z0-9]+-\d+\b/g,key => '<a href="'+url(key)+'">'+key+'</a>');
        const section = '<h2>'+escape(notes.title)+'</h2>'+notes.sections.map(one => '<h3>'+escape(one.title)+'</h3><ul>'+one.list.map(text => '<li><p>'+linked(text)+'</p></li>').join('')+'</ul>').join('');
        const chunks = (page?.body.storage.value ?? '<p>'+escape(intro)+'</p>').split(/(?=<h2[\s>])/);
        const at = chunks.findIndex(one => one.replace(/<\/h2>[\s\S]*/,'').replace(/<[^>]+>/g,'').trim() === notes.title);
        if (at >= 0) chunks[at] = section; else chunks.splice(chunks[0]?.startsWith('<h2') ? 0 : 1,0,section);
        const body = {representation:'storage',value:chunks.join('')};
        const id = page ? (await wiki('/pages/'+page.id,'PUT',{id:page.id,status:'current',title,body,version:{number:page.version.number+1}})).id :
            (await wiki('/pages','POST',{spaceId:(await wiki('/pages/'+parent)).spaceId,parentId:parent,title,status:'current',body})).id;
        return origin+'/wiki/pages/viewpage.action?pageId='+id;
    }
    return {call,search,ticket,columnsOf,url,saveNotes};
}

function dailySource({daily,jira}, env, get = fetch) {
    const {call,search,ticket,columnsOf,url,saveNotes} = boardClient({board:daily,jira},env,get);
    // Tickets of other projects named in recent comments, such as an access request, with their status.
    async function mentioned(tickets, now) {
        const named = new Map(tickets.map(one => [one.key,[...new Set(one.comments.filter(comment => now-comment.at < 14*86400000)
            .flatMap(comment => comment.text.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? []))].filter(key => !key.startsWith(daily.project+'-'))]));
        const keys = [...new Set([...named.values()].flat())].slice(0,50), found = new Map();
        // One by one: a word such as UTF-8 looks like a key, and one unknown key fails a whole search.
        await Promise.all(keys.map(async key => {
            try { const {fields:f} = await call('/rest/api/3/issue/'+key+'?fields=status'); found.set(key,{key,url:url(key),status:f.status.name,done:f.status.statusCategory?.key === 'done'}); }
            catch { /* not a ticket, or no access */ }
        }));
        return tickets.map(one => ({...one,mentioned:named.get(one.key).flatMap(key => found.get(key) ?? [])}));
    }
    async function read({now,since}) {
        const [columns,active] = await Promise.all([columnsOf(),call('/rest/agile/1.0/board/'+daily.boardId+'/sprint?state=active')]);
        const sprints = active.values.filter(one => String(one.originBoardId ?? daily.boardId) === daily.boardId), ids = sprints.map(one => one.id).join(',');
        const gaps = sprints.length ? [] : ['There is no active sprint on the board.'], minutes = Math.ceil((now-since)/60000);
        const list = async jql => jql ? Promise.all((await search(jql)).map(one => ticket(one,columns))) : [];
        const part = async (name, jql) => { try { return await list(jql); } catch (error) { gaps.push(name+' could not be read: '+(error.reason ?? error.message)+'.'); return []; } };
        const worked = columns.slice(1,-1).flatMap(one => one.ids).join(',');
        const [sprintTickets,outside,releases,waiting,incidents,closedIncidents] = await Promise.all([
            // Without the sprint there is no daily, so this one may fail the reading.
            list(ids && 'sprint in ('+ids+') ORDER BY rank'),
            part('Work outside the sprint',worked && 'project = '+daily.project+' AND status in ('+worked+') AND updated >= "-7d"'+(ids && ' AND (sprint is EMPTY OR sprint not in ('+ids+'))')),
            part('Release tickets',daily.releaseSprint && 'sprint = '+daily.releaseSprint+' AND statusCategory != Done ORDER BY updated DESC'),
            part('Tickets that wait for a release',daily.releaseStatuses?.length && 'project = '+daily.project+' AND issuetype not in subTaskIssueTypes() AND status in ('+daily.releaseStatuses.map(quote).join(',')+') AND updated >= "-14d" ORDER BY updated DESC'),
            part('Open incidents',jira.filterId && 'filter = '+jira.filterId+' ORDER BY created DESC'),
            part('Closed incidents',daily.closedIncidentsJql && '('+daily.closedIncidentsJql+') AND statusCategoryChangedDate >= "-'+minutes+'m"')]);
        // A sub-task can be in work while its main ticket is not. People are shown the main ticket.
        const read = new Set([...sprintTickets,...outside].map(one => one.key));
        const parents = [...new Set([...sprintTickets,...outside].filter(one => one.sub && one.parent && !read.has(one.parent.key)).map(one => one.parent.key))];
        if (parents.length) outside.push(...await part('Main tickets of sub-tasks','key in ('+parents.join(',')+')'));
        if (!daily.closedIncidentsJql) gaps.push('Closed incidents are not configured.');
        const people = new Map([...sprintTickets,...outside,...releases,...waiting].filter(one => one.ownerId).map(one => [one.ownerId,one.owner]));
        const sprint = sprints[0];
        return {sprint:sprint && {name:sprints.map(one => one.name).join(', '),goal:sprint.goal ?? '',start:time(sprint.startDate),end:time(sprint.endDate)},
            sprintTickets:await mentioned(sprintTickets,now),outside:await mentioned(outside,now),releases,waiting,incidents,closedIncidents,gaps,
            people:[...people].map(([id,name]) => ({id,name})).sort((a,b) => a.name.localeCompare(b.name))};
    }
    async function create({parent,title,description,ownerId}) {
        const {key} = await call('/rest/api/3/issue','POST',{fields:{project:{key:daily.project},parent:{key:parent},issuetype:{name:daily.taskType ?? 'Sub-task'},summary:title,
            ...(description && {description:documentOf(description)}),...(ownerId && {assignee:{accountId:ownerId}})}});
        return {key,url:url(key)};
    }
    const save = (notes, sprintName) => saveNotes(notes,'Daily notes – '+sprintName,daily.notesParentId,'Written by ViperOnCall when the daily is finished. Newest day first.');
    return {read,create,...(daily.notesParentId && {save})};
}

// Synthetic board. Writing stays in memory.
function demoDaily(clock = Date.now) {
    const now = clock(), hours = count => now-count*3600000;
    const ticket = (key,title,status,phase,extra = {}) => ({key,title,status,phase,url:'https://jira.example.invalid/browse/'+key,type:extra.sub ? 'Sub-task' : 'Story',sub:false,
        owner:null,points:extra.sub ? null : 3,created:hours(300),updated:hours(5),statusSince:hours(30),moves:[],comments:[],links:[],components:[],column:{todo:'To Do',work:'In Progress',done:'Done'}[phase],...extra});
    const says = (by,text,ago,mentions = []) => ({by,byId:by,text,at:hours(ago),mentions});
    let next = 50;
    return {
        read:async () => ({sprint:{name:'Demo sprint 1',goal:'Show the daily',start:hours(72),end:now+240*3600000},gaps:[],
            people:['Ada','Boris','Mina'].map(name => ({id:name,name})),
            sprintTickets:[
                ticket('DEMO-20','Export of monthly reports','In Progress','work',{contains:'1 sub-task',owner:'Ada',ownerId:'Ada'}),
                ticket('DEMO-21','Write the export job','Code Review','work',{sub:true,parent:{key:'DEMO-20'},owner:'Ada',statusSince:hours(2),moves:[{from:'In Progress',to:'Code Review',at:hours(2),by:'Ada'}],comments:[says('Ada','Ready for review.',2)]}),
                ticket('DEMO-22','Replace the old client','Blocked','work',{owner:'Boris',comments:[says('Boris','Unable to test, the service is unavailable. See HELP-7.',4)],mentioned:[{key:'HELP-7',status:'Open',done:false,url:'https://jira.example.invalid/browse/HELP-7'}]}),
                ticket('DEMO-23','New filter on the overview','Open','todo',{owner:'Mina',points:null})],
            outside:[ticket('DEMO-24','Fix a slow query','In Progress','work',{owner:'Mina',comments:[says('Ada','@Mina is the index needed?',6,[{id:'Mina',name:'Mina'}])]})],
            releases:[ticket('DEMO-30','[example-api] Monthly reports','Open','todo',{owner:'Ada',links:[{phrase:'relates to',key:'DEMO-20',status:'In Progress',done:false,url:'https://jira.example.invalid/browse/DEMO-20'}]})],
            waiting:[ticket('DEMO-25','Shorter session','Pending Go Live','done',{owner:'Boris'})],
            incidents:[ticket('DEMO-1','New report without an owner','Open','todo',{created:hours(1),severity:'High'}),ticket('DEMO-2','Investigation needs a follow-up','In Progress','work',{owner:'Boris',severity:'Medium'})],
            closedIncidents:[ticket('DEMO-4','Certificate renewed','Closed','done',{owner:'Mina',moves:[{from:'In Progress',to:'Closed',at:hours(3),by:'Mina'}]})]}),
        create:async () => { const key = 'DEMO-'+next++; return {key,url:'https://jira.example.invalid/browse/'+key}; },
        save:async () => 'https://wiki.example.invalid/daily'
    };
}

module.exports = {boardClient,dailySource,demoDaily,validate,plain};
