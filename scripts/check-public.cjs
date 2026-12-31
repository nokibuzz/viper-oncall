'use strict';

// Looks for secrets, private addresses and words of a company in the files, the history and the author of commits.
// The words stand in a private file outside the repository, one per line, so the list itself is never published.
const {execFileSync} = require('node:child_process');
const {existsSync, readFileSync} = require('node:fs');
const {homedir} = require('node:os');
const {join} = require('node:path');

const git = (...args) => execFileSync('git',args,{encoding:'utf8',maxBuffer:256e6,stdio:['ignore','pipe','ignore']});
const list = process.env.ONCALL_PRIVATE_TERMS ?? join(homedir(),'.config','oncall-copilot','private-terms.txt');
const terms = existsSync(list) ? readFileSync(list,'utf8').split('\n').map(one => one.trim()).filter(one => one && !one.startsWith('#')) : [];
const secrets = [/sk-ant-[\w-]{8,}/,/\bsk-[A-Za-z0-9_-]{24,}/,/\bglpat-[\w-]{12,}/,/\bgh[pousr]_\w{20,}/,/\bgithub_pat_\w{20,}/,/\bglsa_\w{16,}/,/\bxox[abprs]-[\w-]{10,}/,/\bATATT[\w=-]{20,}/,
    /\bAKIA[0-9A-Z]{16}\b/,/\bkey_[0-9a-f]{40,}/,/eyJ[\w-]{15,}\.[\w-]{15,}/,/-----BEGIN [A-Z ]*PRIVATE KEY/,/https?:\/\/[^\s/:@'"]+:[^\s/@'"]{6,}@/,/[?&]sig=[\w%-]{20,}/];
const personal = [/\/(?:Users|home)\/(?!me\b|you\b|user\b)[a-z][\w.-]+/];
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
const own = terms.map(term => new RegExp('(?<![a-z0-9])'+escape(term)+'(?![a-z0-9])','i'));
const found = [];
const look = (name, text) => text.split('\n').forEach((line,index) => {
    for (const [kind,rules] of [['secret',secrets],['home folder',personal],['private word',own]])
        // The text itself is not printed, because this output can end up in a log.
        if (rules.some(rule => rule.test(line))) found.push(kind+' in '+name+':'+(index+1));
});
const files = [...new Set(git('ls-files','-c','-o','--exclude-standard','-z').split('\0').filter(Boolean))].filter(existsSync);
for (const file of files) { look('file name',file); look(file,readFileSync(file,'latin1').includes('\0') ? '' : readFileSync(file,'utf8')); }
let commits = 0;
try {
    commits = Number(git('rev-list','--count','--all'));
    if (commits) for (const [name,...args] of [['history','log','--all','-p','--no-color'],['commit authors','log','--all','--format=%an %ae %cn %ce %s']]) look(name,git(...args));
} catch { /* no commits yet */ }
const author = (() => { try { return git('config','user.name')+git('config','user.email'); } catch { return ''; } })();
look('the Git name or email of the next commit (git config user.name, user.email)',author);
if (found.length) { console.error([...new Set(found)].slice(0,60).join('\n')+'\n'+found.length+' to solve before publishing.'); process.exitCode = 1; }
else console.log(files.length+' files and '+commits+' commits checked, '+terms.length+' private words. Nothing private found.'+
    (terms.length ? '' : '\nNo private words are listed in '+list+', so company names were not checked.'));
