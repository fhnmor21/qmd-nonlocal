import { describe, expect, test, vi } from 'vitest';
import { VoyageProvider } from '../../src/providers/voyage.js';
import { UnsupportedOperationError } from '../../src/providers/base.js';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('VoyageProvider', () => {
  test('constructor throws when API key missing', () => {
    expect(() =>
      new VoyageProvider(
        {
          type: 'voyage',
          model: 'voyage-3-large',
        },
        vi.fn() as any
      )
    ).toThrow('API key');
  });

  test('embed returns ordered embeddings', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      jsonResponse({
        data: [
          { embedding: [0.1, 0.2] },
          { embedding: [0.3, 0.4] },
        ],
        usage: { total_tokens: 8 },
      })
    );

    const provider = new VoyageProvider(
      {
        type: 'voyage',
        apiKey: 'test',
        model: 'voyage-3-large',
      },
      mockFetch as any
    );
    await provider.initialize();

    const result = await provider.embed(['a', 'b']);
    expect(result.embeddings).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
  });

  test('rerank maps response back to ids', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          data: [
            { index: 1, relevance_score: 0.9 },
            { index: 0, relevance_score: 0.4 },
          ],
          usage: { total_tokens: 12 },
        })
      );

    const provider = new VoyageProvider(
      {
        type: 'voyage',
        apiKey: 'test',
        model: 'rerank-2',
      },
      mockFetch as any
    );
    await provider.initialize();

    const result = await provider.rerank('q', [
      { id: 'a', text: 'alpha' },
      { id: 'b', text: 'beta' },
    ]);

    expect(result.results.map((r) => r.id)).toEqual(['b', 'a']);
  });

  test('generate throws unsupported operation', async () => {
    const provider = new VoyageProvider(
      {
        type: 'voyage',
        apiKey: 'test',
        model: 'voyage-3-large',
      },
      vi.fn() as any
    );
    await provider.initialize();

    await expect(provider.generate('hello')).rejects.toBeInstanceOf(UnsupportedOperationError);
  });

  test('maps rate limit response', async () => {
    const mockFetch = vi
      .fn()
      .mockImplementation(() => jsonResponse({ error: { message: 'Too many requests' } }, 429));

    const provider = new VoyageProvider(
      {
        type: 'voyage',
        apiKey: 'test',
        model: 'voyage-3-large',
      },
      mockFetch as any
    );
    await provider.initialize();

    await expect(provider.embed('a')).rejects.toMatchObject({ name: 'RateLimitError' });
  });
});
