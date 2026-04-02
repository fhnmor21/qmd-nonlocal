import { beforeEach, describe, expect, test, vi } from 'vitest';
import { OpenAIProvider } from '../../src/providers/openai.js';
import { UnsupportedOperationError } from '../../src/providers/base.js';

type MockClient = {
  embeddings: {
    create: ReturnType<typeof vi.fn>;
  };
  chat: {
    completions: {
      create: ReturnType<typeof vi.fn>;
    };
  };
};

function createMockClient(): MockClient {
  return {
    embeddings: {
      create: vi.fn(),
    },
    chat: {
      completions: {
        create: vi.fn(),
      },
    },
  };
}

describe('OpenAIProvider', () => {
  let client: MockClient;

  beforeEach(() => {
    client = createMockClient();
  });

  test('constructor throws when API key is missing', () => {
    expect(() =>
      new OpenAIProvider(
        {
          type: 'openai',
          model: 'text-embedding-3-small',
        },
        client as any
      )
    ).toThrow('API key');
  });

  test('embed returns embeddings in input order', async () => {
    client.embeddings.create.mockResolvedValue({
      data: [
        { embedding: [0.1, 0.2] },
        { embedding: [0.3, 0.4] },
      ],
      usage: { prompt_tokens: 6 },
    });

    const provider = new OpenAIProvider(
      {
        type: 'openai',
        apiKey: 'test-key',
        model: 'text-embedding-3-small',
      },
      client as any
    );
    await provider.initialize();

    const result = await provider.embed(['first', 'second']);

    expect(result.embeddings).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
    expect(result.model).toBe('text-embedding-3-small');
    expect(client.embeddings.create).toHaveBeenCalledTimes(1);
  });

  test('generate returns text and finish reason', async () => {
    client.chat.completions.create.mockResolvedValue({
      choices: [
        {
          message: { content: 'Generated answer' },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: 12,
        completion_tokens: 4,
      },
    });

    const provider = new OpenAIProvider(
      {
        type: 'openai',
        apiKey: 'test-key',
        model: 'gpt-4o-mini',
      },
      client as any
    );
    await provider.initialize();

    const result = await provider.generate('explain this', {
      maxTokens: 64,
      temperature: 0.1,
    });

    expect(result.text).toBe('Generated answer');
    expect(result.finishReason).toBe('stop');
    expect(client.chat.completions.create).toHaveBeenCalledTimes(1);
  });

  test('expandQuery parses typed expansions', async () => {
    client.chat.completions.create.mockResolvedValue({
      choices: [
        {
          message: {
            content: [
              'lex: machine learning models',
              'vec: machine learning methods for training predictive models',
              'hyde: Machine learning systems learn patterns from labeled data.',
            ].join('\n'),
          },
          finish_reason: 'stop',
        },
      ],
    });

    const provider = new OpenAIProvider(
      {
        type: 'openai',
        apiKey: 'test-key',
        model: 'gpt-4o-mini',
      },
      client as any
    );
    await provider.initialize();

    const result = await provider.expandQuery('machine learning');
    expect(result.length).toBeGreaterThan(0);
    expect(result.some((item) => item.type === 'lex')).toBe(true);
    expect(result.some((item) => item.type === 'vec')).toBe(true);
    expect(result.some((item) => item.type === 'hyde')).toBe(true);
  });

  test('rerank throws unsupported operation error', async () => {
    const provider = new OpenAIProvider(
      {
        type: 'openai',
        apiKey: 'test-key',
        model: 'gpt-4o-mini',
      },
      client as any
    );
    await provider.initialize();

    await expect(provider.rerank('q', [])).rejects.toBeInstanceOf(
      UnsupportedOperationError
    );
  });

  test('maps rate limit errors', async () => {
    client.embeddings.create.mockRejectedValue({
      status: 429,
      message: 'rate limited',
      headers: { 'retry-after': '2' },
    });

    const provider = new OpenAIProvider(
      {
        type: 'openai',
        apiKey: 'test-key',
        model: 'text-embedding-3-small',
      },
      client as any
    );
    await provider.initialize();

    await expect(provider.embed('hello')).rejects.toMatchObject({
      name: 'RateLimitError',
      retryAfter: 2,
    });
  });
});

describe.skipIf(!process.env.OPENAI_API_KEY || !!process.env.CI)(
  'OpenAIProvider (integration)',
  () => {
    test('embed returns vector data', async () => {
      const provider = new OpenAIProvider({
        type: 'openai',
        apiKey: process.env.OPENAI_API_KEY!,
        model: 'text-embedding-3-small',
      });
      await provider.initialize();

      const result = await provider.embed('qmd integration test');

      expect(result.embeddings.length).toBe(1);
      expect(result.embeddings[0]!.length).toBeGreaterThan(0);

      await provider.dispose();
    });
  }
);
