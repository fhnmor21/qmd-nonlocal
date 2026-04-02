import { describe, expect, test, vi } from 'vitest';
import { HuggingFaceProvider } from '../../src/providers/huggingface.js';
import { UnsupportedOperationError } from '../../src/providers/base.js';

function createMockClient() {
  return {
    featureExtraction: vi.fn(),
    chatCompletion: vi.fn(),
  };
}

describe('HuggingFaceProvider', () => {
  test('constructor throws when API key missing', () => {
    expect(() =>
      new HuggingFaceProvider(
        {
          type: 'huggingface',
          model: 'sentence-transformers/all-MiniLM-L6-v2',
        },
        createMockClient() as any
      )
    ).toThrow('API key');
  });

  test('embed supports batch responses', async () => {
    const client = createMockClient();
    client.featureExtraction.mockResolvedValue([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);

    const provider = new HuggingFaceProvider(
      {
        type: 'huggingface',
        apiKey: 'test',
        model: 'sentence-transformers/all-MiniLM-L6-v2',
      },
      client as any
    );
    await provider.initialize();

    const result = await provider.embed(['a', 'b']);
    expect(result.embeddings).toHaveLength(2);
    expect(result.embeddings[0]).toEqual([0.1, 0.2]);
  });

  test('generate returns text from chat completion', async () => {
    const client = createMockClient();
    client.chatCompletion.mockResolvedValue({
      choices: [
        {
          message: { content: 'generated output' },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 5,
      },
    });

    const provider = new HuggingFaceProvider(
      {
        type: 'huggingface',
        apiKey: 'test',
        model: 'HuggingFaceH4/zephyr-7b-beta',
      },
      client as any
    );
    await provider.initialize();

    const result = await provider.generate('hello');
    expect(result.text).toBe('generated output');
    expect(result.finishReason).toBe('stop');
  });

  test('rerank throws unsupported operation', async () => {
    const provider = new HuggingFaceProvider(
      {
        type: 'huggingface',
        apiKey: 'test',
        model: 'sentence-transformers/all-MiniLM-L6-v2',
      },
      createMockClient() as any
    );
    await provider.initialize();

    await expect(provider.rerank('q', [])).rejects.toBeInstanceOf(UnsupportedOperationError);
  });
});
