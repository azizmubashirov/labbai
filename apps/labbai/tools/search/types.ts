import type { ToolResponse } from '@/tools/types'

export interface SearchParams {
  query: string
}

export interface SearchResponse extends ToolResponse {
  output: {
    results: Array<{
      title: string
      link: string
      snippet: string
      date?: string
      position: number
    }>
    query: string
    totalResults: number
    /** Grounded summary of the results; set when the search ran through Gemini. */
    answer?: string
    source: 'exa' | 'gemini'
    cost: {
      input: number
      output: number
      total: number
      tokens: {
        input: number
        output: number
        total: number
      }
      model: string
      pricing?: {
        input: number
        cachedInput: number
        output: number
        updatedAt: string
      }
    }
  }
}
