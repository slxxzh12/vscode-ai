export const BEIJING_OFFSET_MS: number;
export const PEAK_RANGES_MIN: number[][];
export const PEAK: 'peak';
export const OFF_PEAK: 'offPeak';

export interface BeijingParts {
  year: number;
  month: number;
  day: number;
  weekday: number;
  hour: number;
  minute: number;
}

export function beijingParts(ts: number): BeijingParts;
export function beijingDate(ts: number): string;
export function isPeak(ts: number, holidays?: Set<string> | string[] | null): boolean;
export function classifyPeriod(ts: number, holidays?: Set<string> | string[] | null): 'peak' | 'offPeak';
