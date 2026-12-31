'use strict';

// Posts one message to a Teams channel through a Workflows webhook. The address is a secret, so it is read from an env file.
const {readFileSync} = require('node:fs');
const {parseEnv} = require('node:util');

const stop = reason => Object.assign(Error(reason),{reason});
const hosts = /\.(logic\.azure\.com|api\.powerplatform\.com|webhook\.office\.com)$/;

// Markdown of the card must not change because of a ticket title.
const literal = text => text.replace(/([\\`*_[\]])/g,'\\$1');
// The sign-in name in Teams is first.last at the domain of the company. Only people who are asked something are mentioned.
function mentionsOf(asked, {domain,only} = {}) {
    if (!domain) return [];
    return asked.filter(name => !only || only.includes(name)).flatMap(name => {
        const local = name.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim().split(/\s+/).join('.');
        return /^[a-z-]+(\.[a-z-]+)+$/.test(local) ? [{type:'mention',text:'<at>'+name+'</at>',mentioned:{id:local+'@'+domain,name}}] : [];
    });
}
function card({title,parts,asked = [],thread}, browse, settings) {
    const found = mentionsOf(asked,settings), used = new Set();
    const linked = text => literal(text.replaceAll(browse,'')).replace(/\b[A-Z][A-Z0-9]+-\d+\b/g,key => '['+key+']('+browse+key+')');
    const block = (text, extra) => ({type:'TextBlock',text,wrap:true,spacing:'Small',...extra});
    // The ticket comes first, what is said about it below in a quieter colour.
    const bullets = lines => lines.flatMap(line => line.split('\n').map((text,index) => block(linked(text),index ? {isSubtle:true,spacing:'None'} : {})));
    // One mention per person, with everything that person is asked below it.
    const blocksOf = list => list.flatMap(one => { if (!one.who) return bullets([one]);
        const person = found.find(({mentioned}) => mentioned.name === one.who);
        if (person) used.add(person.mentioned.id);
        return [block('👤 '+(person ? person.text : literal(one.who)),{weight:'Bolder',spacing:'Medium'}),...bullets(one.list)]; });
    const body = [block(literal(title),{size:'Large',weight:'Bolder'}),...parts.flatMap(part => [block([part.icon,part.title].filter(Boolean).join(' '),{size:'Medium',weight:'Bolder',spacing:'Large',separator:true}),
        ...blocksOf(part.list),...(part.legend ? [block(part.legend,{size:'Small',isSubtle:true})] : [])])];
    // The workflow of the answers finds the questions in the channel by this text, which is also in their title.
    const entities = found.filter(one => used.has(one.mentioned.id));
    return {type:'message',attachments:[{contentType:'application/vnd.microsoft.card.adaptive',content:{$schema:'http://adaptivecards.io/schemas/adaptive-card.json',type:'AdaptiveCard',version:'1.4',...(thread && {fallbackText:thread}),msteams:{width:'Full',...(entities.length && {entities})},body}}]};
}
// The answers can have their own webhook, whose workflow replies in the thread of the questions.
function teamsChannel({envFile,urlName,replyUrlName = urlName,mentions}, origin, get = fetch) {
    if (typeof envFile !== 'string' || typeof urlName !== 'string' || typeof replyUrlName !== 'string' ||
        (mentions !== undefined && (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(mentions?.domain) || (mentions.only !== undefined && !Array.isArray(mentions.only))))) throw Error('Invalid Teams configuration');
    return async (message, kind) => {
        let url;
        try { url = new URL(parseEnv(readFileSync(envFile,'utf8'))[kind === 'reply' ? replyUrlName : urlName]); } catch { throw stop('the Teams webhook address is missing in the env file'); }
        if (url.protocol !== 'https:' || !hosts.test(url.hostname)) throw stop('the Teams webhook address is not a Teams or Power Automate address');
        let response;
        try { response = await get(url.href,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'content-type':'application/json'},body:JSON.stringify(card(message,origin+'/browse/',mentions))}); }
        catch { throw stop('Teams did not answer. Check the channel before you send again'); }
        if (!response.ok) throw stop('Teams HTTP '+response.status);
    };
}

module.exports = {teamsChannel,card};
