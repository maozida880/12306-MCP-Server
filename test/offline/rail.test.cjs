const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { js, stations, names, raw, via, source, query } = require('./fixture.cjs');
const { travelDate, shift, today, parseStations, StationCache } = require('../../build/core');
const { leg, transfer, parseTicketsData } = require('../../build/tickets');
const { unwrap, candidates } = require('../../build/query');
const { search, searchSchema, outputSchema } = require('../../build/rank');
const request = (options = {}, src = source, recommend = false) =>
    search(src, searchSchema.parse({ ...query, ...options }), recommend);
const transferQuery = {
    fromStation: '北京南',
    toStation: '上海虹桥',
    date: '明天',
    middleStation: '南京南',
    limitedNum: 1,
};
test('Shanghai midnight, week and leap day', () => {
    assert.equal(today(Date.parse('2028-02-28T16:00Z')), '2028-02-29');
    assert.equal(travelDate('明天', '2028-02-28'), '2028-02-29');
    assert.equal(travelDate('下周一', '2026-12-13'), '2026-12-14');
    assert.equal(travelDate('后天', '2026-12-31'), '2027-01-02');
});
for (const date of ['2026-02-29', '2026-01-01', '2026-12-32', 'invalid', '2026-2-17'])
    test('reject ' + date, () =>
        assert.throws(() => travelDate(date, '2026-02-01'), { code: 'INVALID_DATE' }),
    );
test('configurable presale boundary', () => {
    assert.equal(travelDate('2026-12-15', '2026-12-01', 15), '2026-12-15');
    assert.throws(() => travelDate('2026-12-16', '2026-12-01', 15), { code: 'NOT_ON_SALE' });
});
test('station aliases, names, codes and exact scope', () => {
    assert.equal(stations.resolve('北京南站').code, 'VNP');
    assert(stations.resolve('北京市').accepts('VNP'));
    assert(!stations.resolve('北京站').accepts('VNP'));
    assert(!stations.resolve('BJP').accepts('VNP'));
    assert(stations.resolve('bjp', 'city').accepts('VNP'));
    assert.throws(() => stations.resolve('__proto__'), { code: 'STATION_NOT_FOUND' });
});
test('station assignment is parsed as data only', () => {
    for (const v of [
        js + 'fn()',
        js.replace('北京南', 'a;bad'),
        '<html>',
        "var station_names='@no';",
    ])
        assert.throws(() => parseStations(v));
});
test('coalesce cold loads, persist validated snapshot, stale fallback on invalid refresh', async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'rail-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const rows = Array.from(
        { length: 2100 },
        (_, i) =>
            '@s|站' +
            i +
            '|' +
            [676, 26, 1].map((d) => String.fromCharCode(65 + (Math.floor(i / d) % 26))).join('') +
            '|s|s|0|1|城市|||',
    );
    const data = js.replace("';", rows.join('') + "';");
    let count = 0;
    const cache = new StationCache(async () => {
        count++;
        return data;
    }, dir);
    await Promise.all([cache.get(), cache.get(), cache.get()]);
    assert.equal(count, 1);
    const fallback = new StationCache(async () => js, dir);
    await fallback.get();
    assert.equal(fallback.source, 'cache');
    await fs.writeFile(join(dir, 'stations.json'), JSON.stringify({ js: data, at: 0 }));
    const stale = new StationCache(async () => js, dir);
    assert.equal((await stale.get()).resolve('北京南').code, 'VNP');
    assert.equal(stale.source, 'stale');
});
test('cross-year boarding day is separate from train origin', () => {
    const ticket = leg(
        raw({ start_time: '23:50', lishi: '01:20', arrive_time: '01:10' }),
        '2026-12-31',
        names,
    );
    assert.equal(ticket.start_date, '2026-12-31');
    assert.equal(ticket.arrive_date, '2027-01-01');
});
test('pipe-separated upstream field positions and fare', () => {
    const fields = Array(57).fill('');
    Object.assign(fields, {
        2: 'no',
        3: 'G1',
        6: 'VNP',
        7: 'TJP',
        8: '09:00',
        9: '10:00',
        10: '01:00',
        30: '5',
        39: 'O005450009',
    });
    const row = leg(parseTicketsData([fields.join('|')])[0], today(), names);
    assert.equal(row.prices[0].price, 54.5);
    assert.equal(row.prices[0].num, '5');
});
test('second boarding after midnight; reject inconsistent timing', () => {
    const t = transfer(via(), '2026-12-31');
    assert.equal(t.ticketList[1].start_date, '2027-01-01');
    assert.equal(t.lishi, '05:27');
    assert.throws(() => transfer({ ...via(), wait_time_minutes: 5 }, today()));
});
test('both transfer endpoints checked before limiting, later pages retained', async () => {
    const x = await candidates(source, transferQuery, 'transfer');
    assert.equal(x.rows.length, 1);
    assert(x.rows[0].same_station);
    assert(!x.partial);
    const y = await candidates(
        source,
        { ...transferQuery, middleStation: '南京', limitedNum: 10 },
        'transfer',
    );
    assert.equal(y.rows.length, 2);
    assert(!y.rows[0].same_station);
});
test('stuck pagination returns incomplete result, never unlimited loop', async () => {
    const x = await candidates(
        { ...source, page: async () => ({ middleList: [], can_query: 'Y', result_index: 0 }) },
        transferQuery,
        'transfer',
    );
    assert(x.partial);
});
test('partial upstream outage preserves direct trains', async () => {
    const x = await request(
        { mode: 'both' },
        {
            ...source,
            page: async () => {
                throw Error('offline');
            },
        },
    );
    assert(x.partial && x.matched > 0);
});
test('failures do not turn into empty business responses', () => {
    for (const [value, code] of [
        [null, 'DATA_UNAVAILABLE'],
        [{ status: false }, 'DATA_UNAVAILABLE'],
        [{ messages: ['系统繁忙'] }, 'UPSTREAM_BUSY'],
        [{ errorMsg: '未开售' }, 'NOT_ON_SALE'],
    ])
        assert.throws(() => unwrap(value), { code });
});
test('exact station then duration then limit', async () => {
    const { rows } = await candidates(
        source,
        { ...transferQuery, middleStation: '', toStation: '天津站', sortFlag: 'duration' },
        'direct',
    );
    assert.equal(rows[0].start_train_code, 'G5');
});
test('transfer fare is combined and checked against total budget', async () => {
    const q = { mode: 'transfer', to: '上海虹桥', via: '南京南', maxPrice: 110 };
    const r = await request(q);
    assert.equal(r.trains[0].totalPrice, 110);
    assert.equal(r.trains[0].legs.length, 2);
    assert.equal((await request({ ...q, maxPrice: 109 })).status, 'NO_MATCH');
    assert.equal((await request({ ...q, minTransferMinutes: 41 })).status, 'NO_MATCH');
});
test('late arrival deadline excludes overnight travel', async () =>
    assert.equal(
        (await request({ mode: 'transfer', to: '上海虹桥', arriveBy: '23:59' })).matched,
        0,
    ));
for (const [strategy, code] of Object.entries({
    cheapest: 'D4',
    fastest: 'G5',
    earliest_arrival: 'G1',
    comfortable: 'G1',
}))
    test('sort ' + strategy, async () => {
        const r = await request({ strategy });
        assert.equal(r.trains[0].legs[0].code, code);
        if (strategy === 'comfortable') assert.equal(r.trains[0].legs[0].seat, '一等座');
    });
test('sold out vs unknown vs no route', async () => {
    for (const [data, status] of [
        [[], 'NO_ROUTE'],
        [[raw({ ze_num: '无', zy_num: '无' })], 'SOLD_OUT'],
        [[raw({ yp_info: '' })], 'INCOMPLETE'],
    ]) {
        const result = await request(
            {},
            { ...source, direct: async (f, t, d) => data.map((x) => leg(x, d, names)) },
        );
        assert.equal(result.status, status);
    }
});
test('hard constraints and structured results', async () => {
    const r = await request({
        seatTypes: ['二等座'],
        arriveBy: '12:30',
        departAfter: '09:01',
        maxPrice: 40,
    });
    assert.equal(r.returned, 1);
    assert.equal(r.trains[0].legs[0].code, 'D4');
    outputSchema.parse(r);
    await assert.rejects(request({ seatTypes: ['unknown'] }), { code: 'INVALID_FILTER' });
});
test('MMR prefers distinct departures and returns only unique trains', async () => {
    const r = await request(
        { limit: 2 },
        {
            ...source,
            direct: async (f, t, d) =>
                ['09:00', '09:01', '12:00'].map((time, i) =>
                    leg(
                        raw({
                            station_train_code: 'G' + i,
                            start_time: time,
                            arrive_time: ['10:00', '10:01', '13:00'][i],
                        }),
                        d,
                        names,
                    ),
                ),
        },
        true,
    );
    assert.deepEqual(
        r.trains.map((x) => x.legs[0].code),
        ['G0', 'G2'],
    );
});
test('least transfers puts a direct train before a cheaper two-leg trip', async () => {
    const mixed = {
        ...source,
        direct: async (f, t, d) => [
            leg(raw({ to_station_telecode: 'AOH', yp_info: 'O080000020' }), d, names),
        ],
    };
    const r = await request({ mode: 'both', strategy: 'least_transfer', to: '上海虹桥' }, mixed);
    assert.deepEqual(
        r.trains.map((x) => x.legs.length),
        [1, 2],
    );
});
test('preference changes balanced order, never overrides a hard condition', async () => {
    const preferred = { preferredDeparture: '09:00' };
    assert.equal((await request(preferred)).trains[0].legs[0].code, 'G1');
    assert.equal((await request({ ...preferred, maxPrice: 45 })).trains[0].legs[0].code, 'D4');
    await assert.rejects(request({ departAfter: '17:00', arriveBy: '13:00' }), {
        code: 'INVALID_FILTER',
    });
});
test('failed direct source still allows partial transfer results', async () => {
    const r = await request(
        { mode: 'both', to: '上海虹桥' },
        {
            ...source,
            direct: async () => {
                throw Error('direct unavailable');
            },
        },
    );
    assert(r.partial);
    assert.equal(r.trains[0].legs.length, 2);
});
