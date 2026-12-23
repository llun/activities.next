import { NextRequest } from 'next/server'

import {
  getTestSQLDatabase,
  getTestSQLDatabaseWithInstance
} from '@/lib/database/testUtils'
import { Database } from '@/lib/database/types'
import {
  ADMIN_DOMAIN_FIELD_LIMITS,
  PRIMARY_DOMAIN_FEATURES_ERROR,
  PRIMARY_DOMAIN_IDENTITY_ERROR
} from '@/lib/services/domains/adminDomainTypes'
import { resolveDomainIdentity } from '@/lib/services/domains/domainIdentity'
import {
  resetServedDomainsForTests,
  setServedDomainsForTests
} from '@/lib/services/domains/servedDomainSnapshot'
import { mergeHostedBlueskyOwnership } from '@/lib/stub/hostedBlueskyOwnership'
import { getAdminFromSession } from '@/lib/utils/getAdminFromSession'

import { DELETE, GET, PATCH } from './route'

const holder = vi.hoisted(() => ({ db: null as Database | null }))

vi.mock('@/lib/database', () => ({
  getDatabase: () => holder.db
}))

vi.mock('@/lib/services/auth/getSession', () => ({
  getServerAuthSession: vi
    .fn()
    .mockResolvedValue({ user: { email: 'admin@social.example' } })
}))

vi.mock('@/lib/utils/getAdminFromSession', () => ({
  getAdminFromSession: vi.fn()
}))

vi.mock('@/lib/config', () => ({
  getBaseURL: () => 'https://social.example',
  getConfig: () => ({
    host: 'social.example',
    allowEmails: [],
    trustedHosts: ['club.example'],
    secretPhase: 'secret'
  })
}))

const ORIGIN = 'https://social.example'

const url = (domain: string) =>
  `${ORIGIN}/api/v1/admin/domains/${encodeURIComponent(domain)}`

const patch = (domain: string, body: unknown) =>
  PATCH(
    new NextRequest(url(domain), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify(body)
    }),
    { params: Promise.resolve({ domain: encodeURIComponent(domain) }) }
  )

const get = (domain: string) =>
  GET(new NextRequest(url(domain)), {
    params: Promise.resolve({ domain: encodeURIComponent(domain) })
  })

const del = (domain: string) =>
  DELETE(
    new NextRequest(url(domain), {
      method: 'DELETE',
      headers: { Origin: ORIGIN }
    }),
    { params: Promise.resolve({ domain: encodeURIComponent(domain) }) }
  )

describe('/api/v1/admin/domains/:domain identity and policies', () => {
  beforeEach(async () => {
    vi.mocked(getAdminFromSession).mockResolvedValue({
      id: 'admin',
      defaultActorId: null
    } as never)
    resetServedDomainsForTests()
    holder.db = getTestSQLDatabase()
    await holder.db.migrate()
    await holder.db.createServedDomain({ domain: 'run.example', status: 'on' })
    setServedDomainsForTests(['run.example'])
  })

  afterEach(async () => {
    resetServedDomainsForTests()
    await holder.db?.destroy()
  })

  it('refuses anyone who is not an admin', async () => {
    vi.mocked(getAdminFromSession).mockResolvedValue(null)
    const response = await patch('run.example', { name: 'Run Club' })
    expect(response.status).toBe(403)
  })

  it('saves trimmed identity and policy fields and returns the detail', async () => {
    const response = await patch('run.example', {
      name: '  Run Club ',
      description: 'Running together',
      contactEmail: ' hello@run.example ',
      termsOfService: '# Terms\n',
      privacyPolicy: '# Privacy'
    })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      domain: 'run.example',
      source: 'database',
      name: 'Run Club',
      description: 'Running together',
      contactEmail: 'hello@run.example',
      termsOfService: '# Terms',
      privacyPolicy: '# Privacy'
    })
    expect(typeof body.termsOfServiceUpdatedAt).toBe('number')
    expect(typeof body.privacyPolicyUpdatedAt).toBe('number')

    const read = await get('run.example')
    expect(read.status).toBe(200)
    await expect(read.json()).resolves.toMatchObject({
      name: 'Run Club',
      termsOfService: '# Terms'
    })
  })

  it('serves the saved identity to visitors of that domain at once', async () => {
    const database = holder.db as Database
    // Warm the identity cache with the old row.
    await expect(
      resolveDomainIdentity(database, 'run.example')
    ).resolves.toMatchObject({ name: 'Activities.next' })

    await patch('run.example', { name: 'Run Club', privacyPolicy: 'Ours' })

    await expect(
      resolveDomainIdentity(database, 'run.example')
    ).resolves.toMatchObject({
      name: 'Run Club',
      privacyPolicy: { markdown: 'Ours', source: 'domain' }
    })

    // Back to "Same as server".
    await patch('run.example', { name: null, privacyPolicy: null })
    await expect(
      resolveDomainIdentity(database, 'run.example')
    ).resolves.toMatchObject({ name: 'Activities.next', privacyPolicy: null })
  })

  it('saves, shows and clears the contact profile and the sender address', async () => {
    await holder.db!.createAccount({
      email: 'help@mail.example',
      username: 'help',
      passwordHash: 'hash',
      domain: 'run.example',
      privateKey: 'private-help',
      publicKey: 'public-help'
    })
    const response = await patch('run.example', {
      contactProfile: '@Help@Run.Example',
      emailFromAddress: ' hello@run.example '
    })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      contactProfile: 'help@run.example',
      emailFromAddress: 'hello@run.example'
    })

    const cleared = await patch('run.example', {
      contactProfile: null,
      emailFromAddress: null
    })
    await expect(cleared.json()).resolves.toMatchObject({
      contactProfile: null,
      emailFromAddress: null
    })
  })

  it.each([
    [
      'a profile on another domain',
      { contactProfile: 'help@else.example' },
      'contactProfile'
    ],
    [
      'an unknown profile',
      { contactProfile: 'nobody@run.example' },
      'contactProfile'
    ],
    [
      'a malformed sender address',
      { emailFromAddress: 'hello' },
      'emailFromAddress'
    ]
  ])('refuses %s', async (_, body, field) => {
    const response = await patch('run.example', body)
    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toMatchObject({ field })
  })

  it('sells a plan on a domain, with a daily limit, and says what is missing', async () => {
    const response = await patch('run.example', {
      signupPlan: 'shared',
      signupDailyLimit: 20
    })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      signupPlan: 'shared',
      signupDailyLimit: 20,
      paidSignUpSetup: {
        ready: false,
        requirements: expect.arrayContaining([
          { key: 'secret-key', done: false }
        ])
      }
    })

    const cleared = await patch('run.example', {
      signupPlan: null,
      signupDailyLimit: null
    })
    await expect(cleared.json()).resolves.toMatchObject({
      signupPlan: null,
      signupDailyLimit: null,
      paidSignUpSetup: null
    })
  })

  it.each([
    ['the plan for an own domain', { signupPlan: 'domain' }, 'signupPlan'],
    ['no sign-ups a day', { signupDailyLimit: 0 }, 'signupDailyLimit'],
    ['part of a sign-up', { signupDailyLimit: 1.5 }, 'signupDailyLimit']
  ])('does not sell %s', async (_, body, field) => {
    const response = await patch('run.example', body)
    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toMatchObject({ field })
  })

  it('sells no plan on the primary, nor together with a status change', async () => {
    const primary = await patch('social.example', { signupPlan: 'shared' })
    expect(primary.status).toBe(422)
    await expect(primary.json()).resolves.toMatchObject({ code: 'primary' })
    const mixed = await patch('run.example', {
      status: 'on',
      signupPlan: 'shared'
    })
    expect(mixed.status).toBe(422)
  })

  it('clears a field with null', async () => {
    await patch('run.example', { description: 'Running together' })
    const response = await patch('run.example', { description: null })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      description: null
    })
  })

  it.each([
    { name: 'a blank name', body: { name: '   ' } },
    { name: 'a blank terms', body: { termsOfService: '' } },
    { name: 'a name that is too long', body: { name: 'x'.repeat(256) } },
    {
      name: 'a description that is too long',
      body: { description: 'x'.repeat(5001) }
    },
    { name: 'an invalid contact email', body: { contactEmail: 'not-email' } },
    {
      name: 'a privacy policy that is too long',
      body: { privacyPolicy: 'x'.repeat(100_001) }
    },
    {
      name: 'identity sent with status',
      body: { status: 'off', name: 'Run Club' }
    }
  ])('refuses $name with 422', async ({ body }) => {
    const response = await patch('run.example', body)
    expect(response.status).toBe(422)
  })

  it.each([
    {
      name: 'a malformed contact email',
      body: { contactEmail: 'hello@' },
      field: 'contactEmail',
      error: 'Enter a valid contact email address.'
    },
    {
      name: 'a name that is too long',
      body: { name: 'x'.repeat(ADMIN_DOMAIN_FIELD_LIMITS.name + 1) },
      field: 'name',
      error: `Name is too long (at most ${ADMIN_DOMAIN_FIELD_LIMITS.name} characters).`
    },
    {
      name: 'blank terms of service',
      body: { termsOfService: '   ' },
      field: 'termsOfService',
      error: 'Terms of service cannot be blank.'
    },
    {
      name: 'too many allowed emails',
      body: {
        allowedEmails: Array.from(
          { length: 1001 },
          (_, index) => `user${index}@run.example`
        )
      },
      field: 'allowedEmails',
      error: 'Allowed emails has too many addresses (at most 1000).'
    }
  ])(
    'names the field when it refuses $name',
    async ({ body, field, error }) => {
      const response = await patch('run.example', body)
      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error,
        code: 'invalid',
        field
      })
    }
  )

  it('sends the primary’s identity to Admin › Server settings', async () => {
    const response = await patch('social.example', { name: 'Social' })
    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      code: 'primary',
      error: PRIMARY_DOMAIN_IDENTITY_ERROR
    })
  })

  it('sends the primary’s sign-ups to Admin › Server settings', async () => {
    const response = await patch('social.example', { signupsOpen: false })
    expect(response.status).toBe(422)
    await expect(response.json()).resolves.toEqual({
      code: 'primary',
      error: 'The primary domain’s sign-ups are set in Admin › Server settings.'
    })
  })

  it('gives an env domain a row on its first identity save', async () => {
    const response = await patch('club.example', { name: 'Club' })
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      domain: 'club.example',
      source: 'env',
      status: 'on',
      name: 'Club'
    })
  })

  it('answers 404 for a domain it does not know', async () => {
    const response = await patch('nope.example', { name: 'Nope' })
    expect(response.status).toBe(404)
  })

  it('returns the primary’s detail with every override null', async () => {
    const response = await get('social.example')
    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      source: 'primary',
      description: null,
      contactEmail: null,
      termsOfService: null,
      privacyPolicy: null
    })
  })

  describe('Sign in from Bluesky apps', () => {
    it('saves the switch on, off, and back to the server configuration', async () => {
      for (const value of [true, false, null]) {
        const response = await patch('run.example', {
          blueskyClientSignIn: value
        })
        expect(response.status).toBe(200)
        await expect(response.json()).resolves.toMatchObject({
          blueskyClientSignIn: value
        })
        await expect((await get('run.example')).json()).resolves.toMatchObject({
          blueskyClientSignIn: value
        })
      }
    })

    it('saves the primary domain’s switch on its own row as a hosting-only patch', async () => {
      const response = await patch('social.example', {
        blueskyClientSignIn: true
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        domain: 'social.example',
        source: 'primary',
        blueskyClientSignIn: true
      })
    })

    it('still refuses a primary patch that mixes in other settings', async () => {
      const response = await patch('social.example', {
        blueskyClientSignIn: true,
        name: 'Social'
      })
      expect(response.status).not.toBe(200)
    })

    // A hosted repo on the domain with one app password and one app session.
    const signedInRepo = async (did: string, domain = 'run.example') => {
      const db = holder.db!
      await db.createPdsRepo({
        did,
        actorId: `https://${domain}/users/${did.slice(8)}`,
        domain,
        signingKey: 'v1:key',
        signingKeyDid: 'did:key:zQ3shkey',
        status: 'active'
      })
      const appPassword = await db.createPdsAppPassword({
        id: `ap-${did.slice(8)}`,
        did,
        name: 'Phone',
        prefix: 'abcd',
        passwordHash: 'hash',
        privileged: false
      })
      const session = await db.createPdsSession({
        id: `s-${did.slice(8)}`,
        did,
        appPasswordId: appPassword.id,
        currentRefreshJti: `jti-${did.slice(8)}`,
        expiresAt: Date.now() + 60_000
      })
      return { appPassword, session }
    }

    it('ends every app session on the domain when a save turns app sign-in off, keeping app passwords', async () => {
      const db = holder.db!
      const here = await signedInRepo('did:plc:signedinhere')
      await db.createServedDomain({ domain: 'other.example', status: 'on' })
      const there = await signedInRepo('did:plc:signedinthere', 'other.example')

      // Off to on, and an unrelated save, end nothing.
      expect(
        (await patch('run.example', { blueskyClientSignIn: true })).status
      ).toBe(200)
      expect((await patch('run.example', { name: 'Run Club' })).status).toBe(
        200
      )
      expect(await db.getPdsSession({ id: here.session.id })).not.toBeNull()

      // On to off (here: back to the environment's default, off).
      expect(
        (await patch('run.example', { blueskyClientSignIn: null })).status
      ).toBe(200)
      expect(await db.getPdsSession({ id: here.session.id })).toBeNull()
      expect(
        await db.getPdsAppPassword({
          did: 'did:plc:signedinhere',
          id: here.appPassword.id
        })
      ).not.toBeNull()
      // Another domain's sessions stay.
      expect(await db.getPdsSession({ id: there.session.id })).not.toBeNull()
    })

    it('ends the sessions when an env domain’s first save turns its environment switch off', async () => {
      const original = process.env.ACTIVITIES_BLUESKY_PDS
      process.env.ACTIVITIES_BLUESKY_PDS = JSON.stringify({
        'club.example': {
          enabled: true,
          hostname: 'pds.club.example',
          clientSignIn: true
        }
      })
      try {
        const club = await signedInRepo('did:plc:clubmember', 'club.example')
        const response = await patch('club.example', {
          blueskyClientSignIn: false
        })
        expect(response.status).toBe(200)
        expect(
          await holder.db!.getPdsSession({ id: club.session.id })
        ).toBeNull()
      } finally {
        if (original === undefined) delete process.env.ACTIVITIES_BLUESKY_PDS
        else process.env.ACTIVITIES_BLUESKY_PDS = original
      }
    })

    it('refuses a value that is not a boolean or null', async () => {
      const response = await patch('run.example', {
        blueskyClientSignIn: 'yes'
      })
      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toMatchObject({
        code: 'invalid',
        field: 'blueskyClientSignIn'
      })
    })

    it('is not mixed into a status change', async () => {
      const response = await patch('run.example', {
        status: 'off',
        blueskyClientSignIn: true
      })
      expect(response.status).toBe(422)
    })
  })

  describe('Bluesky hosting', () => {
    it('saves a listed policy with normalised emails and profiles', async () => {
      const response = await patch('run.example', {
        blueskyHostingPolicy: 'listed',
        blueskyHostingAllowEmails: [' Alice@Run.Example '],
        blueskyHostingAllowActors: ['@Bob@Run.Example']
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        domain: 'run.example',
        blueskyHostingPolicy: 'listed',
        blueskyHostingAllowEmails: ['alice@run.example'],
        blueskyHostingAllowActors: ['bob@run.example']
      })
      await expect((await get('run.example')).json()).resolves.toMatchObject({
        blueskyHostingPolicy: 'listed',
        blueskyHostingAllowActors: ['bob@run.example']
      })
    })

    it('refuses "listed" without both lists, so old lists never come back unseen', async () => {
      const response = await patch('run.example', {
        blueskyHostingPolicy: 'listed'
      })
      expect(response.status).toBe(422)
    })

    it('saves "everyone" and clears back to the server configuration with null', async () => {
      await patch('run.example', { blueskyHostingPolicy: 'everyone' })
      await expect((await get('run.example')).json()).resolves.toMatchObject({
        blueskyHostingPolicy: 'everyone'
      })

      const response = await patch('run.example', {
        blueskyHostingPolicy: null
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        blueskyHostingPolicy: null
      })
    })

    it('saves the primary domain’s hosting setting on its own row', async () => {
      const response = await patch('social.example', {
        blueskyHostingPolicy: 'everyone'
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        domain: 'social.example',
        source: 'primary',
        blueskyHostingPolicy: 'everyone'
      })
    })

    it('gives an env domain a row on its first hosting save', async () => {
      const response = await patch('club.example', {
        blueskyHostingPolicy: 'nobody'
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        domain: 'club.example',
        source: 'env',
        blueskyHostingPolicy: 'nobody'
      })
    })

    it.each([
      {
        name: 'an unknown policy',
        body: { blueskyHostingPolicy: 'some' },
        field: 'blueskyHostingPolicy'
      },
      {
        name: 'a profile without a domain',
        body: {
          blueskyHostingPolicy: 'listed',
          blueskyHostingAllowActors: ['bob']
        },
        field: 'blueskyHostingAllowActors'
      }
    ])('refuses $name with 422', async ({ body, field }) => {
      const response = await patch('run.example', body)
      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toMatchObject({
        code: 'invalid',
        field
      })
    })

    describe('bare handle holder', () => {
      // A database whose raw handle can set an account's role.
      let raw: ReturnType<typeof getTestSQLDatabaseWithInstance>
      beforeEach(async () => {
        await holder.db?.destroy()
        raw = getTestSQLDatabaseWithInstance()
        holder.db = raw.database
        await holder.db.migrate()
        await holder.db.createServedDomain({
          domain: 'run.example',
          status: 'on'
        })
      })

      const createProfile = async (
        username: string,
        domain: string,
        role: 'admin' | null
      ) => {
        const accountId = await holder.db!.createAccount({
          email: `${username}-${crypto.randomUUID()}@mail.example`,
          username,
          passwordHash: 'hash',
          domain,
          privateKey: `private-${username}`,
          publicKey: `public-${username}`
        })
        if (role) {
          await raw.db
            .updateTable('accounts')
            .set({ role })
            .where('id', '=', accountId)
            .execute()
        }
        return (await holder.db!.getActorsForAccount({ accountId }))[0].id
      }

      it('names an admin’s profile on another domain, shows it, and clears it with null', async () => {
        const actorId = await createProfile('holder', 'club.example', 'admin')

        const response = await patch('social.example', {
          blueskyBareHandleHolder: '@Holder@Club.Example'
        })
        expect(response.status).toBe(200)
        await expect(response.json()).resolves.toMatchObject({
          domain: 'social.example',
          blueskyBareHandleHolder: 'holder@club.example'
        })
        expect(
          (await holder.db!.getServedDomain({ domain: 'social.example' }))
            ?.blueskyBareHandleActorId
        ).toBe(actorId)

        const cleared = await patch('social.example', {
          blueskyBareHandleHolder: null
        })
        expect(cleared.status).toBe(200)
        await expect(cleared.json()).resolves.toMatchObject({
          blueskyBareHandleHolder: null
        })
      })

      it('refuses a holder while another profile’s hosted account uses the domain as its handle', async () => {
        await createProfile('holder', 'club.example', 'admin')
        const otherId = await createProfile('runner', 'run.example', 'admin')
        await raw.db
          .insertInto('pds_repos')
          .values({
            did: 'did:plc:runnerholdsrun',
            actorId: otherId,
            domain: 'run.example',
            signingKey: 'enc',
            signingKeyDid: 'did:key:zRunner',
            status: 'active',
            handle: 'run.example'
          })
          .execute()

        const response = await patch('run.example', {
          blueskyBareHandleHolder: 'holder@club.example'
        })
        expect(response.status).toBe(409)
        await expect(response.json()).resolves.toMatchObject({
          code: 'holder-blocked',
          field: 'blueskyBareHandleHolder',
          error: expect.stringContaining('runner@run.example')
        })
        expect(
          (await holder.db!.getServedDomain({ domain: 'run.example' }))
            ?.blueskyBareHandleActorId
        ).toBeNull()
      })

      // The new ownership shape: the Bluesky actor of the DID owns the repo;
      // its merged profile is the one that holds the domain and is named.
      it('reads a merged hosted account’s profile as the one using the domain', async () => {
        await createProfile('holder', 'club.example', 'admin')
        const runnerId = await createProfile('runner', 'run.example', 'admin')
        await raw.db
          .insertInto('pds_repos')
          .values({
            did: 'did:plc:runnermergedrun',
            actorId: runnerId,
            domain: 'run.example',
            signingKey: 'enc',
            signingKeyDid: 'did:key:zRunner',
            status: 'active',
            handle: 'run.example'
          })
          .execute()
        await mergeHostedBlueskyOwnership(raw.database, raw.db, {
          apActorId: runnerId,
          did: 'did:plc:runnermergedrun'
        })

        const blocked = await patch('run.example', {
          blueskyBareHandleHolder: 'holder@club.example'
        })
        expect(blocked.status).toBe(409)
        await expect(blocked.json()).resolves.toMatchObject({
          code: 'holder-blocked',
          error: expect.stringContaining('runner@run.example')
        })

        const own = await patch('run.example', {
          blueskyBareHandleHolder: 'runner@run.example'
        })
        expect(own.status).toBe(200)
      })

      it.each([
        {
          name: 'a profile that is not an admin’s',
          handle: 'plain@club.example'
        },
        {
          name: 'a profile that does not exist',
          handle: 'nobody@club.example'
        },
        {
          name: 'an admin’s profile on a domain this server does not serve',
          handle: 'stray@gone.example'
        }
      ])('refuses $name with 422', async ({ handle }) => {
        await createProfile('plain', 'club.example', null)
        await createProfile('stray', 'gone.example', 'admin')
        const response = await patch('run.example', {
          blueskyBareHandleHolder: handle
        })
        expect(response.status).toBe(422)
        await expect(response.json()).resolves.toMatchObject({
          code: 'invalid',
          field: 'blueskyBareHandleHolder'
        })
      })
    })

    it('names the profile format when it refuses one', async () => {
      const response = await patch('run.example', {
        blueskyHostingPolicy: 'listed',
        blueskyHostingAllowActors: ['bob']
      })
      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        error: 'Enter a profile as username@domain.',
        code: 'invalid',
        field: 'blueskyHostingAllowActors'
      })
    })

    it('is not mixed into a status change', async () => {
      const response = await patch('run.example', {
        status: 'off',
        blueskyHostingPolicy: 'everyone'
      })
      expect(response.status).toBe(422)
    })
  })

  describe('disabled features', () => {
    it('collapses repeated values instead of answering 422', async () => {
      const response = await patch('run.example', {
        disabledFeatures: ['messages', 'messages', 'messages', 'messages']
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        disabledFeatures: ['messages']
      })
      await patch('run.example', { disabledFeatures: [] })
    })

    it('reads as none and saves the list a domain turns off', async () => {
      await expect((await get('run.example')).json()).resolves.toMatchObject({
        disabledFeatures: []
      })

      const response = await patch('run.example', {
        disabledFeatures: ['messages', 'fitness', 'messages']
      })
      expect(response.status).toBe(200)
      // Deduplicated, in the registry's order.
      await expect(response.json()).resolves.toMatchObject({
        domain: 'run.example',
        disabledFeatures: ['fitness', 'messages']
      })
      await expect((await get('run.example')).json()).resolves.toMatchObject({
        disabledFeatures: ['fitness', 'messages']
      })
    })

    it('leaves the list alone when other fields are saved, and clears it with [] or null', async () => {
      await patch('run.example', { disabledFeatures: ['explore'] })
      await expect(
        (await patch('run.example', { name: 'Run Club' })).json()
      ).resolves.toMatchObject({ disabledFeatures: ['explore'] })

      await expect(
        (await patch('run.example', { disabledFeatures: [] })).json()
      ).resolves.toMatchObject({ disabledFeatures: [] })
      await patch('run.example', { disabledFeatures: ['explore'] })
      await expect(
        (await patch('run.example', { disabledFeatures: null })).json()
      ).resolves.toMatchObject({ disabledFeatures: [] })
    })

    it('applies to visitors of that domain at once, through the identity cache', async () => {
      const database = holder.db as Database
      await expect(
        resolveDomainIdentity(database, 'run.example')
      ).resolves.toMatchObject({ disabledFeatures: [] })

      await patch('run.example', { disabledFeatures: ['messages'] })

      await expect(
        resolveDomainIdentity(database, 'run.example')
      ).resolves.toMatchObject({ disabledFeatures: ['messages'] })
      // Another domain is not touched.
      await expect(
        resolveDomainIdentity(database, 'club.example')
      ).resolves.toMatchObject({ disabledFeatures: [] })
    })

    it('gives an env domain a row on its first save', async () => {
      const response = await patch('club.example', {
        disabledFeatures: ['fitness']
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        domain: 'club.example',
        source: 'env',
        disabledFeatures: ['fitness']
      })
    })

    it('refuses the primary domain, which has no features of its own', async () => {
      const response = await patch('social.example', {
        disabledFeatures: ['fitness']
      })
      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toEqual({
        code: 'primary',
        error: PRIMARY_DOMAIN_FEATURES_ERROR
      })
      await expect((await get('social.example')).json()).resolves.toMatchObject(
        { disabledFeatures: [] }
      )
    })

    it.each([
      { description: 'an unknown feature', value: ['fitness', 'gallery'] },
      { description: 'a string', value: 'fitness' }
    ])('refuses $description', async ({ value }) => {
      const response = await patch('run.example', { disabledFeatures: value })
      expect(response.status).toBe(422)
      await expect(response.json()).resolves.toMatchObject({
        code: 'invalid',
        field: 'disabledFeatures'
      })
    })

    it('is not mixed into a status change', async () => {
      const response = await patch('run.example', {
        status: 'off',
        disabledFeatures: ['fitness']
      })
      expect(response.status).toBe(422)
    })
  })

  // A rename keeps the actor id, so an actor renamed away from the domain
  // still blocks it, and one renamed onto it blocks it too.
  describe('has-profiles refusal with a renamed actor', () => {
    const createActorOnDomain = async (username: string, domain: string) => {
      const accountId = await holder.db!.createAccount({
        email: `${username}-${crypto.randomUUID()}@mail.example`,
        username,
        passwordHash: 'hash',
        domain,
        privateKey: `private-${username}`,
        publicKey: `public-${username}`
      })
      const actors = await holder.db!.getActorsForAccount({ accountId })
      return actors[0].id
    }

    it('answers 409 with the blocking actors for a status change', async () => {
      const actorId = await createActorOnDomain('mover', 'run.example')
      await holder.db!.recordActorHandleRename({
        actorId,
        username: 'moved',
        domain: 'new.example',
        now: new Date('2026-01-01T00:00:00.000Z'),
        cooldownMs: 30 * 24 * 60 * 60 * 1000
      })

      const response = await patch('run.example', { status: 'off' })
      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toEqual({
        error: 'Profiles still use this domain, so it cannot be turned off.',
        code: 'has-profiles',
        actors: [{ id: actorId, acct: 'moved@new.example' }]
      })
      // The domain row is untouched.
      expect(
        (await holder.db!.getServedDomain({ domain: 'run.example' }))?.status
      ).toBe('on')
    })

    it('answers 409 with the blocking actors for a removal', async () => {
      // Off first: the actor created below would refuse the turn-off itself.
      await patch('run.example', { status: 'off' })
      const actorId = await createActorOnDomain('stayer', 'run.example')

      const response = await del('run.example')
      expect(response.status).toBe(409)
      await expect(response.json()).resolves.toEqual({
        error: 'Profiles still use this domain, so it can only be turned off.',
        code: 'has-profiles',
        actors: [{ id: actorId, acct: 'stayer@run.example' }]
      })
      await expect(
        holder.db!.getServedDomain({ domain: 'run.example' })
      ).resolves.toMatchObject({ domain: 'run.example' })
    })

    it('turns a domain with no local actors off', async () => {
      const response = await patch('run.example', { status: 'off' })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({ status: 'off' })
    })
  })
})
