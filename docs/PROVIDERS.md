# Providers

QMD supports role-based provider configuration for:

- `embedding`
- `reranking`
- `generation`

Each role can use a different provider/model.

## Supported Providers

- `llamacpp` (local GGUF): embedding, reranking, generation
- `openai`: embedding, generation
- `cohere`: embedding, reranking, generation
- `anthropic`: generation
- `huggingface`: embedding, generation
- `voyage`: embedding, reranking
- `gemini`: embedding

## Config File

Provider config is loaded from:

- Project: `.qmd/providers.yaml`
- User: `~/.config/qmd/providers.yaml`

Example:

```yaml
version: 1
providers:
  embedding:
    type: gemini
    model: text-embedding-004
    apiKey: ${GEMINI_API_KEY}
    # Optional: truncate vectors to reduce storage footprint
    outputDimensionality: 512

  reranking:
    type: cohere
    model: rerank-english-v3.0
    apiKey: ${COHERE_API_KEY}

  generation:
    type: anthropic
    model: claude-3-5-sonnet-latest
    apiKey: ${ANTHROPIC_API_KEY}
```

## CLI

- `qmd config show` - print effective provider config
- `qmd config validate` - validate provider config
- `qmd config test` - run provider health checks
- `qmd usage [from] [to]` - show API usage/cost summary

## Notes

- `qmd pull` only pulls local `llamacpp` models.
- Cloud providers are never pulled locally.
- Unsupported operations fail with clear provider errors.
- Gemini accepts `GEMINI_API_KEY` or `GOOGLE_AI_API_KEY`.
