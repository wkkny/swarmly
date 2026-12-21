export const PERIODS = {
  today: { label: "Today", days: 1 },
  week: { label: "7 days", days: 7 },
  month: { label: "30 days", days: 30 },
  all: { label: "All time", days: null },
} as const;
export type Period = keyof typeof PERIODS;

export const isPeriod = (p: unknown): p is Period => typeof p === "string" && Object.hasOwn(PERIODS, p);
