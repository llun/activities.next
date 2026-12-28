import { NextRequest } from 'next/server'

import { GET } from './route'

describe('GET /api/v1/instance/languages', () => {
  it('lists each language with its code and English name', async () => {
    const response = await GET(
      new NextRequest('https://llun.test/api/v1/instance/languages'),
      { params: Promise.resolve({}) }
    )

    expect(response.status).toBe(200)
    const languages = await response.json()
    expect(languages).toContainEqual({ code: 'de', name: 'German' })
    expect(languages).toContainEqual({ code: 'en', name: 'English' })
  })
})
