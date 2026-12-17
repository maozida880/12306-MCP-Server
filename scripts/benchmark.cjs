// Exercise the actual HTTP/MCP server with an injected offline railway.
const { once } = require('node:events');
const fs = require('node:fs');
const { getEncoding } = require('js-tiktoken');
const { httpServer } = require('../build');
const { source, post, rpc, init, query } = require('../test/offline/fixture.cjs');
const { today, shift } = require('../build/core');
const { outputSchema } = require('../build/rank');
const cases = [];
const preferences = {
    balanced: '综合推荐',
    fastest: '历时最短',
    cheapest: '价格最低',
    comfortable: '优先舒适',
    least_transfer: '最少换乘',
    earliest_arrival: '最早到达',
};
for (const [date, offset] of [
    ['今天', 0],
    ['明天', 1],
    ['后天', 2],
    [shift(today(), 3), 3],
]) {
    for (const [strategy, label] of Object.entries(preferences)) {
        for (const [prompt, options, expected] of [
            ['北京南到天津站，预算 50 元', { maxPrice: 50 }, 'D4'],
            ['北京南到天津站，13:00 后出发', { departAfter: '13:00' }, 'G5'],
            ['北京南到天津站，10:00 前到达（含）', { arriveBy: '10:00' }, 'G1'],
            ['北京南到天津站，预算 20 元', { maxPrice: 20 }, 'NO_MATCH'],
            [
                '北京南经南京南到上海虹桥，二等座',
                { to: '上海虹桥', mode: 'transfer', via: '南京南', seatTypes: ['二等座'] },
                'G65',
            ],
        ])
            cases.push({
                prompt: date + prompt + '，' + label,
                arguments: { ...query, date, strategy, ...options },
                expected,
                day: shift(today(), offset),
            });
    }
}
async function main() {
    const server = httpServer(source);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        const url = 'http://127.0.0.1:' + server.address().port + '/mcp';
        const invoke = (name, args, id) =>
            post(url, rpc('tools/call', { name, arguments: args }, id));
        const hello = await post(url, rpc('initialize', init));
        if (!hello.body.result?.serverInfo) throw Error('Handshake failed');
        const counts = { total: cases.length, http: 0, mcp: 0, schema: 0, correct: 0 };
        const latency = [],
            failures = [];
        for (const [i, c] of cases.entries()) {
            const start = performance.now();
            try {
                const { status, body } = await invoke('recommend-train-trips', c.arguments, i + 2);
                latency.push(performance.now() - start);
                if (status !== 200) throw Error('HTTP');
                counts.http++;
                if (body.id !== i + 2 || !body.result || body.result.isError || body.error)
                    throw Error('MCP');
                counts.mcp++;
                const result = outputSchema.parse(body.result.structuredContent);
                counts.schema++;
                const train = result.trains[0];
                if (
                    result.partial ||
                    result.date !== c.day ||
                    (train?.legs[0].code ?? result.status) !== c.expected ||
                    (c.expected === 'G65' &&
                        (train.legs[1]?.code !== 'G4791' ||
                            train.totalPrice !== 110 ||
                            !train.legs[1].depart.startsWith(shift(c.day, 1))))
                )
                    throw Error('wrong itinerary');
                counts.correct++;
            } catch (e) {
                failures.push({ case: c.prompt, error: e.message });
            }
        }
        const dense = {
            ...source,
            direct: async (...args) => {
                const [, , , ticket] = await source.direct(...args);
                return Array.from({ length: 100 }, (_, i) => ({
                    ...ticket,
                    start_train_code: 'G' + (i + 1),
                    train_no: String(i + 1),
                }));
            },
        };
        const { searchSchema, search } = require('../build/rank');
        const legacy = await dense.direct('VNP', 'TJP', today());
        const compact = await search(dense, searchSchema.parse({ ...query, date: '今天' }));
        const enc = getEncoding('o200k_base');
        const fullTokens = enc.encode(JSON.stringify(legacy)).length;
        const sameCountFullTokens = enc.encode(
            JSON.stringify(legacy.slice(0, compact.returned)),
        ).length;
        const compactTokens = enc.encode(JSON.stringify(compact)).length;
        latency.sort((a, b) => a - b);
        const report = {
            node: process.version,
            source: 'offline fixtures, loopback HTTP, sequential',
            counts,
            failures,
            p95ms: Number(latency[Math.ceil(latency.length * 0.95) - 1]?.toFixed(2)),
            tokens: {
                encoding: 'o200k_base',
                fullRows: legacy.length,
                compactRows: compact.returned,
                fullTokens,
                compactTokens,
                sameCountFullTokens,
                sameCountReductionPercent: Number(
                    (100 - (100 * compactTokens) / sameCountFullTokens).toFixed(2),
                ),
                reductionPercent: Number((100 - (100 * compactTokens) / fullTokens).toFixed(2)),
            },
        };
        console.log(JSON.stringify(report, null, 2));
        fs.writeFileSync(
            'benchmark-results.json',
            JSON.stringify({ ...report, cases }, null, 2) + '\n',
        );
        if (failures.length) process.exitCode = 1;
    } finally {
        server.close();
        server.closeAllConnections();
    }
}
main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
