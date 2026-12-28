import type { Clock } from "../../app/remote/deps";

// systemClock は本物の時計。
export const systemClock: Clock = {
  now: () => new Date(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
};
