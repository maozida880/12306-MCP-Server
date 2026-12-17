import {
    InterlineData,
    InterlineInfo,
    InterlineTicketData,
    Price,
    RouteStationData,
    RouteStationInfo,
    TicketData,
    TicketDataKeys,
    TicketInfo,
} from './types.js';
import { QueryError, duration, minutes, shift } from './core.js';
export const SEAT_TYPES = {
    '9': { name: '商务座', short: 'swz' },
    P: { name: '特等座', short: 'tz' },
    M: { name: '一等座', short: 'zy' },
    D: { name: '优选一等座', short: 'zy' },
    O: { name: '二等座', short: 'ze' },
    S: { name: '二等包座', short: 'ze' },
    '6': { name: '高级软卧', short: 'gr' },
    A: { name: '高级动卧', short: 'gr' },
    '4': { name: '软卧', short: 'rw' },
    I: { name: '一等卧', short: 'rw' },
    F: { name: '动卧', short: 'rw' },
    '3': { name: '硬卧', short: 'yw' },
    J: { name: '二等卧', short: 'yw' },
    '2': { name: '软座', short: 'rz' },
    '1': { name: '硬座', short: 'yz' },
    W: { name: '无座', short: 'wz' },
    WZ: { name: '无座', short: 'wz' },
    H: { name: '其他', short: 'qt' },
};

const DW_FLAGS = ['智能动车组', '复兴号', '静音车厢', '温馨动卧', '动感号', '支持选铺', '老年优惠'];

export const TRAIN_FILTERS = {
    G: (ticketInfo: TicketInfo | InterlineInfo) => {
        return ticketInfo.start_train_code.startsWith('G') ||
            ticketInfo.start_train_code.startsWith('C')
            ? true
            : false;
    },
    D: (ticketInfo: TicketInfo | InterlineInfo) => {
        return ticketInfo.start_train_code.startsWith('D') ? true : false;
    },
    Z: (ticketInfo: TicketInfo | InterlineInfo) => {
        return ticketInfo.start_train_code.startsWith('Z') ? true : false;
    },
    T: (ticketInfo: TicketInfo | InterlineInfo) => {
        return ticketInfo.start_train_code.startsWith('T') ? true : false;
    },
    K: (ticketInfo: TicketInfo | InterlineInfo) => {
        return ticketInfo.start_train_code.startsWith('K') ? true : false;
    },
    O: (ticketInfo: TicketInfo | InterlineInfo) => {
        return TRAIN_FILTERS.G(ticketInfo) ||
            TRAIN_FILTERS.D(ticketInfo) ||
            TRAIN_FILTERS.Z(ticketInfo) ||
            TRAIN_FILTERS.T(ticketInfo) ||
            TRAIN_FILTERS.K(ticketInfo)
            ? false
            : true;
    },
    F: (ticketInfo: TicketInfo | InterlineInfo) => {
        if ('dw_flag' in ticketInfo) {
            return ticketInfo.dw_flag.includes('复兴号') ? true : false;
        }
        return ticketInfo.ticketList?.[0]?.dw_flag?.includes('复兴号') ? true : false;
    },
    S: (ticketInfo: TicketInfo | InterlineInfo) => {
        if ('dw_flag' in ticketInfo) {
            return ticketInfo.dw_flag.includes('智能动车组') ? true : false;
        }
        return ticketInfo.ticketList?.[0]?.dw_flag?.includes('智能动车组') ? true : false;
    },
};

export const TIME_COMPARETOR = {
    startTime: (
        ticketInfoA: TicketInfo | InterlineInfo,
        ticketInfoB: TicketInfo | InterlineInfo,
    ) => {
        const timeA = new Date(ticketInfoA.start_date);
        const timeB = new Date(ticketInfoB.start_date);
        if (timeA.getTime() != timeB.getTime()) {
            return timeA.getTime() - timeB.getTime();
        }
        const startTimeA = ticketInfoA.start_time.split(':');
        const startTimeB = ticketInfoB.start_time.split(':');
        const hourA = parseInt(startTimeA[0] ?? '0');
        const hourB = parseInt(startTimeB[0] ?? '0');
        if (hourA != hourB) {
            return hourA - hourB;
        }
        const minuteA = parseInt(startTimeA[1] ?? '0');
        const minuteB = parseInt(startTimeB[1] ?? '0');
        return minuteA - minuteB;
    },
    arriveTime: (
        ticketInfoA: TicketInfo | InterlineInfo,
        ticketInfoB: TicketInfo | InterlineInfo,
    ) => {
        const timeA = new Date(ticketInfoA.arrive_date);
        const timeB = new Date(ticketInfoB.arrive_date);
        if (timeA.getTime() != timeB.getTime()) {
            return timeA.getTime() - timeB.getTime();
        }
        const arriveTimeA = ticketInfoA.arrive_time.split(':');
        const arriveTimeB = ticketInfoB.arrive_time.split(':');
        const hourA = parseInt(arriveTimeA[0] ?? '0');
        const hourB = parseInt(arriveTimeB[0] ?? '0');
        if (hourA != hourB) {
            return hourA - hourB;
        }
        const minuteA = parseInt(arriveTimeA[1] ?? '0');
        const minuteB = parseInt(arriveTimeB[1] ?? '0');
        return minuteA - minuteB;
    },
    duration: (
        ticketInfoA: TicketInfo | InterlineInfo,
        ticketInfoB: TicketInfo | InterlineInfo,
    ) => {
        const lishiTimeA = ticketInfoA.lishi.split(':');
        const lishiTimeB = ticketInfoB.lishi.split(':');
        const hourA = parseInt(lishiTimeA[0] ?? '0');
        const hourB = parseInt(lishiTimeB[0] ?? '0');
        if (hourA != hourB) {
            return hourA - hourB;
        }
        const minuteA = parseInt(lishiTimeA[1] ?? '0');
        const minuteB = parseInt(lishiTimeB[1] ?? '0');
        return minuteA - minuteB;
    },
};

export function parseRouteStationsInfo(routeStationsData: RouteStationData[]): RouteStationInfo[] {
    const result: RouteStationInfo[] = [];
    routeStationsData.forEach((routeStationData, index) => {
        if (index == 0) {
            result.push({
                train_class_name: routeStationData.train_class_name,
                service_type: routeStationData.service_type,
                end_station_name: routeStationData.end_station_name,
                station_name: routeStationData.station_name,
                station_train_code: routeStationData.station_train_code,
                arrive_time: routeStationData.arrive_time,
                start_time: routeStationData.start_time,
                lishi: routeStationData.running_time,
                arrive_day_str: routeStationData.arrive_day_str,
            });
        } else {
            result.push({
                station_name: routeStationData.station_name,
                station_train_code: routeStationData.station_train_code,
                arrive_time: routeStationData.arrive_time,
                start_time: routeStationData.start_time,
                lishi: routeStationData.running_time,
                arrive_day_str: routeStationData.arrive_day_str,
            });
        }
    });
    return result;
}

export function parseTicketsData(rawData: string[]): TicketData[] {
    const result: TicketData[] = [];
    for (const item of rawData) {
        const values = item.split('|');
        const entry: Partial<TicketData> = {};
        TicketDataKeys.forEach((key, index) => {
            entry[key] = values[index];
        });
        result.push(entry as TicketData);
    }
    return result;
}

export function formatTicketStatus(num: string): string {
    if (num.match(/^\d+$/)) {
        const count = parseInt(num);
        if (count === 0) {
            return '无票';
        } else {
            return `剩余${count}张票`;
        }
    }
    switch (num) {
        case '有':
        case '充足':
            return '有票';
        case '无':
            return '无票';
        case '--':
        case '':
            return '未提供余票信息';
        case '候补':
            return '无票需候补';
        default:
            return `${num}票`;
    }
}

export function formatTicketsInfo(ticketsInfo: TicketInfo[]): string {
    if (ticketsInfo.length === 0) {
        return '没有查询到相关车次信息';
    }
    let result = '车次|出发站 -> 到达站|出发时间 -> 到达时间|历时\n';
    ticketsInfo.forEach((ticketInfo) => {
        let infoStr = '';
        infoStr += `${ticketInfo.start_train_code} ${ticketInfo.from_station}(telecode:${ticketInfo.from_station_telecode}) -> ${ticketInfo.to_station}(telecode:${ticketInfo.to_station_telecode}) ${ticketInfo.start_date} ${ticketInfo.start_time} -> ${ticketInfo.arrive_date} ${ticketInfo.arrive_time} 历时：${ticketInfo.lishi}`;
        ticketInfo.prices.forEach((price) => {
            const ticketStatus = formatTicketStatus(price.num);
            infoStr += `\n- ${price.seat_name}: ${ticketStatus} ${price.price}元`;
        });
        result += `${infoStr}\n`;
    });
    return result;
}

export function formatTicketsInfoCSV(ticketsInfo: TicketInfo[]): string {
    if (ticketsInfo.length === 0) {
        return '没有查询到相关车次信息';
    }
    let result = '车次,出发站,到达站,出发时间,到达时间,历时,票价,特色标签\n';
    ticketsInfo.forEach((ticketInfo) => {
        let infoStr = '';
        infoStr += `${ticketInfo.start_train_code},${ticketInfo.from_station}(telecode:${ticketInfo.from_station_telecode}),${ticketInfo.to_station}(telecode:${ticketInfo.to_station_telecode}),${ticketInfo.start_time},${ticketInfo.arrive_time},${ticketInfo.lishi},[`;
        ticketInfo.prices.forEach((price) => {
            const ticketStatus = formatTicketStatus(price.num);
            infoStr += `${price.seat_name}: ${ticketStatus}${price.price}元|`;
        });
        infoStr += `],${ticketInfo.dw_flag.length == 0 ? '/' : ticketInfo.dw_flag.join('&')}`;
        result += `${infoStr}\n`;
    });
    return result;
}

export function formatRouteStationsInfo(routeStationsInfo: RouteStationInfo[]): string {
    let result = `${routeStationsInfo[0]?.station_train_code}次列车（${
        routeStationsInfo[0]?.train_class_name
    } ${
        routeStationsInfo[0]?.service_type == '0' ? '无空调' : '有空调'
    }）\n站序|车站|车次|到达时间|出发时间|历时(hh:mm)\n`;
    routeStationsInfo.forEach((routeStationInfo, index) => {
        result += `${index + 1}|${routeStationInfo.station_name}|${
            routeStationInfo.station_train_code
        }|${routeStationInfo.arrive_time}|${routeStationInfo.start_time}|${
            routeStationInfo.arrive_day_str
        } ${routeStationInfo.lishi}\n`;
    });
    return result;
}

export function formatInterlinesInfo(interlinesInfo: InterlineInfo[]): string {
    let result =
        '出发时间 -> 到达时间 | 出发车站 -> 中转车站 -> 到达车站 | 换乘标志 |换乘等待时间| 总历时\n\n';
    interlinesInfo.forEach((interlineInfo) => {
        result += `${interlineInfo.start_date} ${interlineInfo.start_time} -> ${interlineInfo.arrive_date} ${interlineInfo.arrive_time} | `;
        result += `${interlineInfo.from_station_name} -> ${interlineInfo.middle_station_name} -> ${interlineInfo.end_station_name} | `;
        result += `${
            interlineInfo.same_train
                ? '同车换乘'
                : interlineInfo.same_station
                  ? '同站换乘'
                  : '换站换乘'
        } | ${interlineInfo.wait_time} | ${interlineInfo.lishi}\n\n`;
        result += '\t' + formatTicketsInfo(interlineInfo.ticketList).replace(/\n/g, '\n\t');
        result += '\n';
    });
    return result;
}

function extractPrices(
    yp_info: string,
    seat_discount_info: string,
    ticketData: TicketData | InterlineTicketData,
): Price[] {
    const PRICE_STR_LENGTH = 10;
    const DISCOUNT_STR_LENGTH = 5;
    const prices: Price[] = [];
    const discounts: { [key: string]: number } = {};
    for (let i = 0; i < Math.floor(seat_discount_info.length / DISCOUNT_STR_LENGTH); i++) {
        const discount_str = seat_discount_info.slice(
            i * DISCOUNT_STR_LENGTH,
            (i + 1) * DISCOUNT_STR_LENGTH,
        );
        discounts[discount_str[0]] = parseInt(discount_str.slice(1), 10);
    }

    for (let i = 0; i < Math.floor(yp_info.length / PRICE_STR_LENGTH); i++) {
        const price_str = yp_info.slice(i * PRICE_STR_LENGTH, (i + 1) * PRICE_STR_LENGTH);
        if (!/^\w\d{9}$/.test(price_str)) continue;
        let seat_type_code;
        if (parseInt(price_str.slice(6, 10), 10) >= 3000) {
            seat_type_code = 'W';
        } else if (!Object.keys(SEAT_TYPES).includes(price_str[0])) {
            seat_type_code = 'H';
        } else {
            seat_type_code = price_str[0];
        }
        const seat_type = SEAT_TYPES[seat_type_code as keyof typeof SEAT_TYPES];
        const price = parseInt(price_str.slice(1, 6), 10) / 10;
        const discount = seat_type_code in discounts ? discounts[seat_type_code] : null;
        prices.push({
            seat_name: seat_type.name,
            short: seat_type.short,
            seat_type_code,
            num:
                ticketData[`${seat_type.short}_num` as keyof (TicketData | InterlineTicketData)] ??
                '',
            price,
            discount,
        });
    }
    return prices;
}

function extractDWFlags(dw_flag_str: string): string[] {
    const dwFlagList = dw_flag_str.split('#');
    let result = [];
    if ('5' == dwFlagList[0]) {
        result.push(DW_FLAGS[0]);
    }
    if (dwFlagList.length > 1 && '1' == dwFlagList[1]) {
        result.push(DW_FLAGS[1]);
    }
    if (dwFlagList.length > 2) {
        if ('Q' == dwFlagList[2].substring(0, 1)) {
            result.push(DW_FLAGS[2]);
        } else if ('R' == dwFlagList[2].substring(0, 1)) {
            result.push(DW_FLAGS[3]);
        }
    }
    if (dwFlagList.length > 5 && 'D' == dwFlagList[5]) {
        result.push(DW_FLAGS[4]);
    }
    if (dwFlagList.length > 6 && 'z' != dwFlagList[6]) {
        result.push(DW_FLAGS[5]);
    }
    if (dwFlagList.length > 7 && 'z' != dwFlagList[7]) {
        result.push(DW_FLAGS[6]);
    }
    return result;
}

// Treat the boarding day as a civil date. start_train_date is the train's origin day.
export function leg(
    t: TicketData | InterlineTicketData,
    date: string,
    map: Record<string, string> = {},
): TicketInfo {
    const start = minutes(t.start_time),
        end = start + minutes(t.lishi);
    if (
        start >= 1440 ||
        minutes(t.arrive_time) !== end % 1440 ||
        !t.station_train_code ||
        !t.from_station_telecode ||
        !t.to_station_telecode
    )
        throw new QueryError('DATA_UNAVAILABLE');
    const prices = extractPrices(
        ('yp_info_new' in t && t.yp_info_new) || t.yp_info || '',
        t.seat_discount_info || '',
        t,
    );
    return {
        train_no: t.train_no,
        start_train_code: t.station_train_code,
        start_date: date,
        start_time: t.start_time,
        arrive_date: shift(date, Math.floor(end / 1440)),
        arrive_time: t.arrive_time,
        lishi: t.lishi,
        from_station:
            'from_station_name' in t
                ? t.from_station_name
                : (map[t.from_station_telecode] ?? t.from_station_telecode),
        to_station:
            'to_station_name' in t
                ? t.to_station_name
                : (map[t.to_station_telecode] ?? t.to_station_telecode),
        from_station_telecode: t.from_station_telecode,
        to_station_telecode: t.to_station_telecode,
        prices,
        dw_flag: extractDWFlags(t.dw_flag ?? ''),
        ...('canWebBuy' in t && t.canWebBuy === 'N' ? { bookable: false } : {}),
    };
}
export function transfer(t: InterlineData, date: string): InterlineInfo {
    if (t.fullList?.length !== 2) throw new QueryError('DATA_UNAVAILABLE');
    const first = leg(t.fullList[0], date);
    const wait = Number(t.wait_time_minutes);
    if (t.wait_time_minutes == null || !Number.isSafeInteger(wait) || wait < 0 || wait > 7 * 1440)
        throw new QueryError('DATA_UNAVAILABLE');
    const departure = minutes(first.arrive_time) + wait;
    const last = leg(t.fullList[1], shift(first.arrive_date, Math.floor(departure / 1440)));
    const total = minutes(first.lishi) + wait + minutes(last.lishi);
    if (
        minutes(last.start_time) !== departure % 1440 ||
        (t.middle_date && t.middle_date.replace(/-/g, '') !== last.start_date.replace(/-/g, '')) ||
        (t.arrive_date && t.arrive_date.replace(/-/g, '') !== last.arrive_date.replace(/-/g, '')) ||
        (t.all_lishi_minutes != null && Number(t.all_lishi_minutes) !== total)
    )
        throw new QueryError('DATA_UNAVAILABLE');
    const same = first.to_station_telecode === last.from_station_telecode;
    return {
        lishi: duration(total),
        start_time: first.start_time,
        start_date: date,
        middle_date: last.start_date,
        arrive_date: last.arrive_date,
        arrive_time: last.arrive_time,
        from_station_code: first.from_station_telecode,
        from_station_name: first.from_station,
        middle_station_code: first.to_station_telecode,
        middle_station_name: same ? first.to_station : first.to_station + ' → ' + last.from_station,
        end_station_code: last.to_station_telecode,
        end_station_name: last.to_station,
        start_train_code: first.start_train_code,
        first_train_no: first.train_no,
        second_train_no: last.train_no,
        train_count: 2,
        ticketList: [first, last],
        same_station: same,
        same_train: t.same_train === 'Y',
        wait_time: t.wait_time || duration(wait),
    };
}
