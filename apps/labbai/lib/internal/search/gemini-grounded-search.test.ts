/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockConfig } = vi.hoisted(() => ({
  mockConfig: { current: null as { accountId: string; apiToken: string; gateway: string } | null },
}))

vi.mock('@/providers/cloudflare/config', () => ({
  getCloudflareAIConfig: () => mockConfig.current,
  getCloudflareUnifiedBaseUrl: () => 'https://cf.test/ai/v1',
  getCloudflareUnifiedHeaders: () => ({
    Authorization: 'Bearer cf-token',
    'cf-aig-gateway-id': 'gw',
  }),
}))

import {
  executeGeminiGroundedSearch,
  GEMINI_GROUNDED_SEARCH_MODEL,
  isGeminiGroundedSearchAvailable,
} from '@/lib/internal/search/gemini-grounded-search'

const ANSWER = 'Etihad and Air Arabia fly nonstop.'

function citation(url: string, title: string, start: number, end: number) {
  return { type: 'url_citation', url_citation: { url, title, start_index: start, end_index: end } }
}

describe('executeGeminiGroundedSearch', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mockConfig.current = { accountId: 'acct', apiToken: 'cf-token', gateway: 'gw' }
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => vi.unstubAllGlobals())

  it('is unavailable outside Cloudflare mode', async () => {
    mockConfig.current = null

    expect(isGeminiGroundedSearchAvailable()).toBe(false)
    await expect(executeGeminiGroundedSearch('flights')).rejects.toThrow(
      'Search service not configured'
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requests web search grounding and maps citations to deduplicated results', async () => {
    fetchMock.mockResolvedValue(
      Response.json({
        choices: [
          {
            message: {
              content: ANSWER,
              annotations: [
                citation('https://a.test', 'a.test', 0, 6),
                citation('https://b.test', 'b.test', 11, 21),
                citation('https://a.test', 'a.test', 11, 21),
              ],
            },
          },
        ],
        usage: { prompt_tokens: 40, completion_tokens: 60, total_tokens: 300 },
      })
    )

    const output = await executeGeminiGroundedSearch('flights')

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://cf.test/ai/v1/chat/completions')
    const body = JSON.parse(init.body)
    expect(body).toMatchObject({ model: GEMINI_GROUNDED_SEARCH_MODEL, web_search_options: {} })
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'flights' })
    expect(output).toEqual({
      answer: ANSWER,
      results: [
        { title: 'a.test', link: 'https://a.test', snippet: 'Etihad', position: 1 },
        { title: 'b.test', link: 'https://b.test', snippet: 'Air Arabia', position: 2 },
      ],
      model: GEMINI_GROUNDED_SEARCH_MODEL,
      tokens: { input: 40, output: 60, total: 300 },
    })
  })

  it('reads citation offsets as UTF-8 bytes', async () => {
    const answer = 'Kurs: 12 057 so‘m. Manba: Markaziy bank.'
    const bytes = new TextEncoder().encode(answer)
    const start = new TextEncoder().encode('Kurs: 12 057 so‘m. ').length
    fetchMock.mockResolvedValue(
      Response.json({
        choices: [
          {
            message: {
              content: answer,
              annotations: [citation('https://cbu.test', 'cbu.test', start, bytes.length)],
            },
          },
        ],
      })
    )

    const output = await executeGeminiGroundedSearch('kurs')

    expect(output.results[0].snippet).toBe('Manba: Markaziy bank.')
  })

  it('surfaces the provider error message on a failed request', async () => {
    fetchMock.mockResolvedValue(
      Response.json({ errors: [{ message: 'Quota exceeded' }] }, { status: 429 })
    )

    await expect(executeGeminiGroundedSearch('flights')).rejects.toThrow(
      'Search failed (429): Quota exceeded'
    )
  })

  it('rejects an empty answer', async () => {
    fetchMock.mockResolvedValue(Response.json({ choices: [{ message: { content: '' } }] }))

    await expect(executeGeminiGroundedSearch('flights')).rejects.toThrow(
      'Search returned no answer'
    )
  })
})
