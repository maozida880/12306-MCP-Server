import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { failure, today, QueryError } from './core.js';
import { RailSource, Railway, candidates, routeStops } from './query.js';
import { dayInput, location, scope, searchSchema, search, outputSchema } from './rank.js';
import {
    formatTicketsInfo,
    formatTicketsInfoCSV,
    formatInterlinesInfo,
    formatRouteStationsInfo,
} from './tickets.js';
import { StationData, TicketInfo, InterlineInfo } from './types.js';
import { sessionManager } from './http-client/index.js';

export const VERSION: string = require('../package.json').version;
export const railway = new Railway();
const text = (value: unknown) => ({
    content: [
        { type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) },
    ],
});
const brief = ({ station_name, station_code }: StationData) => ({ station_name, station_code });
export function health(mode: string) {
    const { poolStatus, pendingRequests, isHealthy } = sessionManager.getHealthStatus();
    const status = isHealthy ? 'healthy' : poolStatus.total ? 'degraded' : 'idle';
    return {
        status,
        version: VERSION,
        transport: mode,
        stations: railway.cache.source,
        sessionManager: { poolStatus, pendingRequests, isHealthy },
        uptime: process.uptime(),
    };
}
const legacy = {
    date: dayInput,
    fromStation: location,
    toStation: location,
    fromScope: scope,
    toScope: scope,
    trainFilterFlags: z
        .string()
        .regex(/^[GDZTKOFS]{0,8}$/)
        .default(''),
    earliestStartTime: z.number().min(0).max(24).default(0),
    latestStartTime: z.number().min(0).max(24).default(24),
    sortFlag: z.enum(['', 'startTime', 'arriveTime', 'duration']).default(''),
    sortReverse: z.boolean().default(false),
    limitedNum: z.number().int().nonnegative().default(0),
    format: z.enum(['text', 'csv', 'json', 'TEXT', 'CSV', 'JSON']).default('text'),
};
const annotations = { readOnlyHint: true, destructiveHint: false };
export function makeServer(source: RailSource = railway, mode = 'stdio') {
    const server = new McpServer(
        { name: '12306-mcp-server', version: VERSION },
        {
            instructions:
                '查票优先使用 search-trains。推荐使用 recommend-train-trips。不可将错误、数据不完整、尚未开售解释为无票。',
        },
    );
    server.registerResource(
        'stations',
        'data://all-stations',
        { mimeType: 'application/json' },
        async (uri) => ({
            contents: [
                {
                    uri: uri.href,
                    text: JSON.stringify(Object.fromEntries((await source.stations()).codes)),
                },
            ],
        }),
    );
    function tool<S extends z.ZodRawShape>(
        name: string,
        description: string,
        shape: S,
        fn: (args: z.output<z.ZodObject<S>>) => Promise<unknown>,
    ) {
        const inputSchema = z.object(shape);
        server.registerTool(name, { description, inputSchema, annotations }, async (args) => {
            try {
                return text(await fn(inputSchema.parse(args)));
            } catch (e) {
                return failure(e);
            }
        });
    }
    tool('get-current-date', '当前北京时间日期', {}, async () => today());
    tool('health-check', '本地状态、会话池及站表来源，不发起查票请求', {}, async () =>
        health(mode),
    );
    tool(
        'get-stations-code-in-city',
        '查询某个城市所有车站',
        { city: location },
        async ({ city }) => {
            const s = await source.stations();
            const name = s.cities.has(city) ? city : city.replace(/市$/, '');
            const group = s.cities.get(name);
            if (!group) throw new QueryError('STATION_NOT_FOUND');
            return group.map(brief);
        },
    );
    async function lookup(input: string, city: boolean) {
        const stations = await source.stations();
        const entries = input.split('|').map((value) => {
            const key = city ? value.trim() : value.trim().replace(/站$/, '');
            try {
                return [
                    key,
                    brief(stations.resolve(value, city ? 'city' : 'exact').station),
                ] as const;
            } catch {
                return [key, { error: 'STATION_NOT_FOUND' }] as const;
            }
        });
        if (entries.every(([, r]) => 'error' in r)) throw new QueryError('STATION_NOT_FOUND');
        return Object.fromEntries(entries);
    }
    tool(
        'get-station-code-of-citys',
        '用 | 分隔的城市代表站查询',
        { citys: z.string().max(500) },
        async ({ citys }) => lookup(citys, true),
    );
    tool(
        'get-station-code-by-names',
        '用 | 分隔的车站名称查询，支持站字后缀',
        { stationNames: z.string().max(500) },
        async ({ stationNames }) => lookup(stationNames, false),
    );
    tool(
        'get-station-by-telecode',
        '车站三字码反查',
        { stationTelecode: z.string().length(3) },
        async ({ stationTelecode }) =>
            (await source.stations()).resolve(stationTelecode, 'exact').station,
    );
    tool(
        'get-tickets',
        '直达余票明细，站名、城市或三字码。limitedNum=0 返回全部。',
        legacy,
        async (args) => {
            const { rows } = await candidates(source, args, 'direct');
            const result = rows as TicketInfo[];
            return args.format.toLowerCase() === 'json'
                ? result
                : args.format.toLowerCase() === 'csv'
                  ? formatTicketsInfoCSV(result)
                  : formatTicketsInfo(result);
        },
    );
    tool(
        'get-interline-tickets',
        '中转查询，可精确限定中转站。',
        {
            ...legacy,
            middleStation: z.string().max(40).optional(),
            middleScope: scope,
            showWZ: z.boolean().default(false),
            limitedNum: z.number().int().min(1).default(10),
            format: z.enum(['text', 'json', 'TEXT', 'JSON']).default('text'),
        },
        async (args) => {
            const { rows, partial } = await candidates(source, args, 'transfer');
            if (partial && !rows.length) throw new QueryError('DATA_UNAVAILABLE');
            return args.format.toLowerCase() === 'json'
                ? rows
                : (partial ? '仅展示已查询到的部分方案。\n' : '') +
                      (rows.length
                          ? formatInterlinesInfo(rows as InterlineInfo[])
                          : '未查询到匹配的中转方案');
        },
    );
    tool(
        'get-train-route-stations',
        '按完整车次号与列车始发日查询经停时刻表',
        {
            trainCode: location,
            departDate: dayInput,
            format: z.enum(['text', 'json', 'TEXT', 'JSON']).default('text'),
        },
        async (args) => {
            const rows = await routeStops(source, args.trainCode, args.departDate);
            return args.format.toLowerCase() === 'json'
                ? rows
                : rows.length
                  ? formatRouteStationsInfo(rows)
                  : '未查询到该车次。';
        },
    );
    for (const recommend of [false, true]) {
        server.registerTool(
            recommend ? 'recommend-train-trips' : 'search-trains',
            {
                description:
                    (recommend ? '按偏好推荐，默认多样化前三。' : '查余票，默认五条。') +
                    '支持城市、站名、相对日期、全程预算和席别。默认直达，换乘请选 transfer 或 both，指定 via 时选 transfer。默认只展示有票方案。',
                annotations,
                inputSchema: searchSchema,
                outputSchema,
            },
            async (args) => {
                try {
                    const result = await search(source, args, recommend);
                    return { ...text(result), structuredContent: result };
                } catch (e) {
                    return failure(e);
                }
            },
        );
    }
    return server;
}
