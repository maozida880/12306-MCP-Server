const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');
const config = require('../deploy/modelscope-12306.json');
const pkg = require('../package.json');
const service = config.mcpServers['12306'];
assert.deepEqual(service, {
    command: 'npx',
    args: ['-y', pkg.name + '@' + pkg.version, '--transport', 'stdio'],
});
const snippet = require('node:fs')
    .readFileSync('README.md', 'utf8')
    .split('```json')[1]
    .split('```')[0];
assert.deepEqual(JSON.parse(snippet), config);
// In package mode run the installed executable outside the checkout.
const cwd = process.argv[2] || process.cwd();
const entry = process.argv[2]
    ? require('node:path').join(cwd, 'node_modules', pkg.name, pkg.bin[pkg.name])
    : require.resolve('../build/index.js');
const child = spawn(
    process.execPath,
    [entry, ...service.args.slice(2)],
    {
        cwd,
        stdio: ['pipe', 'pipe', 'inherit'],
        env: { ...process.env, SERVER_PORT: '8080', TRANSPORT_MODE: 'http' },
    },
);
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
async function rpc(id, method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    if (id === undefined) return;
    const message = JSON.parse((await lines.next()).value);
    assert.equal(message.id, id);
    assert(!message.error);
    return message.result;
}
async function run() {
    const info = await rpc(1, 'initialize', {
        protocolVersion: '2025-11-25',
        clientInfo: { name: 'modelscope-smoke', version: '1' },
        capabilities: {},
    });
    assert.equal(info.serverInfo.version, pkg.version);
    await rpc(undefined, 'notifications/initialized', {});
    const { tools } = await rpc(2, 'tools/list', {});
    assert.equal(tools.length, 11);
    assert(tools.some((t) => t.name === 'search-trains'));
    assert(tools.some((t) => t.name === 'recommend-train-trips'));
    const result = await rpc(3, 'tools/call', { name: 'health-check', arguments: {} });
    assert(!result.isError);
    assert.equal(JSON.parse(result.content[0].text).transport, 'stdio');
    console.log('ModelScope config and MCP stdio verified', pkg.version, tools.length);
}
const timer = setTimeout(() => child.kill(), 12000);
run()
    .catch((e) => {
        console.error(e);
        process.exitCode = 1;
    })
    .finally(() => {
        clearTimeout(timer);
        child.stdin.end();
    });
