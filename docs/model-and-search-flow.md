# Model and Search Flow in QMD

This repo uses three local GGUF models and a small set of shared search/indexing pipelines.

## Models

| Role | Default model | Main code paths |
| --- | --- | --- |
| Embeddings | `embeddinggemma-300M` | `src/llm.ts:196-197`, `src/store.ts:1387-1565`, `src/store.ts:2990-3107` |
| Reranking | `Qwen3-Reranker-0.6B` | `src/llm.ts:197`, `src/store.ts:3188-3230`, `src/store.ts:3894-4173` |
| Query expansion | `qmd-query-expansion-1.7B` | `src/llm.ts:199`, `src/store.ts:3149-3182`, `src/store.ts:3894-4173` |

## Where models are loaded

- `src/llm.ts:409-801` defines `LlamaCpp` and lazy-loads the embedding, generation, and rerank models.
- `src/llm.ts:251-307` implements `pullModels()`, which downloads/checks the three model URIs into the local cache.
- `src/cli/qmd.ts:3016-3026` exposes `qmd pull`, which calls `pullModels()` for all three defaults.
- `src/cli/qmd.ts:443-454` prints the model URLs in `qmd status`.

## Indexing path

- `src/cli/qmd.ts:524-615` updates collections from disk and calls `reindexCollection()`.
- `src/store.ts:1248-1260` and `src/cli/qmd.ts:1602-1626` clean up deleted content and decide whether embeddings are now missing.
- `src/cli/qmd.ts:1654-1709` implements `qmd embed`, which calls `generateEmbeddings()`.
- `src/store.ts:1387-1565` is the actual embedding pipeline:
  - finds documents needing vectors
  - chunks text with `chunkDocumentByTokens()`
  - formats input with `formatDocForEmbedding()`
  - calls `session.embed()` / `session.embedBatch()`
  - writes rows with `insertEmbedding()` into `content_vectors` and `vectors_vec`
- `src/store.ts:3105-3143` shows the force-reindex path: `clearAllEmbeddings()` drops all vector rows and the virtual table.

## Query path

- `src/cli/qmd.ts:2227-2362` implements `qmd query`.
- `src/cli/qmd.ts:2176-2225` implements `qmd vsearch`.
- `src/cli/qmd.ts:1729-1758` builds FTS5 syntax for keyword search.
- `src/index.ts:379-413` exposes the SDK `search()` API and routes simple queries to `hybridQuery()`.
- `src/index.ts:414-518` exposes direct `searchLex()`, `searchVector()`, `expandQuery()`, `update()`, and `embed()` calls.
- `src/mcp/server.ts:213-345` registers the MCP `query` tool.
- `src/mcp/server.ts:628-677` exposes `/query` and `/search` HTTP endpoints.

### Search orchestration in `src/store.ts`

- `src/store.ts:2915-2984` implements `searchFTS()` for BM25 keyword search.
- `src/store.ts:2990-3074` implements `searchVec()` for vector similarity search.
- `src/store.ts:3149-3182` implements `expandQuery()` and caches expansion results in `llm_cache`.
- `src/store.ts:3188-3230` implements `rerank()` and caches rerank scores by chunk text.
- `src/store.ts:3894-4173` implements `hybridQuery()`:
  - probes BM25 first
  - optionally skips expansion on a strong signal
  - expands the query into `lex` / `vec` / `hyde`
  - runs FTS and vector search
  - fuses results with RRF
  - chunks documents
  - reranks chunks with the LLM
  - blends RRF and rerank scores
- `src/store.ts:4202-4247` implements `vectorSearchQuery()`.
- `src/store.ts:4290-4500` implements `structuredSearch()` for pre-expanded query documents.

## Shared LLM entry points

- `src/llm.ts:866-960` embeds text and batches embeddings.
- `src/llm.ts:962-1000` generates text with the query-expansion model.
- `src/llm.ts:1022-1109` expands a query into typed `lex` / `vec` / `hyde` lines.
- `src/llm.ts:1117-1188` reranks chunks with Qwen3-Reranker.
- `src/llm.ts:1430-1450` wraps those methods in session-scoped helpers.

## Supporting maintenance and health paths

- `src/maintenance.ts:25-53` provides cleanup helpers for orphaned content, orphaned vectors, LLM cache, inactive docs, and full re-embedding.
- `src/store.ts:1847-1875` computes embedding health for `qmd status` and MCP `status`.
- `src/store.ts:3643-3687` returns index status, including whether the vector index exists and how many docs still need embeddings.

## Documentation that mirrors the implementation

- `README.md:72-135` describes the MCP search tools and local model behavior.
- `README.md:196-239` documents the SDK search/index APIs.
- `docs/SYNTAX.md:93-129` describes `expand`, `intent`, `lex`, `vec`, and `hyde` query syntax.
- `CHANGELOG.md:80-107` records the intent-aware search pipeline changes.

## Bottom line

The codebase is organized around one embedding model for indexing, one reranker for final ranking, and one generation model for query expansion. The actual search pipeline lives in `src/store.ts`; the CLI, SDK, and MCP layers mostly wrap those same functions.
