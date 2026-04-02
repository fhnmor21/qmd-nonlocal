import { beforeEach, describe, expect, test, vi } from 'vitest';
import { CohereError } from 'cohere-ai';
import { CohereProvider } from '../../src/providers/cohere.js';

type MockClient = {
  embed: ReturnType<typeof vi.fn>;
  chat: ReturnType<typeof vi.fn>;
  rerank: ReturnType<typeof vi.fn>;
};

function createMockClient(): MockClient {
  return {
    embed: vi.fn(),
    chat: vi.fn(),
    rerank: vi.fn(),
  };
}

describe('CohereProvider', () => {
  let client: MockClient;

  beforeEach(() => {
    client = createMockClient();
  });

  test('constructor throws when API key is missing', () => {
    expect(() =>
      new CohereProvider(
        {
          type: 'cohere',
          model: 'embed-english-v3.0',
        },
        client
      )
    ).toThrow('API key');
  });

  test('embed returns float embeddings in order', async () => {
    client.embed.mockResolvedValue({
      embeddings: [
        [0.1, 0.2],
        [0.3, 0.4],
      ],
      meta: {
        tokens: {
          inputTokens: 9,
        },
      },
    });

    const provider = new CohereProvider(
      {
        type: 'cohere',
        apiKey: 'test-key',
        model: 'embed-english-v3.0',
      },
      client
    );
    await provider.initialize();

    const result = await provider.embed(['a', 'b']);

    expect(result.embeddings).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
    expect(client.embed).toHaveBeenCalledTimes(1);
  });

  test('generate returns chat text', async () => {
    client.chat.mockResolvedValue({
      text: 'cohere output',
      finishReason: 'complete',
      meta: {
        tokens: {
          inputTokens: 15,
          outputTokens: 4,
        },
      },
    });

    const provider = new CohereProvider(
      {
        type: 'cohere',
        apiKey: 'test-key',
        model: 'command-r',
      },
      client
    );
    await provider.initialize();

    const result = await provider.generate('hello', { maxTokens: 32 });

    expect(result.text).toBe('cohere output');
    expect(result.finishReason).toBe('complete');
    expect(client.chat).toHaveBeenCalledTimes(1);
  });

  test('rerank maps and preserves score ordering', async () => {
    client.rerank.mockResolvedValue({
      results: [
        { index: 2, relevanceScore: 0.92 },
        { index: 0, relevanceScore: 0.61 },
        { index: 1, relevanceScore: 0.22 },
      ],
    });

    const provider = new CohereProvider(
      {
        type: 'cohere',
        apiKey: 'test-key',
        model: 'rerank-english-v3.0',
      },
      client
    );
    await provider.initialize();

    const result = await provider.rerank('query', [
      { id: 'a', text: 'alpha' },
      { id: 'b', text: 'beta' },
      { id: 'c', text: 'charlie' },
    ]);

    expect(result.results.map((item) => item.id)).toEqual(['c', 'a', 'b']);
    expect(result.results[0]?.score).toBeGreaterThan(result.results[1]?.score || 0);
  });

  test('rerank supports minScore filtering', async () => {
    client.rerank.mockResolvedValue({
      results: [
        { index: 1, relevanceScore: 0.88 },
        { index: 0, relevanceScore: 0.31 },
      ],
    });

    const provider = new CohereProvider(
      {
        type: 'cohere',
        apiKey: 'test-key',
        model: 'rerank-english-v3.0',
      },
      client
    );
    await provider.initialize();

    const result = await provider.rerank(
      'query',
      [
        { id: 'a', text: 'alpha' },
        { id: 'b', text: 'beta' },
      ],
      { minScore: 0.5 }
    );

    expect(result.results).toHaveLength(1);
    expect(result.results[0]?.id).toBe('b');
  });

  test('maps rate-limit error', async () => {
    client.rerank.mockRejectedValue(
      new CohereError({
        statusCode: 429,
        message: 'Too Many Requests',
      })
    );

    const provider = new CohereProvider(
      {
        type: 'cohere',
        apiKey: 'test-key',
        model: 'rerank-english-v3.0',
      },
      client
    );
    await provider.initialize();

    await expect(provider.rerank('query', [{ id: 'a', text: 'alpha' }])).rejects.toMatchObject({
      name: 'RateLimitError',
    });
  });
});

describe.skipIf(!process.env.COHERE_API_KEY || !!process.env.CI)(
  'CohereProvider (integration)',
  () => {
    test('rerank returns scored results', async () => {
      const provider = new CohereProvider({
        type: 'cohere',
        apiKey: process.env.COHERE_API_KEY!,
        model: 'rerank-english-v3.0',
      });
      await provider.initialize();

      const result = await provider.rerank('capital of france', [
        { id: '1', text: 'Paris is the capital city of France.' },
        { id: '2', text: 'Bananas are yellow fruit.' },
      ]);

      expect(result.results.length).toBeGreaterThan(0);
      expect(result.results[0]?.id).toBe('1');

      await provider.dispose();
    });
  }
);
