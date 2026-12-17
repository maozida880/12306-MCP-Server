const assert = require('node:assert/strict');
const { init, rpc, post } = require('../test/offline/fixture.cjs');
const root = process.argv[2] ?? 'http://127.0.0.1:8080';
async function main() {
    const health = await fetch(root + '/health');
    assert.equal(health.status, 200);
    const call = async (method, args, id) => {
        const result = await post(root + '/mcp', rpc(method, args, id));
        assert.equal(result.status, 200);
        assert.equal(result.body.id, id);
        assert(!result.body.error);
        return result.body.result;
    };
    assert.equal(
        (await call('initialize', init, 1)).serverInfo.version,
        require('../package.json').version,
    );
    const tools = await call('tools/list', {}, 2);
    assert(tools.tools.some((t) => t.name === 'recommend-train-trips'));
    assert.match(
        (await call('tools/call', { name: 'get-current-date', arguments: {} }, 3)).content[0].text,
        /^\d{4}-\d\d-\d\d$/,
    );
    console.log('MCP HTTP smoke passed');
}
main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
