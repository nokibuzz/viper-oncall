const test = require('node:test');
const assert = require('node:assert/strict');
const {discover} = require('../../../scripts/mcp-discover.cjs');

test('discovers paginated schemas, closes connection and never calls tools', async () => {
    const calls = [];
    const client = {
        connect: async () => calls.push('connect'),
        listTools: async ({cursor}) => {
            calls.push(cursor || 'first');
            return cursor ? {tools: [{name: 'query', inputSchema: {type: 'object'}}]}
                : {tools: [{name: 'metadata'}], nextCursor: 'second'};
        },
        close: async () => calls.push('close'),
        callTool: async () => assert.fail('Discovery must not invoke tools')
    };
    const report = await discover(client, {});
    assert.deepEqual(calls, ['connect', 'first', 'second', 'close']);
    assert.deepEqual(report.tools.map(t => t.name), ['metadata', 'query']);
    assert.deepEqual(report.tools[1].inputSchema, {type: 'object'});
});

test('rejects repeated pagination without returning a partial catalog', async () => {
    let closed = false;
    await assert.rejects(discover({connect: async () => {},
        listTools: async () => ({tools: [], nextCursor: 'same'}),
        close: async () => { closed = true; }
    }, {}), /Repeated catalog cursor/);
    assert.equal(closed, true);
});

test('connection failure closes the transport and produces no success result', async () => {
    let closed = false;
    await assert.rejects(discover({connect: async () => { throw new Error('offline'); },
        close: async () => { closed = true; }
    }, {}), /offline/);
    assert.equal(closed, true);
});

test('CLI failure never echoes credentials, private configuration or partial output', () => {
    const {spawnSync} = require('node:child_process');
    const result = spawnSync(process.execPath, ['scripts/mcp-discover.cjs',
        '--config', '/missing/private-fixture-token-value', '--server', 'test', '--sdk-root', '/missing'],
    {encoding: 'utf8'});
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.includes('private-fixture-token-value'), false);
    assert.match(result.stderr, /MCP discovery failed/);
});
