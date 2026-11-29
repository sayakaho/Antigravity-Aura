import { formatLocalDateKey } from '../format';

export type TimeRangeOption =
  | 'session'
  | 'today'
  | 'yesterday'
  | 'this-week'
  | 'this-month'
  | 'last-7-days'
  | 'last-30-days'
  | 'all-time'
  | 'custom';

export interface DateRangeBounds {
  startDate: string;
  endDate: string;
}

export interface TimeFilterContext {
  range: TimeRangeOption;
  customStart: string;
  customEnd: string;
  startDate: string;
  endDate: string;
  dates: string[];
  now: Date;
}

const MAX_CONTINUOUS_DAYS = 731;

function shiftDays(base: Date, deltaDays: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays);
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
  const base = new Date(`${dateKey}T00:00:00`);
  if (Number.isNaN(base.getTime())) return dateKey;
  return formatLocalDateKey(shiftDays(base, deltaDays));
}

export function getRangeBounds(
  range: TimeRangeOption,
  customStart = '',
  customEnd = '',
  now = new Date()
): DateRangeBounds {
  const today = formatLocalDateKey(now);

  switch (range) {
    case 'session':
    case 'today':
      return { startDate: today, endDate: today };
    case 'yesterday': {
      const y = formatLocalDateKey(shiftDays(now, -1));
      return { startDate: y, endDate: y };
    }
    case 'this-week': {
      const day = now.getDay();
      const diffToMonday = day === 0 ? -6 : 1 - day;
      const monday = shiftDays(now, diffToMonday);
      const sunday = shiftDays(monday, 6);
      return {
        startDate: formatLocalDateKey(monday),
        endDate: formatLocalDateKey(sunday)
      };
    }
    case 'this-month': {
      const firstOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      return {
        startDate: formatLocalDateKey(firstOfMonth),
        endDate: today
      };
    }
    case 'last-7-days':
      return {
        startDate: formatLocalDateKey(shiftDays(now, -6)),
        endDate: today
      };
    case 'custom': {
      if (
        /^\d{4}-\d{2}-\d{2}$/.test(customStart) &&
        /^\d{4}-\d{2}-\d{2}$/.test(customEnd)
      ) {
        return customStart <= customEnd
          ? { startDate: customStart, endDate: customEnd }
          : { startDate: customEnd, endDate: customStart };
      }
      return {
        startDate: formatLocalDateKey(shiftDays(now, -29)),
        endDate: today
      };
    }
    case 'all-time':
      if (/^\d{4}-\d{2}-\d{2}$/.test(customStart) && /^\d{4}-\d{2}-\d{2}$/.test(customEnd)) {
        return customStart <= customEnd
          ? { startDate: customStart, endDate: customEnd }
          : { startDate: customEnd, endDate: customStart };
      }
      return {
        startDate: formatLocalDateKey(shiftDays(now, -29)),
        endDate: today
      };
    case 'last-30-days':
    default:
      return {
        startDate: formatLocalDateKey(shiftDays(now, -29)),
        endDate: today
      };
  }
}

export function generateContinuousDateList(startStr: string, endStr: string): string[] {
  const curr = new Date(`${startStr}T00:00:00`);
  const end = new Date(`${endStr}T00:00:00`);
  if (Number.isNaN(curr.getTime()) || Number.isNaN(end.getTime()) || curr > end) {
    return [startStr];
  }

  const result: string[] = [];
  while (curr <= end && result.length < MAX_CONTINUOUS_DAYS) {
    result.push(formatLocalDateKey(curr));
    curr.setDate(curr.getDate() + 1);
  }
  return result;
}

export function createTimeFilterContext(
  range: TimeRangeOption,
  customStart = '',
  customEnd = '',
  now = new Date()
): TimeFilterContext {
  const { startDate, endDate } = getRangeBounds(range, customStart, customEnd, now);
  const dates = generateContinuousDateList(startDate, endDate);
  return {
    range,
    customStart,
    customEnd,
    startDate,
    endDate,
    dates,
    now
  };
}

export function isTimeFilterContext(value: unknown): value is TimeFilterContext {
  return (
    typeof value === 'object' &&
    value !== null &&
    'dates' in value &&
    Array.isArray((value as TimeFilterContext).dates) &&
    'range' in value &&
    'startDate' in value &&
    'endDate' in value
  );
}

export function resolveTimeFilterContext(
  timeContextOrRange: TimeFilterContext | TimeRangeOption,
  customStart = '',
  customEnd = '',
  now = new Date()
): TimeFilterContext {
  if (isTimeFilterContext(timeContextOrRange)) {
    return timeContextOrRange;
  }
  return createTimeFilterContext(timeContextOrRange, customStart, customEnd, now);
}

export function getRangeDisplayTitle(range: TimeRangeOption): string {
  switch (range) {
    case 'session':
      return 'Active Session';
    case 'today':
      return 'Today';
    case 'yesterday':
      return 'Yesterday';
    case 'this-week':
      return 'This Week';
    case 'this-month':
      return 'This Month';
    case 'last-7-days':
      return 'Last 7 Days';
    case 'last-30-days':
      return 'Last 30 Days';
    case 'all-time':
      return 'All Time';
    case 'custom':
      return 'Custom Range';
    default:
      return 'Overview';
  }
}

export interface ComparisonDateWindow {
  currentDates: string[];
  previousDates: string[];
  label: string;
}

export function getComparisonWindow(timeCtx: TimeFilterContext): ComparisonDateWindow | null {
  const { range, startDate, endDate, dates, now } = timeCtx;
  if (range === 'session' || range === 'all-time' || dates.length === 0) {
    return null;
  }

  if (range === 'today') {
    return {
      currentDates: [startDate],
      previousDates: [shiftDateKey(startDate, -1)],
      label: 'vs yesterday'
    };
  }

  if (range === 'yesterday') {
    return {
      currentDates: [startDate],
      previousDates: [shiftDateKey(startDate, -1)],
      label: 'vs prior day'
    };
  }

  if (range === 'this-week') {
    const todayKey = formatLocalDateKey(now);
    const effectiveEnd = endDate <= todayKey ? endDate : todayKey < startDate ? startDate : todayKey;
    const currentDates = generateContinuousDateList(startDate, effectiveEnd);
    return {
      currentDates,
      previousDates: generateContinuousDateList(
        shiftDateKey(startDate, -7),
        shiftDateKey(effectiveEnd, -7)
      ),
      label: 'vs prev week'
    };
  }

  if (range === 'this-month') {
    const todayKey = formatLocalDateKey(now);
    const effectiveEnd = endDate <= todayKey ? endDate : todayKey < startDate ? startDate : todayKey;
    const currentDates = generateContinuousDateList(startDate, effectiveEnd);
    const endDt = new Date(`${effectiveEnd}T00:00:00`);
    const prevFirst = new Date(endDt.getFullYear(), endDt.getMonth() - 1, 1);
    const prevMonthLastDay = new Date(endDt.getFullYear(), endDt.getMonth(), 0).getDate();
    const prevEnd = new Date(
      endDt.getFullYear(),
      endDt.getMonth() - 1,
      Math.min(endDt.getDate(), prevMonthLastDay)
    );
    return {
      currentDates,
      previousDates: generateContinuousDateList(
        formatLocalDateKey(prevFirst),
        formatLocalDateKey(prevEnd)
      ),
      label: 'vs prev month'
    };
  }

  const span = dates.length;
  const prevEnd = shiftDateKey(startDate, -1);
  const prevStart = shiftDateKey(startDate, -span);
  const label =
    range === 'last-7-days'
      ? 'vs prev 7d'
      : range === 'last-30-days'
        ? 'vs prev 30d'
        : span === 1
          ? 'vs prior day'
          : `vs prev ${span}d`;

  return {
    currentDates: dates,
    previousDates: generateContinuousDateList(prevStart, prevEnd),
    label
  };
}
