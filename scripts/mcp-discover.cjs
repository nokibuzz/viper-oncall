#!/usr/bin/env node
'use strict';

const {readFile} = require('node:fs/promises');
const {resolve, join} = require('node:path');
const {pathToFileURL} = require('node:url');

// Metadata discovery only. No tools/call, log retrieval or operational actions.
async function discover(client, transport) {
    try {
        await client.connect(transport, {timeout: 10000});
        const tools = [];
        const cursors = new Set();
        let cursor;
        for (let page = 0; page < 10; page++) {
            const result = await client.listTools(cursor ? {cursor} : {}, {timeout: 10000});
            tools.push(...result.tools);
            if (tools.length > 500) throw new Error('Tool catalog exceeds discovery limit.');
            if (!result.nextCursor) return {tools};
            if (cursors.has(result.nextCursor)) throw new Error('Repeated catalog cursor.');
            cursor = result.nextCursor;
            cursors.add(cursor);
        }
        throw new Error('Tool catalog is incomplete after ten pages.');
    } finally {
        await client.close();
    }
}

function parseArgs(args) {
    const options = {};
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i];
        if (!['--config', '--server', '--sdk-root', '--bearer-token-env'].includes(key)
                || !args[i + 1] || args[i + 1].startsWith('--') || options[key])
            throw new Error('Invalid arguments.');
        options[key] = args[i + 1];
    }
    for (const key of ['--config', '--server', '--sdk-root'])
        if (!options[key]) throw new Error('Missing required argument.');
    return options;
}

async function main(args) {
    const options = parseArgs(args);
    const config = JSON.parse(await readFile(options['--config'], 'utf8'));
    const server = config.mcpServers?.[options['--server']];
    if (!server?.url || server.type && server.type !== 'http'
            || server.headers && Object.keys(server.headers).length)
        throw new Error('Expected HTTP server without inline credentials.');
    const url = new URL(server.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
        throw new Error('Expected HTTPS endpoint without credentials or URL parameters.');
    const headers = {};
    if (options['--bearer-token-env']) {
        const name = options['--bearer-token-env'];
        if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error('Invalid environment variable name.');
        const token = process.env[name];
        if (!token || /[\s\x00-\x1f\x7f]/.test(token)) throw new Error('Missing or invalid token.');
        headers.Authorization = 'Bearer ' + token;
    }
    const sdk = resolve(options['--sdk-root'], 'node_modules/@modelcontextprotocol/sdk/dist/esm/client');
    const {Client} = await import(pathToFileURL(join(sdk, 'index.js')).href);
    const {StreamableHTTPClientTransport} = await import(pathToFileURL(join(sdk, 'streamableHttp.js')).href);
    const client = new Client({name: 'oncall-discovery', version: '0.1.0'}, {capabilities: {}});
    // Keep credentials at the configured origin; never follow an SSO redirect.
    const transport = new StreamableHTTPClientTransport(url, {
        requestInit: {headers},
        fetch: (input, init = {}) => {
            if (new URL(input instanceof Request ? input.url : input).origin !== url.origin)
                throw new Error('Cross-origin discovery request refused.');
            return fetch(input, {...init, redirect: 'error', signal: init.signal
                ? AbortSignal.any([init.signal, AbortSignal.timeout(10000)]) : AbortSignal.timeout(10000)});
        },
        reconnectionOptions: {maxReconnectionDelay: 1000, initialReconnectionDelay: 1000,
            reconnectionDelayGrowFactor: 1, maxRetries: 0}
    });
    console.log(JSON.stringify(await discover(client, transport), null, 2));
}

module.exports = {discover, parseArgs};
if (require.main === module) {
    const timer = setTimeout(() => {
        console.error('MCP discovery timed out. No catalog available.');
        process.exit(2);
    }, 30000);
    main(process.argv.slice(2)).catch(() => {
        // SDK errors can include endpoints, headers or returned private text.
        console.error('MCP discovery failed. Check arguments, SDK, VPN/DNS and server authentication. No catalog available.');
        process.exitCode = 2;
    }).finally(() => clearTimeout(timer));
}
