import { isRecordLike, toRecord } from '@labbai/utils/object'
import { SEARCH_TOOL_COST } from '@/lib/billing/constants'
import { env } from '@/lib/core/config/env'
import {
  executeGeminiGroundedSearch,
  isGeminiGroundedSearchAvailable,
} from '@/lib/internal/search/gemini-grounded-search'
import type { SearchResponse } from '@/tools/search/types'

interface SearchOperationInput {
  query: string
}

type SearchOutput = SearchResponse['output']

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function searchCost(model: string, tokens: SearchOutput['cost']['tokens']): SearchOutput['cost'] {
  return {
    input: 0,
    output: 0,
    total: SEARCH_TOOL_COST,
    tokens,
    model,
    pricing: {
      input: 0,
      cachedInput: 0,
      output: 0,
      updatedAt: new Date().toISOString(),
    },
  }
}

/**
 * Searches the web for the built-in `search_tool`. Uses Exa when the server has
 * `EXA_API_KEY`; otherwise falls back to Gemini's Google Search grounding through the
 * Cloudflare unified endpoint, which needs no extra key in Cloudflare mode.
 */
export async function executeSearchOperation(
  input: SearchOperationInput,
  signal?: AbortSignal
): Promise<SearchOutput> {
  signal?.throwIfAborted()
  const exaApiKey = env.EXA_API_KEY
  if (!exaApiKey) {
    if (!isGeminiGroundedSearchAvailable()) throw new Error('Search service not configured')
    const grounded = await executeGeminiGroundedSearch(input.query, signal)
    signal?.throwIfAborted()
    return {
      results: grounded.results,
      query: input.query,
      totalResults: grounded.results.length,
      answer: grounded.answer,
      source: 'gemini',
      cost: searchCost('search-gemini', grounded.tokens),
    }
  }

  const { executeTool } = await import('@/tools')
  const result = await executeTool(
    'exa_search',
    {
      query: input.query,
      type: 'auto',
      useAutoprompt: true,
      highlights: true,
      apiKey: exaApiKey,
    },
    { signal }
  )
  signal?.throwIfAborted()
  if (!result.success) throw new Error(result.error || 'Search failed')

  const rawResults =
    isRecordLike(result.output) && Array.isArray(result.output.results) ? result.output.results : []
  const results = rawResults.map((rawResult, index) => {
    const resultRecord = toRecord(rawResult)
    const highlights = Array.isArray(resultRecord.highlights)
      ? resultRecord.highlights.filter((value): value is string => typeof value === 'string')
      : []
    return {
      title: optionalString(resultRecord.title) ?? '',
      link: optionalString(resultRecord.url) ?? '',
      snippet: highlights.join(' ... '),
      ...(optionalString(resultRecord.publishedDate)
        ? { date: optionalString(resultRecord.publishedDate) }
        : {}),
      position: index + 1,
    }
  })

  return {
    results,
    query: input.query,
    totalResults: results.length,
    source: 'exa',
    cost: searchCost('search-exa', { input: 0, output: 0, total: 0 }),
  }
}
