'use strict';

// Environment groups in priority order. The first group is production.
const plain = value => String(value ?? '').toLowerCase().replace(/[^a-z0-9.]/g,'');
const site = member => member.split('.')[0];

// Without configured groups every prefix seen in the logs is its own group.
function groupsOf(config, logs = {}) {
    if (config.environments?.length) return config.environments;
    const groups = new Map();
    for (const name of Object.keys(logs)) groups.set(site(name),[...(groups.get(site(name)) ?? []),name]);
    return [...groups].map(([name,members]) => ({name:name.toUpperCase(),members}));
}
function groupIndex(groups, environment) {
    const value = plain(environment);
    return value ? groups.findIndex(({name,members}) => plain(name) === value ||
        members.some(member => plain(site(member)) === site(value))) : -1;
}
const sitesOf = group => [...new Set(group.members.map(site))];

// Where a card is listed: production, then tickets, then the other groups in configured order.
function place(groups, environment) {
    if (!environment) return {group:'Tickets',rank:1};
    const index = groupIndex(groups,environment);
    if (index < 0) return {group:String(environment).toUpperCase(),rank:9999};
    const sites = sitesOf(groups[index]);
    const at = sites.findIndex(one => plain(one) === site(plain(environment)));
    return {group:groups[index].name, ...(sites.length > 1 && at >= 0 && {site:sites[at].toUpperCase()}),
        rank:index === 0 ? 0 : index*100+(at < 0 ? 99 : at)};
}
function validate(environments) {
    if (environments === undefined) return;
    if (!Array.isArray(environments) || environments.some(group => typeof group?.name !== 'string' || !group.name.trim() ||
        !Array.isArray(group.members) || !group.members.length ||
        group.members.some(member => typeof member !== 'string' || !/^[\w-]+(\.[\w-]+)*$/.test(member))))
        throw Error('Invalid environments');
}

module.exports = {groupsOf,groupIndex,place,sitesOf,validate};
