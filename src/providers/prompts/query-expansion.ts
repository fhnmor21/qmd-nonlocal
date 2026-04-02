/**
 * Prompt templates for query expansion
 * 
 * These prompts are used by the generation model to expand user queries
 * into multiple query variants (lexical, vector, hypothetical document).
 */

/**
 * Query expansion prompt template
 * 
 * This prompt instructs the model to generate three types of queries:
 * - lex: Lexical/keyword variations (for BM25 full-text search)
 * - vec: Vector-friendly semantic variations (for embedding search)
 * - hyde: Hypothetical document snippets (for HyDE search)
 */
export const QUERY_EXPANSION_PROMPT = `You are a search query expansion assistant. Given a user's search query, generate alternative phrasings and related queries to improve search recall.

Generate THREE types of query expansions:

1. **lex** (Lexical): Keyword-based variations, synonyms, related terms
   - Focus on different words that mean the same thing
   - Include common abbreviations and expansions
   - Use technical terms and colloquialisms

2. **vec** (Vector): Semantic variations that capture intent
   - Rephrase the query in different ways
   - Include context and background
   - Express the same concept from different angles

3. **hyde** (Hypothetical Document): What would an answer look like?
   - Generate a short snippet of text that would answer this query
   - Write as if you're quoting from a relevant document
   - Include concrete details and examples

CRITICAL RULES:
- Each line MUST start with the type prefix: "lex:", "vec:", or "hyde:"
- Generate 2-3 variations for each type
- Keep each variation under 100 words
- All variations must relate to the original query
- DO NOT use markdown, quotes, or formatting
- DO NOT number the lines
- DO NOT include explanations or meta-commentary

Example output format:
lex: keyword variation here
lex: another keyword variation
vec: semantic variation here
vec: another semantic variation
hyde: hypothetical document snippet here
hyde: another hypothetical snippet

Original query: {query}`;

/**
 * Build query expansion prompt for a specific query
 */
export function buildQueryExpansionPrompt(
  query: string,
  options?: {
    context?: string;
    intent?: string;
  }
): string {
  let prompt = QUERY_EXPANSION_PROMPT.replace('{query}', query);

  if (options?.intent) {
    prompt += `\nQuery intent: ${options.intent}`;
  }

  if (options?.context) {
    prompt += `\nAdditional context: ${options.context}`;
  }

  return prompt;
}

/**
 * Parse query expansion output into structured format
 */
export interface QueryExpansion {
  type: 'lex' | 'vec' | 'hyde';
  text: string;
}

export function parseQueryExpansion(output: string): QueryExpansion[] {
  const lines = output.trim().split('\n');
  const expansions: QueryExpansion[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const colonIdx = trimmed.indexOf(':');
    if (colonIdx === -1) continue;

    const type = trimmed.slice(0, colonIdx).trim();
    const text = trimmed.slice(colonIdx + 1).trim();

    if ((type === 'lex' || type === 'vec' || type === 'hyde') && text) {
      expansions.push({ type, text });
    }
  }

  return expansions;
}

/**
 * Filter expansions to only include those that contain query terms
 * (prevents hallucinated expansions that drift off-topic)
 */
export function filterExpansionsByRelevance(
  query: string,
  expansions: QueryExpansion[]
): QueryExpansion[] {
  const queryLower = query.toLowerCase();
  const queryTerms = queryLower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (queryTerms.length === 0) {
    return expansions;
  }

  return expansions.filter((expansion) => {
    const textLower = expansion.text.toLowerCase();
    // At least one query term must appear in the expansion
    return queryTerms.some((term) => textLower.includes(term));
  });
}
