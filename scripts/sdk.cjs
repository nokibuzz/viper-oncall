'use strict';

const {createRequire} = require('node:module');
const {resolve} = require('node:path');

// The MCP SDK comes with this project. The names are written out so that a bundler can include it.
const own = {
    '@modelcontextprotocol/sdk/client/index.js':() => require('@modelcontextprotocol/sdk/client/index.js'),
    '@modelcontextprotocol/sdk/client/streamableHttp.js':() => require('@modelcontextprotocol/sdk/client/streamableHttp.js'),
    '@modelcontextprotocol/sdk/server/index.js':() => require('@modelcontextprotocol/sdk/server/index.js'),
    '@modelcontextprotocol/sdk/server/stdio.js':() => require('@modelcontextprotocol/sdk/server/stdio.js'),
    '@modelcontextprotocol/sdk/types.js':() => require('@modelcontextprotocol/sdk/types.js')
};
// sdkRoot points to another Node project that has the SDK. It is optional.
const sdkOf = root => root ? createRequire(resolve(root,'package.json')) : name => own[name]();

module.exports = {sdkOf};
