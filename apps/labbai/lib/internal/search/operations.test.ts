/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockEnv, mockExecuteTool, mockGeminiAvailable, mockGeminiSearch } = vi.hoisted(() => ({
  mockEnv: { EXA_API_KEY: 'exa-key' as string | undefined },
  mockExecuteTool: vi.fn(),
  mockGeminiAvailable: vi.fn(),
  mockGeminiSearch: vi.fn(),
}))

vi.mock('@/lib/core/config/env', () => ({ env: mockEnv }))
vi.mock('@/tools', () => ({ executeTool: mockExecuteTool }))
vi.mock('@/lib/internal/search/gemini-grounded-search', () => ({
  isGeminiGroundedSearchAvailable: mockGeminiAvailable,
  executeGeminiGroundedSearch: mockGeminiSearch,
}))

import { executeSearchOperation } from '@/lib/internal/search/operations'

describe('executeSearchOperation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockEnv.EXA_API_KEY = 'exa-key'
    mockGeminiAvailable.mockReturnValue(true)
  })

  it('projects the external Exa result into the canonical search output', async () => {
    mockExecuteTool.mockResolvedValue({
      success: true,
      output: {
        results: [
          {
            title: 'Result',
            url: 'https://example.com',
            highlights: ['First', 'Second'],
            publishedDate: '2026-08-27',
          },
        ],
      },
    })

    const output = await executeSearchOperation({ query: 'test query' })

    expect(mockExecuteTool).toHaveBeenCalledWith(
      'exa_search',
      expect.objectContaining({ query: 'test query', apiKey: 'exa-key' }),
      { signal: undefined }
    )
    expect(output).toMatchObject({
      query: 'test query',
      totalResults: 1,
      source: 'exa',
      results: [
        {
          title: 'Result',
          link: 'https://example.com',
          snippet: 'First ... Second',
          date: '2026-08-27',
          position: 1,
        },
      ],
    })
  })

  it('propagates external search failures without retrying the composite operation', async () => {
    mockExecuteTool.mockResolvedValue({ success: false, error: 'provider failed' })

    await expect(executeSearchOperation({ query: 'test query' })).rejects.toThrow('provider failed')
    expect(mockExecuteTool).toHaveBeenCalledTimes(1)
  })

  it('falls back to Gemini grounded search when Exa is not configured', async () => {
    mockEnv.EXA_API_KEY = undefined
    mockGeminiSearch.mockResolvedValue({
      answer: 'Grounded answer',
      results: [{ title: 'a.test', link: 'https://a.test', snippet: 'Grounded', position: 1 }],
      model: 'google/gemini-3.5-flash-lite',
      tokens: { input: 10, output: 20, total: 30 },
    })

    const output = await executeSearchOperation({ query: 'test query' })

    expect(mockExecuteTool).not.toHaveBeenCalled()
    expect(mockGeminiSearch).toHaveBeenCalledWith('test query', undefined)
    expect(output).toMatchObject({
      query: 'test query',
      totalResults: 1,
      answer: 'Grounded answer',
      source: 'gemini',
      results: [{ link: 'https://a.test', position: 1 }],
      cost: { model: 'search-gemini', tokens: { input: 10, output: 20, total: 30 } },
    })
  })

  it('reports search as not configured without Exa or Cloudflare mode', async () => {
    mockEnv.EXA_API_KEY = undefined
    mockGeminiAvailable.mockReturnValue(false)

    await expect(executeSearchOperation({ query: 'test query' })).rejects.toThrow(
      'Search service not configured'
    )
    expect(mockGeminiSearch).not.toHaveBeenCalled()
  })
})
