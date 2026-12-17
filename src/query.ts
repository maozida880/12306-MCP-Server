import { Stations, StationCache, QueryError, Scope, minutes, travelDate } from './core.js';
import {
    leg,
    parseTicketsData,
    transfer,
    parseRouteStationsInfo,
    TRAIN_FILTERS,
    TIME_COMPARETOR,
} from './tickets.js';
import {
    InterlineData,
    InterlineInfo,
    TicketInfo,
    TrainSearchData,
    RouteStationData,
} from './types.js';
import { apiClient, sessionManager } from './http-client/index.js';
import { ErrorType, SessionError } from './http-client/types.js';

const base = 'https://kyfw.12306.cn';
export type Trip = TicketInfo | InterlineInfo;
export function legs(t: Trip) {
    return 'ticketList' in t ? t.ticketList : [t];
}
export type Route = {
    fromStation: string;
    toStation: string;
    date: string;
    fromScope?: Scope;
    toScope?: Scope;
    middleStation?: string;
    middleScope?: Scope;
    showWZ?: boolean;
    trainFilterFlags?: string;
    earliestStartTime?: number;
    latestStartTime?: number;
    sortFlag?: keyof typeof TIME_COMPARETOR | '';
    sortReverse?: boolean;
    limitedNum?: number;
};
export type Page = {
    middleList: InterlineData[];
    can_query: string;
    result_index?: string | number;
};
export interface RailSource {
    stations(): Promise<Stations>;
    direct(from: string, to: string, date: string): Promise<TicketInfo[]>;
    page(
        from: string,
        to: string,
        date: string,
        via: string,
        cursor: string,
        standing: boolean,
    ): Promise<Page>;
    stops(train: string, date: string): Promise<RouteStationData[]>;
}
type Response<T> = { status?: boolean; data?: T; messages?: string[]; errorMsg?: string };
export function unwrap<T>(r: Response<T>) {
    const message = [r?.messages, r?.errorMsg, typeof r?.data === 'string' ? r.data : ''].join(' ');
    if (/未开售|预售期|尚未发售/.test(message)) throw new QueryError('NOT_ON_SALE');
    if (/繁忙|频繁|稍后再试/.test(message)) throw new QueryError('UPSTREAM_BUSY');
    if (!r || r.status === false || r.data == null || typeof r.data === 'string')
        throw new QueryError('DATA_UNAVAILABLE');
    return r.data;
}
export class Railway implements RailSource {
    cache = new StationCache();
    stations() {
        return this.cache.get();
    }
    private lcPath?: string;
    private async get<T>(url: string, params: Record<string, string>) {
        try {
            return unwrap(await apiClient.get<Response<T>>(url, new URLSearchParams(params)));
        } catch (e) {
            if (e instanceof SessionError && e.type === ErrorType.RATE_LIMIT)
                throw new QueryError('UPSTREAM_BUSY');
            throw e;
        }
    }
    async direct(from: string, to: string, date: string) {
        await sessionManager.initialize();
        const data = await this.get<{ result: string[]; map: Record<string, string> }>(
            base + sessionManager.directPath,
            {
                'leftTicketDTO.train_date': date,
                'leftTicketDTO.from_station': from,
                'leftTicketDTO.to_station': to,
                purpose_codes: 'ADULT',
            },
        );
        if (!Array.isArray(data.result)) throw new QueryError('DATA_UNAVAILABLE');
        return parseTicketsData(data.result).map((t) => leg(t, date, data.map));
    }
    async page(
        from: string,
        to: string,
        date: string,
        via: string,
        cursor: string,
        standing: boolean,
    ) {
        await sessionManager.initialize();
        this.lcPath = sessionManager.interlinePath ?? this.lcPath;
        if (!this.lcPath) {
            const html = await apiClient.get<string>(base + '/otn/lcQuery/init');
            const path = html.match(
                /lc_search_url\s*=\s*['"](\/(?:otn\/)?lcquery\/query\w*)['"]/i,
            )?.[1];
            if (!path) throw new QueryError('DATA_UNAVAILABLE');
            this.lcPath = path;
        }
        return this.get<Page>(base + this.lcPath, {
            train_date: date,
            from_station_telecode: from,
            to_station_telecode: to,
            middle_station: via,
            result_index: cursor,
            can_query: 'Y',
            isShowWZ: standing ? 'Y' : 'N',
            purpose_codes: '00',
            channel: 'E',
        });
    }
    async stops(train: string, date: string) {
        await sessionManager.initialize();
        const rows = await this.get<TrainSearchData[]>(
            'https://search.12306.cn/search/v1/train/search',
            { keyword: train, date: date.replace(/-/g, '') },
        );
        const exact = rows.find((t) =>
            t.station_train_code.toUpperCase().split('/').includes(train),
        );
        if (!exact) return [];
        const result = await this.get<{ data: RouteStationData[] }>(
            base + '/otn/queryTrainInfo/query',
            {
                'leftTicketDTO.train_no': exact.train_no,
                'leftTicketDTO.train_date': date,
                rand_code: '',
            },
        );
        return result.data;
    }
}
export async function routeStops(source: RailSource, train: string, date: string) {
    const rows = await source.stops(train.trim().toUpperCase(), travelDate(date, undefined, 0));
    if (!Array.isArray(rows)) throw new QueryError('DATA_UNAVAILABLE');
    return parseRouteStationsInfo(rows);
}
export function matchesType(t: Trip, flags: string) {
    return (
        !flags || [...flags].some((flag) => TRAIN_FILTERS[flag as keyof typeof TRAIN_FILTERS](t))
    );
}
export async function candidates(
    source: RailSource,
    q: Route,
    mode: 'direct' | 'transfer' | 'both',
) {
    const date = travelDate(q.date);
    if ((q.earliestStartTime ?? 0) >= (q.latestStartTime ?? 24))
        throw new QueryError('INVALID_FILTER');
    const index = await source.stations();
    const from = index.resolve(q.fromStation, q.fromScope),
        to = index.resolve(q.toStation, q.toScope);
    const via = q.middleStation ? index.resolve(q.middleStation, q.middleScope) : undefined;
    if (from.code === to.code) throw new QueryError('INVALID_FILTER');
    const trips: Trip[] = [];
    let partial = false;
    if (mode !== 'transfer') {
        try {
            trips.push(...(await source.direct(from.code, to.code, date)));
        } catch (e) {
            if (mode === 'direct' || (e instanceof QueryError && e.code === 'NOT_ON_SALE')) throw e;
            partial = true;
        }
    }
    if (mode !== 'direct') {
        try {
            const cursors = new Set<string>();
            let cursor = '0';
            for (;;) {
                if (cursors.has(cursor) || cursors.size >= 5) {
                    partial = true;
                    break;
                }
                cursors.add(cursor);
                const page = await source.page(
                    from.code,
                    to.code,
                    date,
                    via?.code ?? '',
                    cursor,
                    q.showWZ ?? false,
                );
                if (!Array.isArray(page?.middleList) || !['Y', 'N'].includes(page.can_query))
                    throw new QueryError('DATA_UNAVAILABLE');
                for (const raw of page.middleList) trips.push(transfer(raw, date));
                if (page.can_query === 'N') break;
                if (page.result_index == null) {
                    partial = true;
                    break;
                }
                cursor = String(page.result_index);
            }
        } catch (e) {
            if (!trips.length) throw e;
            partial = true;
        }
    }
    const unique = new Map<string, Trip>();
    for (const t of trips) {
        const all = legs(t),
            first = all[0],
            last = all[all.length - 1];
        if (!from.accepts(first.from_station_telecode) || !to.accepts(last.to_station_telecode))
            continue;
        if (
            via &&
            (!via.accepts(first.to_station_telecode) || !via.accepts(last.from_station_telecode))
        )
            continue;
        const time = minutes(first.start_time);
        if (
            time < 60 * (q.earliestStartTime ?? 0) ||
            time >= 60 * (q.latestStartTime ?? 24) ||
            !matchesType(t, q.trainFilterFlags ?? '')
        )
            continue;
        const key = all
            .map((l) =>
                [
                    l.start_train_code,
                    l.from_station_telecode,
                    l.to_station_telecode,
                    l.start_date,
                    l.start_time,
                ].join('|'),
            )
            .join('/');
        unique.set(key, t);
    }
    const rows = [...unique.values()];
    if (q.sortFlag) {
        rows.sort(TIME_COMPARETOR[q.sortFlag]);
        if (q.sortReverse) rows.reverse();
    }
    return { date, rows: q.limitedNum ? rows.slice(0, q.limitedNum) : rows, partial };
}
