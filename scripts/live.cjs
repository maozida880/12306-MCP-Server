// Explicit opt-in. No production requests in CI.
const assert = require('node:assert/strict');
const { Railway, routeStops } = require('../build/query');
const { search, searchSchema, outputSchema } = require('../build/rank');
const { sessionManager } = require('../build/http-client');
async function main() {
    const source = new Railway();
    const stations = await source.stations();
    assert.equal(stations.resolve('北京南站').code, 'VNP');
    console.log('Stations', stations.codes.size, source.cache.source);
    const q = { date: '明天', from: '北京南站', to: '天津站', limit: 3 };
    const result = outputSchema.parse(await search(source, searchSchema.parse(q)));
    assert(result.total > 0);
    assert(result.returned > 0);
    assert(result.trains.every((t) => t.legs[0].from === '北京南' && t.legs[0].to === '天津'));
    console.log('Direct', result.date, result.total, result.returned);
    const stops = await routeStops(source, 'G1', q.date);
    assert(stops.length > 1);
    console.log('G1 stops', stops.length);
    const page = await source.page('VNP', 'AOH', result.date, 'NKH', '0', false);
    assert(page.middleList.length > 0);
    const { transfer } = require('../build/tickets');
    for (const raw of page.middleList)
        assert.equal(transfer(raw, result.date).ticketList.length, 2);
    console.log('Parsed transfer candidates', page.middleList.length);
}
main()
    .catch((e) => {
        console.error(e.message);
        process.exitCode = 1;
    })
    .finally(() => sessionManager.cleanup());
