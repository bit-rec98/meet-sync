import { CHAT_RATE } from '@meet-sync/signaling-protocol';

/**
 * A token bucket for chat messages: starts full with CHAT_RATE.burst tokens and regains one every
 * CHAT_RATE.refillMs. `take` uses one and says whether one was available.
 */
export function createChatRate(now: () => number) {
  let tokens: number = CHAT_RATE.burst;
  let last = now();
  return {
    take(): boolean {
      const current = now();
      const regained = Math.floor((current - last) / CHAT_RATE.refillMs);
      if (regained > 0) {
        tokens = Math.min(CHAT_RATE.burst, tokens + regained);
        last += regained * CHAT_RATE.refillMs;
      }
      if (tokens === CHAT_RATE.burst) last = current; // a full bucket does not save up time
      if (tokens === 0) return false;
      tokens -= 1;
      return true;
    },
  };
}
