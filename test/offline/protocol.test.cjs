const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { httpServer } = require('../../build');
const { rpc, post, source, query, init } = require('./fixture.cjs');
async function start(t) {
    const server = httpServer(source);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => {
        server.close();
        server.closeAllConnections();
    });
    return 'http://127.0.0.1:' + server.address().port;
}
test('process stdio is pure JSON-RPC and exits on EOF', { timeout: 10000 }, async (t) => {
    const child = spawn(process.execPath, ['build/index.js', '--transport', 'stdio'], {
        stdio: ['pipe', 'pipe', 'inherit'],
    });
    t.after(() => child.kill());
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const send = (body) => child.stdin.write(JSON.stringify(body) + '\n');
    send(rpc('initialize', init));
    const hello = JSON.parse((await lines.next()).value);
    assert.equal(hello.result.serverInfo.version, require('../../package.json').version);
    send({ method: 'notifications/initialized', jsonrpc: '2.0' });
    send(rpc('tools/list', {}, 2));
    const { result } = JSON.parse((await lines.next()).value);
    assert.equal(result.tools.length, 11);
    assert(result.tools.find((x) => x.name === 'search-trains').outputSchema);
    send(rpc('tools/call', { name: 'get-current-date', arguments: {} }, 3));
    assert.match(
        JSON.parse((await lines.next()).value).result.content[0].text,
        /^\d{4}-\d\d-\d\d$/,
    );
    child.stdin.end();
    assert.equal((await once(child, 'exit'))[0], 0);
});
test(
    'Streamable HTTP handshake, host/origin, results and tool errors',
    { timeout: 10000 },
    async (t) => {
        const root = await start(t);
        assert.equal((await fetch(root + '/health')).status, 200);
        assert.equal(
            (await fetch(root + '/mcp', { headers: { Origin: 'https://example.invalid' } })).status,
            403,
        );
        const url = root + '/mcp';
        const res = await post(url, rpc('initialize', init));
        assert.equal(res.body.result.protocolVersion, init.protocolVersion);
        const call = async (name, args) =>
            (await post(url, rpc('tools/call', { name, arguments: args }))).body.result;
        const asJson = async (...args) => JSON.parse((await call(...args)).content[0].text);
        const results = await Promise.all([
            call('search-trains', query),
            call('recommend-train-trips', { ...query, strategy: 'cheapest' }),
        ]);
        assert.equal(results[0].structuredContent.returned, 3);
        assert.equal(results[1].structuredContent.trains[0].totalPrice, 40);
        assert.equal((await asJson('get-stations-code-in-city', { city: '北京' })).length, 2);
        assert.equal(
            (await asJson('get-station-code-by-names', { stationNames: '北京南站' }))['北京南']
                .station_code,
            'VNP',
        );
        assert.equal(
            (await asJson('get-station-code-of-citys', { citys: '北京|上海' }))['北京']
                .station_code,
            'BJP',
        );
        assert.equal(
            (await asJson('get-station-by-telecode', { stationTelecode: 'VNP' })).station_name,
            '北京南',
        );
        const q = {
            fromStation: '北京南站',
            toStation: '天津站',
            date: '明天',
            format: 'json',
            limitedNum: 1,
        };
        assert.equal((await asJson('get-tickets', q)).length, 1);
        assert.equal(
            (
                await asJson('get-interline-tickets', {
                    ...q,
                    toStation: '上海虹桥',
                    middleStation: '南京南',
                })
            )[0].lishi,
            '05:27',
        );
        assert.equal(
            (
                await asJson('get-train-route-stations', {
                    trainCode: 'G123',
                    departDate: '今天',
                    format: 'json',
                })
            ).length,
            0,
        );
        assert.equal((await asJson('health-check', {})).transport, 'http');
        for (const [name, args, code] of [
            ['get-stations-code-in-city', { city: '未知' }, 'STATION_NOT_FOUND'],
            ['search-trains', { ...query, date: '2099-01-01' }, 'NOT_ON_SALE'],
            ['search-trains', { ...query, date: 'invalid' }, 'INVALID_DATE'],
        ]) {
            const error = await call(name, args);
            assert.equal(error.isError, true);
            assert.equal(JSON.parse(error.content[0].text).code, code);
        }
    },
);
test('legacy SSE session handshake and tools/list', { timeout: 10000 }, async (t) => {
    const root = await start(t);
    const controller = new AbortController();
    t.after(() => controller.abort());
    const stream = await fetch(root + '/sse', { signal: controller.signal });
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = '';
    async function data() {
        while (!rest.includes('\n\n')) {
            const r = await reader.read();
            if (r.done) throw Error('unexpected EOF');
            rest += r.value.replace(/\r/g, '');
        }
        const i = rest.indexOf('\n\n');
        const frame = rest.slice(0, i);
        rest = rest.slice(i + 2);
        return frame
            .split('\n')
            .find((l) => l.startsWith('data:'))
            .slice(5)
            .trim();
    }
    const endpoint = await data();
    assert.match(endpoint, /^\/message\?sessionId=/);
    for (const body of [
        rpc('initialize', init),
        { method: 'notifications/initialized', jsonrpc: '2.0' },
        rpc('tools/list', {}, 2),
    ]) {
        const result = await fetch(root + endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
        });
        assert.equal(result.status, 202);
        if (body.id) {
            const r = JSON.parse(await data());
            assert.equal(r.id, body.id);
            if (body.id === 2) assert.equal(r.result.tools.length, 11);
        }
    }
    controller.abort();
});
