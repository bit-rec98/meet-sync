import { CHAT_RATE } from '@meet-sync/signaling-protocol';
import { describe, expect, it } from 'vitest';
import { createChatRate } from './chatRate';

const clock = () => {
  const time = { now: 1_000_000 };
  return { time, now: () => time.now };
};

describe('createChatRate', () => {
  it('allows a burst, then refuses', () => {
    const { now } = clock();
    const rate = createChatRate(now);
    for (let i = 0; i < CHAT_RATE.burst; i++) expect(rate.take(), `message ${i + 1}`).toBe(true);
    expect(rate.take()).toBe(false);
  });

  it('gives one message back per refill interval, never more than the burst', () => {
    const { time, now } = clock();
    const rate = createChatRate(now);
    for (let i = 0; i < CHAT_RATE.burst; i++) rate.take();

    time.now += CHAT_RATE.refillMs - 1;
    expect(rate.take()).toBe(false);
    time.now += 1;
    expect(rate.take()).toBe(true);
    expect(rate.take()).toBe(false);

    time.now += CHAT_RATE.refillMs * 100;
    let allowed = 0;
    while (rate.take()) allowed++;
    expect(allowed).toBe(CHAT_RATE.burst);
  });

  it('does not let a quiet period beyond a full bucket count twice', () => {
    const { time, now } = clock();
    const rate = createChatRate(now);
    time.now += CHAT_RATE.refillMs * 10; // idle with a full bucket
    for (let i = 0; i < CHAT_RATE.burst; i++) rate.take();
    expect(rate.take()).toBe(false);
  });
});
