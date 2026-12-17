const { parseStations, travelDate } = require('../../build/core');
const { leg } = require('../../build/tickets');
const rows = [
    ['北京', 'BJP', '北京'],
    ['北京南', 'VNP', '北京'],
    ['天津', 'TJP', '天津'],
    ['天津南', 'TIP', '天津'],
    ['南京南', 'NKH', '南京'],
    ['南京', 'NJH', '南京'],
    ['上海虹桥', 'AOH', '上海'],
    ['广州南', 'IZQ', '广州'],
    ['深圳北', 'IOQ', '深圳'],
];
const js =
    "var station_names ='" +
    rows
        .map(([name, code, city]) => '@id|' + name + '|' + code + '|p|p|0|1|' + city + '|||')
        .join('') +
    "';";
const stations = parseStations(js);
const names = Object.fromEntries(rows.map(([n, k]) => [k, n]));
function raw(changes = {}) {
    return {
        station_train_code: 'G1',
        from_station_telecode: 'VNP',
        to_station_telecode: 'TJP',
        start_time: '09:00',
        arrive_time: '10:00',
        lishi: '01:00',
        yp_info: 'O005500020M009000020',
        ze_num: '有',
        zy_num: '2',
        train_no: '001',
        start_train_date: '20190101',
        ...changes,
    };
}
function via(cross = false) {
    return {
        fullList: [
            raw({
                station_train_code: 'G65',
                start_time: '19:50',
                arrive_time: '23:30',
                lishi: '03:40',
                from_station_name: '北京南',
                to_station_name: '南京南',
                to_station_telecode: 'NKH',
            }),
            raw({
                station_train_code: 'G4791',
                start_time: '00:10',
                arrive_time: '01:17',
                lishi: '01:07',
                from_station_name: cross ? '南京' : '南京南',
                from_station_telecode: cross ? 'NJH' : 'NKH',
                to_station_telecode: 'AOH',
                to_station_name: '上海虹桥',
            }),
        ],
        wait_time_minutes: 40,
        all_lishi_minutes: 327,
    };
}
const source = {
    stations: async () => stations,
    direct: async (f, t, d) =>
        [
            { station_train_code: 'G9', from_station_telecode: 'BJP' },
            { station_train_code: 'G2', to_station_telecode: 'TIP' },
            { station_train_code: 'G3', ze_num: '无', zy_num: '无' },
            {},
            {
                station_train_code: 'D4',
                start_time: '11:20',
                arrive_time: '12:30',
                lishi: '01:10',
                yp_info: 'O004000009',
            },
            {
                station_train_code: 'G5',
                start_time: '13:00',
                arrive_time: '13:30',
                lishi: '00:30',
                yp_info: 'O008000002',
            },
        ].map((v) => leg(raw(v), d, names)),
    page: async (f, t, d, m, c) =>
        c === '0'
            ? { middleList: [via(true)], can_query: 'Y', result_index: 10 }
            : { middleList: [via(), via()], can_query: 'N' },
    stops: async () => [],
};
const query = { from: '北京南站', to: '天津站', date: '明天' };
const init = {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'offline', version: '1' },
};
const rpc = (method, params, id = 1) => ({ jsonrpc: '2.0', method, params, id });
async function post(url, body) {
    const r = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(body),
    });
    const text = await r.text();
    const line = text.split('\n').find((l) => l.startsWith('data:'));
    return { status: r.status, body: JSON.parse(line ? line.slice(5) : text) };
}
module.exports = { js, stations, names, raw, via, source, query, init, rpc, post };
