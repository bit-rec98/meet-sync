import { describe, expect, it } from 'vitest';
import { sqlCount } from './meetings.js';

describe('sqlCount', () => {
  it('writes whole, non-negative numbers as they are', () => {
    expect(sqlCount(0)).toBe('0');
    expect(sqlCount(20)).toBe('20');
  });

  it('refuses anything else, so nothing but a number can reach the SQL text', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => sqlCount(bad), String(bad)).toThrow(RangeError);
    }
    expect(() => sqlCount('1; DROP TABLE users' as unknown as number)).toThrow(RangeError);
  });
});
