import { NextRequest } from 'next/server'

import { getTestSQLDatabase } from '@/lib/database/testUtils'
import { seedDatabase } from '@/lib/stub/database'
import { seedActor1 } from '@/lib/stub/seed/actor1'
import { seedActor2 } from '@/lib/stub/seed/actor2'

import { POST } from './route'

const mockGetServerSession = vi.fn()
vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: () => mockGetServerSession()
}))

const database = getTestSQLDatabase()
vi.mock('@/lib/database', () => ({
  getDatabase: () => database
}))

vi.mock('next/headers', () => ({
  cookies: vi.fn().mockResolvedValue({ get: () => undefined })
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: vi.fn().mockReturnValue('https://llun.test'),
  getConfig: vi.fn().mockReturnValue({
    host: 'llun.test',
    allowEmails: []
  })
}))

const buildRequest = (body: unknown) =>
  new NextRequest('https://llun.test/api/v1/accounts/birthdate', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://llun.test'
    },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  })

const post = (req: NextRequest) => POST(req, { params: Promise.resolve({}) })

describe('POST /api/v1/accounts/birthdate', () => {
  const birthDate = async (email: string) => {
    const account = await database.getAccountFromEmail({ email })
    return database.getAccountBirthDate({ accountId: account!.id })
  }

  beforeAll(async () => {
    await database.migrate()
    await seedDatabase(database)
  })

  afterAll(async () => {
    await database.destroy()
  })

  beforeEach(async () => {
    vi.clearAllMocks()
    mockGetServerSession.mockResolvedValue({
      user: { email: seedActor1.email }
    })
    const account = await database.getAccountFromEmail({
      email: seedActor1.email
    })
    await database.updateAccountBirthDate({
      accountId: account!.id,
      birthDate: '1990-02-28'
    })
  })

  it('requires a signed-in account', async () => {
    mockGetServerSession.mockResolvedValue(null)

    const response = await post(buildRequest({ birthDate: '2000-01-01' }))

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toContain('/auth/signin')
    await expect(birthDate(seedActor1.email)).resolves.toBe('1990-02-28')
  })

  it('saves the date on the signed-in account only', async () => {
    const otherBefore = await birthDate(seedActor2.email)

    const response = await post(buildRequest({ birthDate: '2001-12-31' }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ success: true })
    await expect(birthDate(seedActor1.email)).resolves.toBe('2001-12-31')
    await expect(birthDate(seedActor2.email)).resolves.toBe(otherBefore)
  })

  it.each([
    ['an empty string', ''],
    ['null', null]
  ])('clears the date when given %s', async (_title, value) => {
    const response = await post(buildRequest({ birthDate: value }))

    expect(response.status).toBe(200)
    await expect(birthDate(seedActor1.email)).resolves.toBeNull()
  })

  it.each([
    ['an impossible day', '2001-02-30'],
    ['a non-date', 'yesterday'],
    ['a future date', '2999-01-01'],
    ['a date before 1900', '1899-12-31']
  ])('returns 422 and keeps the date when given %s', async (_t, value) => {
    const response = await post(buildRequest({ birthDate: value }))

    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      error: 'Enter a real date between 1900 and today'
    })
    await expect(birthDate(seedActor1.email)).resolves.toBe('1990-02-28')
  })

  it.each([
    ['a non-string', 42],
    ['missing', undefined]
  ])('returns 422 and keeps the date when it is %s', async (_t, value) => {
    const response = await post(buildRequest({ birthDate: value }))

    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      error: 'Invalid birthdate'
    })
    await expect(birthDate(seedActor1.email)).resolves.toBe('1990-02-28')
  })

  it('returns 400 and keeps the date when the body is not JSON', async () => {
    const response = await post(buildRequest('not json'))

    expect(response.status).toBe(400)
    await expect(birthDate(seedActor1.email)).resolves.toBe('1990-02-28')
  })
})
