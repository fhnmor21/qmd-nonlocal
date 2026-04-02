import { describe, expect, test, vi } from 'vitest';
import { AnthropicProvider } from '../../src/providers/anthropic.js';
import { UnsupportedOperationError } from '../../src/providers/base.js';

function createMockClient() {
  return {
    messages: {
      create: vi.fn(),
    },
  };
}

describe('AnthropicProvider', () => {
  test('constructor throws when API key is missing', () => {
    expect(() =>
      new AnthropicProvider(
        {
          type: 'anthropic',
          model: 'claude-3-5-sonnet-latest',
        },
        createMockClient() as any
      )
    ).toThrow('API key');
  });

  test('generate returns text from message content blocks', async () => {
    const client = createMockClient();
    client.messages.create.mockResolvedValue({
      content: [
        { type: 'text', text: 'hello' },
        { type: 'text', text: 'world' },
      ],
      usage: {
        input_tokens: 11,
        output_tokens: 4,
      },
      stop_reason: 'end_turn',
    });

    const provider = new AnthropicProvider(
      {
        type: 'anthropic',
        apiKey: 'test',
        model: 'claude-3-5-sonnet-latest',
      },
      client as any
    );
    await provider.initialize();

    const result = await provider.generate('say hello');
    expect(result.text).toBe('hello\nworld');
    expect(result.finishReason).toBe('end_turn');
    expect(client.messages.create).toHaveBeenCalledTimes(1);
  });

  test('embed throws unsupported operation', async () => {
    const provider = new AnthropicProvider(
      {
        type: 'anthropic',
        apiKey: 'test',
        model: 'claude-3-5-sonnet-latest',
      },
      createMockClient() as any
    );
    await provider.initialize();

    await expect(provider.embed('text')).rejects.toBeInstanceOf(UnsupportedOperationError);
  });

  test('rerank throws unsupported operation', async () => {
    const provider = new AnthropicProvider(
      {
        type: 'anthropic',
        apiKey: 'test',
        model: 'claude-3-5-sonnet-latest',
      },
      createMockClient() as any
    );
    await provider.initialize();

    await expect(provider.rerank('q', [])).rejects.toBeInstanceOf(UnsupportedOperationError);
  });
});
