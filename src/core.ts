import { StationData, StationDataKeys } from './types.js';
import { mkdir, readFile, rename, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import axios from 'axios';
import { API_CONSTANTS } from './http-client/constants.js';

const errors = {
    INVALID_DATE: '请按北京时间提供有效日期（今天、明天、后天或 YYYY-MM-DD）。',
    NOT_ON_SALE: '日期超出配置的预售窗口，开售时间以铁路公告为准。',
    STATION_NOT_FOUND: '无法识别站名，请核对城市、具体站名或三字码。',
    INVALID_FILTER: '查询条件无效，请检查起终点、席别或时间范围。',
    UPSTREAM_BUSY: '上游服务繁忙，请稍后再试。',
    DATA_UNAVAILABLE: '暂时无法确认数据，请稍后再试。',
};
export class QueryError extends Error {
    constructor(
        public code: keyof typeof errors,
        public detail: Record<string, unknown> = {},
    ) {
        super(errors[code]);
    }
}
export function failure(e: unknown) {
    const err = e instanceof QueryError ? e : new QueryError('DATA_UNAVAILABLE');
    return {
        isError: true,
        content: [
            {
                type: 'text' as const,
                text: JSON.stringify({
                    code: err.code,
                    message: err.message,
                    retryable: ['UPSTREAM_BUSY', 'DATA_UNAVAILABLE'].includes(err.code),
                    ...err.detail,
                }),
            },
        ],
    };
}
const day = 86400000;
export const today = (now = Date.now()) => new Date(now + 8 * 3600000).toISOString().slice(0, 10);
export const shift = (date: string, n: number) =>
    new Date(Date.parse(date + 'T00:00:00Z') + day * n).toISOString().slice(0, 10);
export function travelDate(
    raw: string,
    base = today(),
    windowDays = Number(process.env.PRESALE_DAYS ?? 15),
) {
    const input = raw.trim().toLowerCase();
    const relative = new Map([
        ['今天', 0],
        ['明天', 1],
        ['后天', 2],
        ['today', 0],
        ['tomorrow', 1],
        ['day_after_tomorrow', 2],
    ]);
    let date = relative.has(input) ? shift(base, relative.get(input)!) : input;
    const weekday = /^(本|下)周([一二三四五六日天])$/.exec(input);
    if (weekday) {
        const dow = (new Date(base).getUTCDay() + 6) % 7;
        date = shift(
            base,
            (weekday[1] === '下' ? 7 : 0) +
                '一二三四五六日'.indexOf(weekday[2].replace('天', '日')) -
                dow,
        );
    }
    if (
        !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(Date.parse(date)) ||
        shift(date, 0) !== date ||
        date < base
    )
        throw new QueryError('INVALID_DATE', { today: base });
    if (
        Number.isInteger(windowDays) &&
        windowDays > 0 &&
        (Date.parse(date) - Date.parse(base)) / day >= windowDays
    )
        throw new QueryError('NOT_ON_SALE', {
            estimatedSaleDate: shift(date, 1 - windowDays),
            windowDays,
        });
    return date;
}
export function minutes(s: string) {
    if (!/^\d{1,3}:[0-5]\d$/.test(s)) throw new QueryError('DATA_UNAVAILABLE');
    const [h, m] = s.split(':').map(Number);
    return 60 * h + m;
}
export function duration(n: number) {
    return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0');
}
export type Scope = 'auto' | 'city' | 'exact';
export function parseStations(js: string) {
    const match = /^\s*(?:var\s+)?station_names\s*=\s*(['"])(@[^'"\\;]+)\1\s*;?\s*$/.exec(js);
    if (!match) throw new QueryError('DATA_UNAVAILABLE');
    const rows = match[2]
        .slice(1)
        .split('@')
        .map((row) => {
            const fields = ('@' + row).split('|');
            if (fields.length < 10 || !fields[1] || !fields[7] || !/^[A-Z]{3}$/.test(fields[2]))
                throw new QueryError('DATA_UNAVAILABLE');
            const station = Object.fromEntries(
                StationDataKeys.map((k, i) => [k, fields[i]]),
            ) as StationData;
            station.station_name = station.station_name.replace(/\s+/g, '');
            return station;
        });
    return new Stations(rows);
}
export class Stations {
    readonly codes = new Map<string, StationData>();
    readonly names = new Map<string, StationData>();
    readonly cities = new Map<string, StationData[]>();
    constructor(rows: StationData[]) {
        for (const s of rows) {
            this.codes.set(s.station_code, s);
            this.names.set(s.station_name, s);
            if (!this.cities.has(s.city)) this.cities.set(s.city, []);
            this.cities.get(s.city)!.push(s);
        }
    }
    resolve(input: string, scope: Scope = 'auto') {
        const name = input.trim().replace(/\s+/g, '');
        const station =
            this.codes.get(name.toUpperCase()) ??
            this.names.get(name) ??
            this.names.get(name.replace(/站$/, ''));
        const city = this.cities.has(name) ? name : name.replace(/市$/, '');
        const expanded =
            scope === 'city' || (scope === 'auto' && this.cities.has(city) && !name.endsWith('站'));
        const group = expanded
            ? this.cities.get(this.cities.has(city) ? city : (station?.city ?? ''))
            : undefined;
        const selected = expanded
            ? (group?.find((s) => s.station_name === s.city) ?? group?.[0])
            : station;
        if (!selected)
            throw new QueryError('STATION_NOT_FOUND', {
                suggestions: [...this.names.keys()]
                    .filter((n) => n.startsWith(name.slice(0, 2)))
                    .slice(0, 5),
            });
        const allowed = new Set((group ?? [selected]).map((s) => s.station_code));
        return {
            station: selected,
            code: selected.station_code,
            accepts: (code: string) => allowed.has(code),
        };
    }
}
const stationPage = 'https://www.12306.cn/index/';
async function download() {
    const options = {
        timeout: API_CONSTANTS.TIMEOUT,
        maxContentLength: 2000000,
        responseType: 'text' as const,
    };
    const { data: html } = await axios.get<string>(stationPage, options);
    const file = html.match(/script\/core\/common\/station_name[\w.-]*\.js/)?.[0];
    if (!file) throw new QueryError('DATA_UNAVAILABLE');
    return (await axios.get<string>(stationPage + file, options)).data;
}
export class StationCache {
    private current?: Stations;
    private pending?: Promise<Stations>;
    private next = 0;
    source: 'cold' | 'network' | 'cache' | 'stale' = 'cold';
    constructor(
        private fetchText = download,
        private dir = process.env.STATION_CACHE_DIR ||
            join(homedir(), '.cache', '12306-mcp-server'),
    ) {}
    get() {
        if (this.current && Date.now() < this.next) return Promise.resolve(this.current);
        return (this.pending ??= this.load().finally(() => {
            this.pending = undefined;
        }));
    }
    private validate(js: string) {
        const data = parseStations(js);
        if (
            data.codes.size < 2000 ||
            ['北京', '上海', '广州', '深圳'].some((city) => !data.cities.has(city))
        )
            throw new QueryError('DATA_UNAVAILABLE');
        return data;
    }
    private async load() {
        const path = join(this.dir, 'stations.json');
        if (!this.current)
            try {
                const { js, at } = JSON.parse(await readFile(path, 'utf8'));
                this.current = this.validate(js);
                if (Number.isFinite(at) && at <= Date.now() && Date.now() - at < day) {
                    this.next = at + day;
                    this.source = 'cache';
                    return this.current;
                }
            } catch {
                /* missing or invalid snapshot */
            }
        try {
            const js = await this.fetchText();
            this.current = this.validate(js);
            this.source = 'network';
            this.next = Date.now() + day;
            const tmp = path + '.' + randomUUID();
            try {
                await mkdir(this.dir, { recursive: true });
                await writeFile(tmp, JSON.stringify({ js, at: Date.now() }), { mode: 0o600 });
                await rename(tmp, path);
            } catch {
                await rm(tmp, { force: true }).catch(() => {});
            }
        } catch {
            if (!this.current) throw new QueryError('DATA_UNAVAILABLE');
            this.source = 'stale';
            this.next = Date.now() + 300000;
        }
        return this.current;
    }
}
