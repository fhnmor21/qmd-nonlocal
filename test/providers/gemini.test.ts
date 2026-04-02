import { describe, expect, test, vi } from 'vitest';
import { GoogleGenerativeAIFetchError } from '@google/generative-ai';
import { GeminiProvider } from '../../src/providers/gemini.js';
import { UnsupportedOperationError } from '../../src/providers/base.js';

type MockEmbeddingModel = {
  batchEmbedContents: ReturnType<typeof vi.fn>;
};

type MockGeminiClient = {
  getGenerativeModel: ReturnType<typeof vi.fn>;
};

function createMockClient(): {
  client: MockGeminiClient;
  model: MockEmbeddingModel;
} {
  const model = {
    batchEmbedContents: vi.fn(),
  };

  const client = {
    getGenerativeModel: vi.fn().mockReturnValue(model),
  };

  return { client, model };
}

describe('GeminiProvider', () => {
  test('constructor throws when API key is missing', () => {
    const { client } = createMockClient();
    expect(() =>
      new GeminiProvider(
        {
          type: 'gemini',
          model: 'text-embedding-004',
        },
        client as any
      )
    ).toThrow('API key');
  });

  test('embed returns embeddings in input order', async () => {
    const { client, model } = createMockClient();
    model.batchEmbedContents.mockResolvedValue({
      embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }],
    });

    const provider = new GeminiProvider(
      {
        type: 'gemini',
        apiKey: 'test-key',
        model: 'text-embedding-004',
      },
      client as any
    );
    await provider.initialize();

    const result = await provider.embed(['first', 'second']);

    expect(result.embeddings).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
    expect(result.model).toBe('text-embedding-004');
    expect(model.batchEmbedContents).toHaveBeenCalledTimes(1);
  });

  test('embed applies output dimensions', async () => {
    const { client, model } = createMockClient();
    model.batchEmbedContents.mockResolvedValue({
      embeddings: [{ values: [0.1, 0.2, 0.3] }],
    });

    const provider = new GeminiProvider(
      {
        type: 'gemini',
        apiKey: 'test-key',
        model: 'text-embedding-004',
        outputDimensionality: 2,
      },
      client as any
    );
    await provider.initialize();

    const result = await provider.embed('hello');

    expect(result.embeddings).toEqual([[0.1, 0.2]]);
  });

  test('embed maps query input type to retrieval query task type', async () => {
    const { client, model } = createMockClient();
    model.batchEmbedContents.mockResolvedValue({
      embeddings: [{ values: [0.1, 0.2] }],
    });

    const provider = new GeminiProvider(
      {
        type: 'gemini',
        apiKey: 'test-key',
        model: 'text-embedding-004',
      },
      client as any
    );
    await provider.initialize();

    await provider.embed('search terms', { inputType: 'query' });

    expect(model.batchEmbedContents).toHaveBeenCalledWith(
      expect.objectContaining({
        requests: [
          expect.objectContaining({
            taskType: 'RETRIEVAL_QUERY',
          }),
        ],
      })
    );
  });

  test('generate throws unsupported operation', async () => {
    const { client } = createMockClient();
    const provider = new GeminiProvider(
      {
        type: 'gemini',
        apiKey: 'test-key',
        model: 'text-embedding-004',
      },
      client as any
    );
    await provider.initialize();

    await expect(provider.generate('hello')).rejects.toBeInstanceOf(UnsupportedOperationError);
  });

  test('rerank throws unsupported operation', async () => {
    const { client } = createMockClient();
    const provider = new GeminiProvider(
      {
        type: 'gemini',
        apiKey: 'test-key',
        model: 'text-embedding-004',
      },
      client as any
    );
    await provider.initialize();

    await expect(provider.rerank('q', [])).rejects.toBeInstanceOf(UnsupportedOperationError);
  });

  test('maps rate limit errors', async () => {
    const { client, model } = createMockClient();
    model.batchEmbedContents.mockRejectedValue(
      new GoogleGenerativeAIFetchError('rate limited', 429, 'Too Many Requests')
    );

    const provider = new GeminiProvider(
      {
        type: 'gemini',
        apiKey: 'test-key',
        model: 'text-embedding-004',
      },
      client as any
    );
    await provider.initialize();

    await expect(provider.embed('hello')).rejects.toMatchObject({
      name: 'RateLimitError',
    });
  });
});

describe.skipIf(
  (!process.env.GEMINI_API_KEY && !process.env.GOOGLE_AI_API_KEY) || !!process.env.CI
)('GeminiProvider (integration)', () => {
  test('embed returns vector data', async () => {
    const provider = new GeminiProvider({
      type: 'gemini',
      apiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_AI_API_KEY!,
      model: 'text-embedding-004',
    });
    await provider.initialize();

    const result = await provider.embed('qmd integration test');

    expect(result.embeddings.length).toBe(1);
    expect(result.embeddings[0]!.length).toBeGreaterThan(0);

    await provider.dispose();
  });
});
