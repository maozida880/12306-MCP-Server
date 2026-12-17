const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const { raw, via, names } = require('./fixture.cjs');
const { today, shift } = require('../../build/core');
const { Railway, routeStops, matchesType } = require('../../build/query');
const { sessionManager, apiClient } = require('../../build/http-client');
const {
    leg,
    transfer,
    TIME_COMPARETOR,
    formatTicketsInfo,
    formatTicketsInfoCSV,
    formatRouteStationsInfo,
    formatInterlinesInfo,
    formatTicketStatus,
} = require('../../build/tickets');
function stub(t, respond) {
    t.after(() => sessionManager.cleanup());
    t.mock.method(axios, 'get', async (url, options) => {
        if (url.endsWith('leftTicket/init'))
            return {
                headers: { 'set-cookie': ['test=abc==; Path=/'] },
                data: "var CLeftTicketUrl='leftTicket/queryX';",
            };
        assert.equal(options.headers.Cookie, 'test=abc==');
        return { data: await respond(url, options.params) };
    });
    return new Railway();
}
test('direct wire format and advertised query path', async (t) => {
    const source = stub(t, (url, p) => {
        assert(url.endsWith('/otn/leftTicket/queryX'));
        assert.equal(p.get('leftTicketDTO.from_station'), 'VNP');
        const fields = Array(57).fill('');
        Object.assign(fields, {
            2: 'A',
            3: 'G7',
            6: 'VNP',
            7: 'TJP',
            8: '19:00',
            9: '19:42',
            10: '00:42',
            30: '有',
            39: 'O005450003',
        });
        return { status: true, data: { result: [fields.join('|')], map: names } };
    });
    const [r] = await source.direct('VNP', 'TJP', today());
    assert.equal(r.from_station, '北京南');
    assert.equal(r.prices[0].price, 54.5);
    assert.equal(sessionManager.getHealthStatus().isHealthy, true);
});
test('never turn malformed ticket payload into a sold-out train', async (t) => {
    const source = stub(t, () => ({ status: true, data: {} }));
    await assert.rejects(source.direct('VNP', 'TJP', today()), { code: 'DATA_UNAVAILABLE' });
});
test('interline fallback reads only the advertised path and passes cursor', async (t) => {
    const source = stub(t, (url, p) => {
        if (url.endsWith('/lcQuery/init')) return "var lc_search_url = '/lcquery/queryX';";
        assert(url.endsWith('/lcquery/queryX'));
        assert.equal(p.get('result_index'), '10');
        assert.equal(p.get('isShowWZ'), 'Y');
        return { status: true, data: { middleList: [via()], can_query: 'N' } };
    });
    const page = await source.page('VNP', 'AOH', today(), 'NKH', '10', true);
    assert.equal(page.middleList.length, 1);
});
test('login page on transfer path does not affect startup', async (t) => {
    const source = stub(t, () => '<html>login</html>');
    await assert.rejects(source.page('VNP', 'AOH', today(), 'NKH', '0', false), {
        code: 'DATA_UNAVAILABLE',
    });
});
test('exact route search rejects prefixes and keeps stop order', async (t) => {
    const source = stub(t, (url, p) => {
        if (url.includes('/search/'))
            return {
                data: [
                    { station_train_code: 'G11', train_no: 'wrong' },
                    { station_train_code: 'G1', train_no: 'correct' },
                ],
            };
        assert.equal(p.get('leftTicketDTO.train_no'), 'correct');
        return {
            data: {
                data: ['北京南', '天津'].map((station_name) => ({
                    station_name,
                    station_train_code: 'G1',
                    running_time: '00:30',
                    arrive_time: '07:15',
                    start_time: '07:17',
                    arrive_day_str: '当日到达',
                    train_class_name: '高速',
                })),
            },
        };
    });
    const results = await routeStops(source, 'g1', '明天');
    assert.match(formatRouteStationsInfo(results), /1\|北京南.*\n2\|天津/);
    assert.deepEqual(await routeStops(source, 'G111', '明天'), []);
});
test('rate limiting returns busy without retrying', async (t) => {
    let attempts = 0;
    const source = stub(t, () => {
        attempts++;
        throw new axios.AxiosError('busy', undefined, undefined, undefined, { status: 429 });
    });
    await assert.rejects(source.direct('VNP', 'TJP', today()), { code: 'UPSTREAM_BUSY' });
    assert.equal(attempts, 1);
    assert.equal(sessionManager.getPoolStatus().inUse, 0);
});
test('simultaneous client calls respect configured concurrency', async (t) => {
    let active = 0,
        peak = 0;
    stub(t, async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 15));
        active--;
        return 'ok';
    });
    await Promise.all([sessionManager.initialize(), sessionManager.initialize()]);
    const values = await Promise.all(
        Array.from({ length: 7 }, () => apiClient.get('https://example.invalid/')),
    );
    assert(values.every((x) => x === 'ok'));
    assert(peak <= 3);
    assert.equal(sessionManager.getPoolStatus().inUse, 0);
});
test('plain text, CSV and transfers include fares and both travel dates', () => {
    const d = '2026-12-31';
    const tk = leg(raw({ dw_flag: '5#1#Q###D#a#b', seat_discount_info: 'O0095' }), d, names);
    assert.match(formatTicketsInfo([tk]), /二等座: 有票 55元/);
    assert.equal(tk.prices[0].discount, 95);
    assert.equal(formatTicketsInfoCSV([tk]).trim().split('\n')[1].split(',').length, 8);
    for (const fn of [formatTicketsInfoCSV, formatTicketsInfo]) assert.match(fn([]), /没有查询到/);
    const result = formatInterlinesInfo([transfer(via(true), d)]);
    assert.match(result, /换站换乘/);
    assert.match(result, /2027-01-01 00:10/);
    assert.match(formatInterlinesInfo([transfer(via(false), d)]), /同站换乘/);
    assert.match(formatInterlinesInfo([transfer({ ...via(), same_train: 'Y' }, d)]), /同车换乘/);
    for (const [value, status] of [
        ['0', '无票'],
        ['3', '剩余3张票'],
        ['候补', '无票需候补'],
        ['--', '未提供余票信息'],
        ['无', '无票'],
    ])
        assert.equal(formatTicketStatus(value), status);
});
test('train types, equipment and chronological sort across dates', () => {
    const date = today();
    const tk = leg(raw({ dw_flag: '5#1#R' }), date, names);
    for (const flag of 'GDZTKO')
        assert(matchesType({ ...tk, start_train_code: flag + '01' }, flag));
    for (const flag of 'FS') {
        assert(matchesType(tk, flag));
        assert(!matchesType(transfer(via(), date), flag));
    }
    assert(!matchesType(tk, 'O'));
    const other = leg(raw({ start_time: '09:10', arrive_time: '10:10' }), date, names);
    const late = leg(raw({ start_time: '12:00', arrive_time: '13:00' }), date, names);
    const next = leg(raw(), shift(date, 1), names);
    for (const fn of [TIME_COMPARETOR.startTime, TIME_COMPARETOR.arriveTime]) {
        assert(fn(tk, other) < 0);
        assert(fn(other, late) < 0);
        assert(fn(late, next) < 0);
    }
});
test('failed initialization can recover, retry transient network errors and release slots', async (t) => {
    const { POOL_CONFIG } = require('../../build/http-client');
    const before = { ...POOL_CONFIG };
    Object.assign(POOL_CONFIG, { maxRetries: 2, retryDelay: 2, minSize: 1 });
    t.after(() => {
        sessionManager.cleanup();
        Object.assign(POOL_CONFIG, before);
    });
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'warn', () => {});
    let initAttempts = 0,
        requests = 0;
    t.mock.method(axios, 'get', async (url) => {
        if (url.endsWith('/init')) {
            if (++initAttempts < 3) throw Error('network');
            return { headers: { 'set-cookie': ['test=a; Path=/'] }, data: 'ok' };
        }
        if (++requests === 1) throw new axios.AxiosError('timeout', 'ECONNABORTED');
        return { data: 'ok' };
    });
    await assert.rejects(sessionManager.initialize(), /Failed to initialize/);
    await sessionManager.initialize();
    assert.equal(await apiClient.get('https://example.invalid/'), 'ok');
    assert.equal(requests, 2);
    assert.equal(sessionManager.getHealthStatus().isHealthy, true);
});
test('saturation queues, returns released session then rejects remaining work on shutdown', async (t) => {
    const { POOL_CONFIG } = require('../../build/http-client');
    t.mock.method(console, 'warn', () => {});
    stub(t, () => ({}));
    await sessionManager.initialize();
    const held = [];
    for (let i = 0; i < POOL_CONFIG.maxSize; i++) held.push(await sessionManager.getSession());
    const first = sessionManager.getSession();
    const second = sessionManager.getSession();
    assert.equal(sessionManager.getHealthStatus().pendingRequests, 2);
    sessionManager.releaseSession(held[0].id);
    assert.equal((await first).id, held[0].id);
    sessionManager.cleanup();
    await assert.rejects(second);
    assert.equal(sessionManager.getPoolStatus().total, 0);
});
test('expired sessions are replaced on maintenance and invalid credentials do not loop', async (t) => {
    const { POOL_CONFIG } = require('../../build/http-client');
    const before = { ...POOL_CONFIG };
    Object.assign(POOL_CONFIG, { minSize: 1, maxRetries: 1 });
    t.after(() => Object.assign(POOL_CONFIG, before));
    t.mock.method(console, 'warn', () => {});
    stub(t, () => {
        throw new axios.AxiosError('expired', 'ERR_BAD_REQUEST', undefined, undefined, {
            status: 401,
            data: { messages: ['session expired'] },
        });
    });
    await sessionManager.initialize();
    const stale = await sessionManager.getSession();
    sessionManager.releaseSession(stale.id);
    t.mock.method(stale, 'isStale', () => true);
    await sessionManager.maintainPool();
    assert.equal(stale.state, 'EXPIRED');
    assert.equal(sessionManager.getPoolStatus().available, 1);
    await assert.rejects(apiClient.get('https://example.invalid/'), { type: 'SESSION_INVALID' });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sessionManager.getPoolStatus().inUse, 0);
});
