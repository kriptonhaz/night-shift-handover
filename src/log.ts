export type Log = (level: "info" | "warn" | "error", event: string, fields?: Record<string, unknown>) => void;

/** One JSON object per line. Source IDs and reasons only: guest names and log text stay out of logs. */
export const makeLog = (base: Record<string, unknown>): Log => (level, event, fields = {}) => {
  if (process.env.LOG_SILENT) return;
  console[level](JSON.stringify({ time: new Date().toISOString(), level, event, ...base, ...fields }));
};
