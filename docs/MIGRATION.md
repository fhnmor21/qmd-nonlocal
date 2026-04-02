# Migration Guide

This guide covers migrating from local-only QMD to provider-based configuration.

## Backward Compatibility

If you do nothing, QMD keeps local `llamacpp` behavior for all roles.

## 1) Add provider config

Create `.qmd/providers.yaml` in your repo (or `~/.config/qmd/providers.yaml` globally):

```yaml
version: 1
providers:
  embedding:
    type: openai
    model: text-embedding-3-small
    apiKey: ${OPENAI_API_KEY}
  reranking:
    type: cohere
    model: rerank-english-v3.0
    apiKey: ${COHERE_API_KEY}
  generation:
    type: openai
    model: gpt-4o-mini
    apiKey: ${OPENAI_API_KEY}
```

## 2) Set environment variables

```sh
export OPENAI_API_KEY=...
export COHERE_API_KEY=...
```

## 3) Validate

```sh
qmd config validate
qmd config test
qmd status
```

## 4) Optional SDK override

```ts
const store = await createStore({
  dbPath: './index.sqlite',
  providers: {
    generation: {
      type: 'anthropic',
      apiKey: process.env.ANTHROPIC_API_KEY!,
      model: 'claude-3-5-sonnet-latest',
    },
  },
});
```

## Troubleshooting

- Missing API key errors: run `qmd config validate`.
- Slow or costly cloud usage: run `qmd usage` and switch roles/models.
- Need fully local: set all roles to `llamacpp`.
