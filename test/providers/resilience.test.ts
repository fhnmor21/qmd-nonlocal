import { describe, expect, test, vi } from 'vitest';
import { CircuitBreaker, withRetry } from '../../src/providers/resilience.js';

describe('withRetry', () => {
  test('retries transient failures and succeeds', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary network issue'))
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue('ok');

    const result = await withRetry(fn, {
      maxRetries: 3,
    });

    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
  });
});

describe('CircuitBreaker', () => {
  test('opens after threshold failures', async () => {
    const breaker = new CircuitBreaker(2, 1000);
    const fail = () => Promise.reject(new Error('boom'));

    await expect(breaker.execute(fail)).rejects.toThrow('boom');
    await expect(breaker.execute(fail)).rejects.toThrow('boom');
    await expect(breaker.execute(async () => 'ok')).rejects.toThrow('Circuit breaker is open');
  });
});
