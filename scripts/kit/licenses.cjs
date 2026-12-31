'use strict';

// Writes the license texts of the libraries that esbuild put into the packaged program.
const {existsSync, readFileSync, readdirSync, writeFileSync} = require('node:fs');
const {join} = require('node:path');

const [,,meta,out] = process.argv;
const folders = new Set(Object.keys(JSON.parse(readFileSync(meta,'utf8')).inputs).flatMap(path => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(path)?.[1] ?? []));
const parts = [...folders].sort().map(folder => {
    const {name,version,license} = JSON.parse(readFileSync(join(folder,'package.json'),'utf8'));
    const file = readdirSync(folder).find(one => /^(licen[cs]e|copying)/i.test(one));
    if (!file && !license) throw Error('No license found for '+name);
    return name+' '+version+' ('+license+')\n\n'+(file && existsSync(join(folder,file)) ? readFileSync(join(folder,file),'utf8').trim() : 'License: '+license);
});
writeFileSync(out,'This program contains these libraries.\n\n'+parts.join('\n\n'+'-'.repeat(70)+'\n\n')+'\n');
console.error(parts.length+' library licenses: '+[...new Set(parts.map(one => /\(([^)]*)\)/.exec(one)[1]))].join(', '));
