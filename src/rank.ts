import { z } from 'zod';
import { candidates, legs, matchesType, RailSource, Trip } from './query.js';
import { minutes, QueryError } from './core.js';
import { Price } from './types.js';
import { SEAT_TYPES } from './tickets.js';

export const scope = z
    .enum(['auto', 'exact', 'city'])
    .default('auto')
    .describe('auto 裸城市含全市，具体站名或编码精确匹配');
export const location = z.string().trim().min(1).max(40);
export const dayInput = z
    .string()
    .trim()
    .min(1)
    .max(24)
    .describe('北京时间，YYYY-MM-DD、今天、明天、后天、下周三或 tomorrow');
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const searchSchema = z.strictObject({
    from: location,
    to: location,
    date: dayInput,
    fromScope: scope,
    toScope: scope,
    mode: z.enum(['direct', 'transfer', 'both']).default('direct'),
    preferredDeparture: clock.optional().describe('期望出发时间，仅调整综合排序'),
    via: location.optional(),
    viaScope: scope,
    allowStationChange: z.boolean().default(false),
    minTransferMinutes: z.number().int().min(0).max(1440).default(0),
    departAfter: clock.optional(),
    arriveBy: clock.optional().describe('当日最晚到达时刻，含边界'),
    trainTypes: z
        .array(z.enum(['G', 'D', 'Z', 'T', 'K', 'O', 'F', 'S', 'C']))
        .max(9)
        .optional(),
    seatTypes: z.array(z.string().max(12)).max(20).optional(),
    maxPrice: z.number().nonnegative().optional().describe('每人全程最高票价，人民币元'),
    onlyAvailable: z.boolean().default(true),
    strategy: z
        .enum([
            'balanced',
            'fastest',
            'cheapest',
            'comfortable',
            'least_transfer',
            'earliest_arrival',
        ])
        .default('balanced'),
    limit: z.number().int().min(1).max(50).optional(),
});
export type Search = z.infer<typeof searchSchema>;
const segment = z.object({
    code: z.string(),
    from: z.string(),
    to: z.string(),
    depart: z.string(),
    arrive: z.string(),
    seat: z.string(),
    remaining: z.string(),
    fare: z.number(),
});
const item = z.object({
    legs: z.array(segment),
    durationMin: z.number(),
    totalPrice: z.number(),
    available: z.boolean(),
    reason: z.string(),
    changeStation: z.boolean(),
});
export const outputSchema = z.object({
    date: z.string(),
    status: z.enum(['OK', 'NO_ROUTE', 'NO_MATCH', 'SOLD_OUT', 'INCOMPLETE']),
    total: z.number(),
    matched: z.number(),
    returned: z.number(),
    partial: z.boolean(),
    trains: z.array(item),
});
type Item = z.infer<typeof item>;
const available = (p: Price) =>
    ['有', '充足'].includes(p.num) || (/^\d+$/.test(p.num) && Number(p.num) > 0);
const comfort = (p: Price) =>
    p.seat_name === '无座'
        ? 0
        : /商务|特等|高级/.test(p.seat_name)
          ? 1
          : /一等|软卧/.test(p.seat_name)
            ? 0.85
            : 0.6;
function options(t: Trip, q: Search) {
    return legs(t).map((l) =>
        l.prices
            .filter((p) => !q.seatTypes?.length || q.seatTypes.includes(p.seat_name))
            .map((p) => ({ p, ok: l.bookable !== false && available(p) }))
            .sort((a, b) => Number(b.ok) - Number(a.ok) || a.p.price - b.p.price),
    );
}
function choose(t: Trip, q: Search) {
    const sets = options(t, q);
    const plans =
        sets.length === 1
            ? sets[0].map((a) => [a])
            : sets[0].flatMap((a) => sets[1].map((b) => [a, b]));
    const choices = plans
        .map((seats) => ({
            seats,
            ok: seats.every((x) => x.ok),
            price: Math.round(seats.reduce((sum, x) => sum + x.p.price, 0) * 10) / 10,
            quality: Math.min(...seats.map((x) => comfort(x.p))),
        }))
        .filter((x) => x.price <= (q.maxPrice ?? Infinity));
    choices.sort(
        (a, b) =>
            Number(b.ok) - Number(a.ok) ||
            (q.strategy === 'comfortable' ? b.quality - a.quality : 0) ||
            a.price - b.price,
    );
    return choices[0];
}
const labels = {
    balanced: '综合排序',
    fastest: '按历时排序',
    cheapest: '按总价排序',
    comfortable: '按席别舒适度排序',
    earliest_arrival: '按到达时间排序',
    least_transfer: '优先直达',
};
function similarity(a: Item, b: Item) {
    const gap = Math.abs(minutes(a.legs[0].depart.slice(-5)) - minutes(b.legs[0].depart.slice(-5)));
    const price = Math.abs(a.totalPrice - b.totalPrice);
    return (
        0.5 * Math.max(0, 1 - gap / 120) +
        0.3 * Math.max(0, 1 - price / 150) +
        0.2 * Number(a.legs.length === b.legs.length)
    );
}
export async function search(
    source: RailSource,
    q: Search,
    recommend = false,
): Promise<z.infer<typeof outputSchema>> {
    if (
        (q.departAfter && q.arriveBy && q.departAfter >= q.arriveBy) ||
        (q.via && q.mode !== 'transfer') ||
        q.seatTypes?.some((s) => !Object.values(SEAT_TYPES).some((v) => v.name === s))
    )
        throw new QueryError('INVALID_FILTER');
    const { date, rows, partial } = await candidates(
        source,
        {
            fromStation: q.from,
            toStation: q.to,
            date: q.date,
            fromScope: q.fromScope,
            toScope: q.toScope,
            middleStation: q.via,
            middleScope: q.viaScope,
            showWZ: q.seatTypes?.includes('无座'),
        },
        q.mode,
    );
    let unknown = false,
        sold = false;
    const pool: { item: Item; score: number; quality: number }[] = [];
    for (const t of rows) {
        const all = legs(t);
        const changeStation = 'ticketList' in t && !t.same_station;
        const wait = minutes(t.lishi) - all.reduce((n, l) => n + minutes(l.lishi), 0);
        if (
            (changeStation && !q.allowStationChange) ||
            (all.length > 1 && wait < q.minTransferMinutes) ||
            (q.departAfter && t.start_time < q.departAfter) ||
            (q.arriveBy && (t.arrive_date !== date || t.arrive_time > q.arriveBy)) ||
            (q.trainTypes?.length &&
                !all.every((l) =>
                    q.trainTypes!.some((f) =>
                        f === 'C' ? l.start_train_code.startsWith('C') : matchesType(l, f),
                    ),
                ))
        )
            continue;
        if (all.some((l) => !l.prices.length)) {
            unknown = true;
            continue;
        }
        const selected = choose(t, q);
        if (!selected) continue;
        if (q.onlyAvailable && !selected.ok) {
            if (selected.seats.some((x) => !x.ok && ['0', '无', '候补'].includes(x.p.num)))
                sold = true;
            else unknown = true;
            continue;
        }
        const itinerary = all.map((l, i) => {
            const p = selected.seats[i].p;
            return {
                code: l.start_train_code,
                from: l.from_station,
                to: l.to_station,
                depart: l.start_date + ' ' + l.start_time,
                arrive: l.arrive_date + ' ' + l.arrive_time,
                seat: p.seat_name,
                remaining: p.num,
                fare: p.price,
            };
        });
        const durationMin = minutes(t.lishi);
        const item: Item = {
            legs: itinerary,
            available: selected.ok,
            changeStation,
            durationMin,
            totalPrice: selected.price,
            reason:
                labels[q.strategy] +
                ' · ' +
                (changeStation ? '跨站换乘' : all.length === 1 ? '直达' : '同站换乘') +
                ' · ' +
                durationMin +
                '分钟 · ' +
                selected.price +
                '元',
        };
        const convenience = all.length === 1 ? 1 : changeStation ? 0 : 0.6;
        const buffer = all.length === 1 ? 1 : Math.min(1, wait / (changeStation ? 90 : 40));
        const timeFit = q.preferredDeparture
            ? Math.max(0, 1 - Math.abs(minutes(t.start_time) - minutes(q.preferredDeparture)) / 180)
            : undefined;
        const timeScore =
            timeFit === undefined
                ? 1 / (1 + durationMin / 240)
                : 0.6 * timeFit + 0.4 / (1 + durationMin / 240);
        const score =
            0.3 * timeScore +
            0.25 / (1 + selected.price / 300) +
            0.2 * Number(selected.ok) +
            (0.15 * (convenience + selected.quality)) / 2 +
            0.1 * buffer;
        pool.push({ item, score, quality: selected.quality });
    }
    const matched = pool.length,
        trains: Item[] = [];
    const order = q.strategy,
        limit = q.limit ?? (recommend ? 3 : 5);
    // Diversify only balanced recommendations. Explicit preferences are strict sort keys.
    while (pool.length && trains.length < limit) {
        const diversity = (x: Item) =>
            recommend && order === 'balanced'
                ? 0.15 * Math.max(0, ...trains.map((y) => similarity(x, y)))
                : 0;
        const ranked = pool.map((v) => ({ ...v, adjusted: 0.85 * v.score - diversity(v.item) }));
        ranked.sort((a, b) => {
            const x = a.item,
                y = b.item;
            const primary =
                order === 'cheapest'
                    ? x.totalPrice - y.totalPrice
                    : order === 'fastest'
                      ? x.durationMin - y.durationMin
                      : order === 'least_transfer'
                        ? x.legs.length - y.legs.length
                        : order === 'comfortable'
                          ? b.quality - a.quality
                          : order === 'earliest_arrival'
                            ? x.legs.at(-1)!.arrive.localeCompare(y.legs.at(-1)!.arrive)
                            : 0;
            return (
                Number(y.available) - Number(x.available) ||
                primary ||
                b.adjusted - a.adjusted ||
                x.legs[0].depart.localeCompare(y.legs[0].depart)
            );
        });
        const best = ranked[0].item;
        trains.push(best);
        pool.splice(
            pool.findIndex((x) => x.item === best),
            1,
        );
    }
    return {
        date,
        total: rows.length,
        matched,
        returned: trains.length,
        partial: partial || unknown,
        trains,
        status: matched
            ? 'OK'
            : partial || unknown
              ? 'INCOMPLETE'
              : !rows.length
                ? 'NO_ROUTE'
                : sold
                  ? 'SOLD_OUT'
                  : 'NO_MATCH',
    };
}
