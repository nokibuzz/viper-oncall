'use strict';

// Which version runs where, and which code it was built from. Read-only: a version file per environment in
// GitLab, release tags of the service and the build names in Jenkins. An unknown version stays unknown.
const {readFileSync} = require('node:fs');
const {parseEnv} = require('node:util');

const safe = value => typeof value === 'string' && /^[\w][\w.-]*$/.test(value);
const secret = ({envFile},name) => {
    const value = parseEnv(readFileSync(envFile,'utf8'))[name];
    if (!value) throw Error('Missing credential');
    return value;
};
function reader(base, headers, get) {
    const root = new URL(base);
    if (root.protocol !== 'https:') throw Error('Invalid address');
    return async path => {
        const response = await get(new URL(path,root).href,{headers,redirect:'error',signal:AbortSignal.timeout(12000)});
        if (response.status === 404) return null;
        if (!response.ok) throw Error('HTTP '+response.status);
        return response;
    };
}

function deployments({deploy,jenkins}, get = fetch) {
    const git = deploy && reader(deploy.url,{'PRIVATE-TOKEN':secret(deploy,deploy.tokenName)},get);
    const ci = jenkins && reader(jenkins.url,{authorization:'Basic '+Buffer.from(secret(jenkins,jenkins.userName)+':'+
        secret(jenkins,jenkins.tokenName)).toString('base64')},get);
    const id = encodeURIComponent;

    async function version(component, environment) {
        const project = deploy.projects[environment];
        if (!project || !safe(component)) return null;
        const file = await git('api/v4/projects/'+id(project)+'/repository/files/'+id(component+'/release-data.yaml')+'/raw?ref=master');
        return file && (/^version:\s*["']?([\w.+-]+)/m.exec(await file.text())?.[1] ?? null);
    }
    async function builds(component) {
        if (!ci || !safe(component)) return [];
        const reply = await ci(jenkins.folder+'/job/'+component+'/api/json?tree='+
            id('jobs[name,builds[number,result,building,displayName,timestamp,url]{0,30}]'));
        return reply ? ((await reply.json()).jobs ?? []).flatMap(job => (job.builds ?? []).map(build =>
            ({...build,branch:decodeURIComponent(job.name)}))) : [];
    }
    // A build also lists the commits of its shared libraries. Only the one of the service itself counts.
    async function commit(component, build) {
        const detail = await ci(new URL(build.url).pathname.slice(1)+'api/json?tree='+id('actions[lastBuiltRevision[SHA1],remoteUrls]'));
        const own = url => url.replace(/\.git$/,'').toLowerCase().endsWith('/'+(deploy.services+'/'+component).toLowerCase());
        const sha = detail && (await detail.json()).actions?.find(action => action?.remoteUrls?.some(own))?.lastBuiltRevision?.SHA1;
        return /^[0-9a-f]{40}$/.test(sha ?? '') ? sha : undefined;
    }
    // A release tag is exact. Otherwise the build with this name tells the branch and commit.
    async function origin(component, found, list) {
        const tag = component+'-'+found;
        if (deploy.services && await git('api/v4/projects/'+id(deploy.services+'/'+component)+'/repository/tags/'+id(tag)))
            return {ref:tag,kind:'release tag'};
        const build = list.find(one => one.displayName === found);
        if (!build) return {};
        const sha = await commit(component,build);
        return {ref:build.branch,kind:'branch',...(sha && {sha})};
    }
    return {
        builds,commit,
        async read(component, environments) {
            const list = await builds(component);
            const rows = await Promise.all(environments.map(async environment => {
                const found = await version(component,environment);
                return found && {environment,version:found,...await origin(component,found,list)};
            }));
            const latest = branch => list.filter(one => one.branch === branch).sort((a,b) => b.number-a.number)[0];
            const main = latest('master') ?? latest('main');
            return {component,running:rows.filter(Boolean),...(main && {build:{branch:main.branch,version:main.displayName,
                result:main.building ? 'RUNNING' : main.result,at:main.timestamp,url:main.url}})};
        }
    };
}

module.exports = {deployments};
