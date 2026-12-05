import { createLogger } from '@labbai/logger'
import { toArray, toRecord } from '@labbai/utils/object'
import { truncate } from '@labbai/utils/string'
import {
  getCloudflareAIConfig,
  getCloudflareUnifiedBaseUrl,
  getCloudflareUnifiedHeaders,
} from '@/providers/cloudflare/config'

const logger = createLogger('GeminiGroundedSearch')

/** Gemini model that runs the grounded search: the fastest Flash tier keeps a search call to a few seconds. */
export const GEMINI_GROUNDED_SEARCH_MODEL = 'google/gemini-3.5-flash-lite'

const GEMINI_GROUNDED_SEARCH_TIMEOUT_MS = 30_000
const MAX_SNIPPET_LENGTH = 500
const MAX_ERROR_LENGTH = 300

const SYSTEM_PROMPT =
  'Search the web for the query and answer with the key facts it asks for: names, numbers, prices, dates and places. Be concise and factual. Answer in the language of the query.'

export interface GeminiGroundedSearchResult {
  title: string
  link: string
  snippet: string
  position: number
}

export interface GeminiGroundedSearchOutput {
  answer: string
  results: GeminiGroundedSearchResult[]
  model: string
  tokens: { input: number; output: number; total: number }
}

/**
 * True when the server can run a Gemini grounded search: Cloudflare mode is configured, so the
 * unified chat endpoint and its Unified Billing balance are available.
 */
export function isGeminiGroundedSearchAvailable(): boolean {
  return getCloudflareAIConfig() !== null
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder()

/**
 * Turns the answer's `url_citation` annotations into search results, one per source URL in the
 * order they are first cited. The snippet is the part of the answer the source supports; Gemini
 * reports its `start_index`/`end_index` as UTF-8 byte offsets, so the slice is taken on bytes.
 */
function citationsToResults(answer: string, annotations: unknown[]): GeminiGroundedSearchResult[] {
  const answerBytes = utf8Encoder.encode(answer)
  const results: GeminiGroundedSearchResult[] = []
  const seen = new Set<string>()
  for (const annotation of annotations) {
    const record = toRecord(annotation)
    if (record.type !== 'url_citation') continue
    const citation = toRecord(record.url_citation)
    const link = typeof citation.url === 'string' ? citation.url : ''
    if (!link || seen.has(link)) continue
    seen.add(link)
    const start = readNumber(citation.start_index)
    const end = readNumber(citation.end_index)
    const cited = end > start ? utf8Decoder.decode(answerBytes.subarray(start, end)).trim() : ''
    results.push({
      title: typeof citation.title === 'string' ? citation.title : link,
      link,
      snippet: truncate(cited, MAX_SNIPPET_LENGTH),
      position: results.length + 1,
    })
  }
  return results
}

/**
 * Runs a web search through Gemini's Google Search grounding on the Cloudflare unified chat
 * endpoint (`web_search_options`), billed to the platform's Cloudflare balance. Returns the
 * grounded answer plus its cited sources. Throws when Cloudflare mode is off or the call fails.
 */
export async function executeGeminiGroundedSearch(
  query: string,
  signal?: AbortSignal
): Promise<GeminiGroundedSearchOutput> {
  const config = getCloudflareAIConfig()
  if (!config) throw new Error('Search service not configured')

  const timeout = AbortSignal.timeout(GEMINI_GROUNDED_SEARCH_TIMEOUT_MS)
  const response = await fetch(`${getCloudflareUnifiedBaseUrl(config)}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getCloudflareUnifiedHeaders(config) },
    body: JSON.stringify({
      model: GEMINI_GROUNDED_SEARCH_MODEL,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: query },
      ],
      web_search_options: {},
    }),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })

  const body: unknown = await response.json().catch(() => null)
  const record = toRecord(body)

  if (!response.ok) {
    const errorMessage =
      toRecord(toArray(record.errors)[0]).message ?? toRecord(record.error).message
    const message =
      typeof errorMessage === 'string' && errorMessage ? errorMessage : response.statusText
    logger.warn('Gemini grounded search failed', { status: response.status })
    throw new Error(`Search failed (${response.status}): ${truncate(message, MAX_ERROR_LENGTH)}`)
  }

  const message = toRecord(toRecord(toArray(record.choices)[0]).message)
  const answer = typeof message.content === 'string' ? message.content.trim() : ''
  if (!answer) throw new Error('Search returned no answer')

  const usage = toRecord(record.usage)
  const input = readNumber(usage.prompt_tokens)
  const output = readNumber(usage.completion_tokens)

  return {
    answer,
    results: citationsToResults(answer, toArray(message.annotations)),
    model: GEMINI_GROUNDED_SEARCH_MODEL,
    tokens: { input, output, total: readNumber(usage.total_tokens) || input + output },
  }
}
