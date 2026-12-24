/** INS-001. The period and the smallest number that reports to app and organization managers use. */
export const insightsPeriodDays = 28;
/** A total from 1 to one below this is reported only as "fewer than", so it cannot point at one person. */
export const insightsMinimum = 5;

/** `value` is null when the real number is above zero but too small to show. */
export interface InsightTotal { value: number | null }
export const insightTotal = (count: number): InsightTotal => ({ value: count > 0 && count < insightsMinimum ? null : count });
