import { createTestDatabase } from '@/lib/database/testing/createTestDatabase'
import { seedDatabase } from '@/lib/stub/database'

describe('account import queries', () => {
  const testDb = createTestDatabase()
  const { database } = testDb
  let accountId: string
  let otherAccountId: string
  beforeAll(async () => {
    await testDb.prepare()
    await database.migrate()
    await seedDatabase(database)
    accountId = (await database.getActorFromEmail({
      email: 'test1@llun.test'
    }))!.account!.id
    otherAccountId = (await database.getActorFromEmail({
      email: 'test2@llun.test'
    }))!.account!.id
  })

  it('creates a queued import and reads it back', async () => {
    const created = await database.createAccountImport({
      id: 'import-1',
      accountId,
      actorId: 'actor-1',
      options: '{"likes":false}'
    })
    expect(created).toMatchObject({
      id: 'import-1',
      accountId,
      actorId: 'actor-1',
      status: 'queued',
      options: '{"likes":false}',
      kind: null,
      progress: null,
      phase: null,
      cursor: null,
      runToken: null,
      claimedUntil: null,
      lastErrorCode: null,
      uploadedBytes: 0
    })
    expect(created.createdAt).toBeGreaterThan(0)
    expect(
      await database.getAccountImport({ id: 'import-1', actorId: 'actor-1' })
    ).toMatchObject({ id: 'import-1' })
    // Another actor does not see it.
    expect(
      await database.getAccountImport({ id: 'import-1', actorId: 'actor-2' })
    ).toBeNull()
  })

  it('allows only one active import per actor and lists them newest first', async () => {
    await expect(
      database.createAccountImport({
        id: 'import-2',
        accountId,
        actorId: 'actor-1',
        options: '{}'
      })
    ).rejects.toThrow()
    await database.updateAccountImport({
      id: 'import-1',
      status: 'cancelled'
    })
    const second = await database.createAccountImport({
      id: 'import-3',
      accountId,
      actorId: 'actor-1',
      options: '{}'
    })
    expect(second.status).toBe('queued')
    const imports = await database.listAccountImports({
      actorId: 'actor-1',
      limit: 10
    })
    expect(imports.map((row) => row.id)).toEqual(['import-3', 'import-1'])
    // A different actor is unaffected by actor-1's active import.
    const otherActorImport = await database.createAccountImport({
      id: 'import-other',
      accountId: otherAccountId,
      actorId: 'actor-2',
      options: '{}'
    })
    expect(otherActorImport.status).toBe('queued')
  })

  it('claims a run lease and refuses a second claim while it holds', async () => {
    const first = await database.claimAccountImportRun({
      id: 'import-3',
      runToken: 'token-a',
      leaseMs: 60_000
    })
    expect(first).toEqual({ claimed: true })

    const second = await database.claimAccountImportRun({
      id: 'import-3',
      runToken: 'token-b',
      leaseMs: 60_000
    })
    expect(second.claimed).toBe(false)

    // A lapsed lease may be taken by another run.
    await database.updateAccountImport({
      id: 'import-3',
      claimedUntil: Date.now() - 1000
    })
    const third = await database.claimAccountImportRun({
      id: 'import-3',
      runToken: 'token-b',
      leaseMs: 60_000
    })
    expect(third).toEqual({ claimed: true })
    await database.releaseAccountImportRun({
      id: 'import-3',
      runToken: 'token-b'
    })
    const released = await database.getAccountImport({
      id: 'import-3',
      actorId: 'actor-1'
    })
    expect(released?.runToken).toBeNull()
    expect(released?.claimedUntil).toBeNull()
  })

  it('renews a lease only for the run that holds it', async () => {
    await database.createAccountImport({
      id: 'import-lease',
      accountId,
      actorId: 'actor-lease',
      options: '{}'
    })
    expect(
      await database.renewAccountImportRun({
        id: 'import-lease',
        runToken: 'wrong',
        leaseMs: 60_000
      })
    ).toBe(false)
    expect(
      await database.renewAccountImportRun({
        id: 'import-lease',
        runToken: 'token-b',
        leaseMs: 60_000
      })
    ).toBe(false)
    await database.claimAccountImportRun({
      id: 'import-lease',
      runToken: 'token-a',
      leaseMs: 60_000
    })
    expect(
      await database.renewAccountImportRun({
        id: 'import-lease',
        runToken: 'token-a',
        leaseMs: 120_000
      })
    ).toBe(true)
  })

  it('upserts items and ignores duplicates on the unique key', async () => {
    await database.upsertAccountImportItems({
      importId: 'import-1',
      actorId: 'actor-1',
      items: [
        { kind: 'status', sourceId: 'source-1', position: 0 },
        { kind: 'status', sourceId: 'source-2', position: 1 }
      ]
    })
    // The same actor/kind/source pair again: ignored, not duplicated.
    await database.upsertAccountImportItems({
      importId: 'import-1',
      actorId: 'actor-1',
      items: [{ kind: 'status', sourceId: 'source-1', position: 0 }]
    })
    const items = await database.getAccountImportItems({
      importId: 'import-1',
      limit: 10
    })
    expect(items.map((item) => item.sourceId)).toEqual(['source-1', 'source-2'])
  })

  it('pages pending items by position and marks them', async () => {
    await database.createAccountImport({
      id: 'import-items',
      accountId,
      actorId: 'actor-items',
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: 'import-items',
      actorId: 'actor-1',
      items: [
        { kind: 'status', sourceId: 'a', position: 0 },
        { kind: 'status', sourceId: 'b', position: 1 }
      ]
    })
    expect(
      (
        await database.getAccountImportItems({
          importId: 'import-items',
          limit: 10
        })
      ).map((item) => item.sourceId)
    ).toEqual(['a', 'b'])
    expect(
      (
        await database.getAccountImportItems({
          importId: 'import-items',
          afterPosition: 0,
          limit: 10
        })
      ).map((item) => item.sourceId)
    ).toEqual(['b'])
    expect(
      await database.markAccountImportItem({
        id: (
          await database.getAccountImportItems({
            importId: 'import-items',
            limit: 1
          })
        )[0].id,
        state: 'done',
        targetId: 'status-1'
      })
    ).toBe(true)
  })

  it('resets retryable items back to pending for a list of reasons', async () => {
    await database.createAccountImport({
      id: 'import-retry',
      accountId,
      actorId: 'actor-retry',
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: 'import-retry',
      actorId: 'actor-1',
      items: [
        { kind: 'status', sourceId: 'r1', position: 0, data: '{"v":1}' },
        { kind: 'status', sourceId: 'r2', position: 1, data: '{"v":2}' }
      ]
    })
    await database.markAccountImportItem({
      id: (
        await database.getAccountImportItems({
          importId: 'import-retry',
          limit: 1
        })
      )[0].id,
      state: 'failed',
      reason: 'transient',
      retryable: true
    })
    expect(
      await database.resetRetryableAccountImportItems({
        importId: 'import-retry',
        reasons: ['transient']
      })
    ).toBe(1)
    expect(
      await database.resetRetryableAccountImportItems({
        importId: 'import-retry',
        reasons: ['transient']
      })
    ).toBe(0)
    expect(
      (
        await database.getAccountImportItems({
          importId: 'import-retry',
          limit: 10
        })
      )[0].data
    ).toBe('{"v":1}')
  })

  it('deletes every import of an actor', async () => {
    await database.deleteAccountImportsForActor({ actorId: 'actor-1' })
    expect(
      await database.listAccountImports({ actorId: 'actor-1', limit: 10 })
    ).toEqual([])
    expect(
      await database.countAccountImportStartsSince({ accountId, since: 0 })
    ).toBe(0)
  })

  // Each start-count test gets its own account: the limit is per account now,
  // so rows another test left under the shared seed account would count too.
  const createStartsAccount = async (name: string) =>
    database.createAccount({
      email: `import-starts-${name}@test.social`,
      username: `import-starts-${name}`,
      domain: 'test.social',
      passwordHash: 'hash',
      privateKey: `privateKey-starts-${name}`,
      publicKey: `publicKey-starts-${name}`
    })

  it('counts starts since a point in time', async () => {
    const startsAccountId = await createStartsAccount('since')
    const started = await database.createAccountImport({
      id: 'import-count',
      accountId: startsAccountId,
      actorId: 'actor-count',
      options: '{}'
    })
    await testDb.db
      .updateTable('account_imports')
      .set({ startedAt: new Date() })
      .where('id', '=', started.id)
      .execute()
    expect(
      await database.countAccountImportStartsSince({
        accountId: startsAccountId,
        since: 0
      })
    ).toBe(1)
  })

  it('counts starts per account across all of its actors', async () => {
    const startsAccountId = await createStartsAccount('across')
    const otherStartsAccountId = await createStartsAccount('across-other')
    const since = Date.now() - 60_000
    const starts = [
      ['import-account-a', 'actor-account-a'],
      ['import-account-b', 'actor-account-b'],
      ['import-account-c', 'actor-account-c']
    ] as const
    for (const [id, actorId] of starts) {
      await database.createAccountImport({
        id,
        accountId: startsAccountId,
        actorId,
        options: '{}'
      })
      await testDb.db
        .updateTable('account_imports')
        .set({ startedAt: new Date(since + 10_000) })
        .where('id', '=', id)
        .execute()
    }
    // Another account's starts do not count against this one.
    const other = await database.createAccountImport({
      id: 'import-account-other',
      accountId: otherStartsAccountId,
      actorId: 'actor-account-other',
      options: '{}'
    })
    await testDb.db
      .updateTable('account_imports')
      .set({ startedAt: new Date(since + 10_000) })
      .where('id', '=', other.id)
      .execute()

    expect(
      await database.countAccountImportStartsSince({
        accountId: startsAccountId,
        since
      })
    ).toBe(3)
    expect(
      await database.getOldestAccountImportStartSince({
        accountId: startsAccountId,
        since
      })
    ).toBe(since + 10_000)
    expect(
      await database.countAccountImportStartsSince({
        accountId: otherStartsAccountId,
        since
      })
    ).toBe(1)
  })

  it('counts starts by startedAt and ignores recent uploads that never started', async () => {
    const startsAccountId = await createStartsAccount('unstarted')
    const now = Date.now()
    const since = now - 24 * 60 * 60 * 1000
    await database.createAccountImport({
      id: 'import-unstarted-count',
      accountId: startsAccountId,
      actorId: 'actor-unstarted-count',
      options: '{}'
    })
    const started = await database.createAccountImport({
      id: 'import-started-count',
      accountId: startsAccountId,
      actorId: 'actor-started-count',
      options: '{}'
    })
    await database.updateAccountImport({
      id: started.id,
      status: 'done'
    })
    await testDb.db
      .updateTable('account_imports')
      .set({
        createdAt: new Date(since - 1000),
        startedAt: new Date(since + 1000)
      })
      .where('id', '=', started.id)
      .execute()

    expect(
      await database.countAccountImportStartsSince({
        accountId: startsAccountId,
        since
      })
    ).toBe(1)
  })

  it('returns the oldest start in the window for retry timing', async () => {
    const startsAccountId = await createStartsAccount('oldest')
    const emptyAccountId = await createStartsAccount('oldest-empty')
    const now = Date.now()
    const since = now - 24 * 60 * 60 * 1000
    const accountImport = await database.createAccountImport({
      id: 'import-oldest-start',
      accountId: startsAccountId,
      actorId: 'actor-oldest-start',
      options: '{}'
    })
    await testDb.db
      .updateTable('account_imports')
      .set({ startedAt: new Date(since + 10_000) })
      .where('id', '=', accountImport.id)
      .execute()

    expect(
      await database.getOldestAccountImportStartSince({
        accountId: startsAccountId,
        since
      })
    ).toBe(since + 10_000)
    expect(
      await database.getOldestAccountImportStartSince({
        accountId: emptyAccountId,
        since
      })
    ).toBeNull()
  })

  it('counts all started imports without a scan cap', async () => {
    const startsAccountId = await createStartsAccount('many')
    const now = Date.now()
    const since = now - 24 * 60 * 60 * 1000
    const count = 1005
    const rows = Array.from({ length: count }, (_, index) => ({
      id: `import-start-count-${index}`,
      accountId: startsAccountId,
      actorId: 'actor-start-count-many',
      status: 'done',
      options: '{}',
      storageToken: `token-${index}`,
      createdAt: new Date(since - 1000),
      startedAt: new Date(since + 1000),
      updatedAt: new Date(since - 1000)
    }))
    for (let offset = 0; offset < rows.length; offset += 40) {
      await testDb.db
        .insertInto('account_imports')
        .values(rows.slice(offset, offset + 40))
        .execute()
    }

    expect(
      await database.countAccountImportStartsSince({
        accountId: startsAccountId,
        since
      })
    ).toBe(count)
  })

  it('selects queued imports past the expiry bound, not fresh or started ones', async () => {
    const now = Date.now()
    const before = now - 24 * 60 * 60 * 1000
    const expired = await database.createAccountImport({
      id: 'import-expired-queued',
      accountId,
      actorId: 'actor-expired-queued',
      options: '{}'
    })
    await testDb.db
      .updateTable('account_imports')
      .set({ createdAt: new Date(before - 1000) })
      .where('id', '=', expired.id)
      .execute()
    await database.createAccountImport({
      id: 'import-fresh-queued',
      accountId,
      actorId: 'actor-fresh-queued',
      options: '{}'
    })
    const startedOld = await database.createAccountImport({
      id: 'import-old-started',
      accountId,
      actorId: 'actor-old-started',
      options: '{}'
    })
    await database.updateAccountImport({ id: startedOld.id, status: 'running' })
    await testDb.db
      .updateTable('account_imports')
      .set({ createdAt: new Date(before - 1000) })
      .where('id', '=', startedOld.id)
      .execute()

    const found = await database.getExpiredQueuedAccountImports({
      before,
      limit: 100
    })
    expect(found.map((row) => row.id)).toEqual([expired.id])
    expect(
      await database.getExpiredQueuedAccountImports({
        before,
        afterId: expired.id,
        limit: 100
      })
    ).toEqual([])
  })

  it('selects stale running imports with expired leases across actors', async () => {
    const now = Date.now()
    const before = now - 60 * 60 * 1000
    const stale = await database.createAccountImport({
      id: 'import-stale-query',
      accountId,
      actorId: 'actor-stale-query',
      options: '{}'
    })
    await database.updateAccountImport({
      id: stale.id,
      status: 'running',
      claimedUntil: now - 1000
    })
    await testDb.db
      .updateTable('account_imports')
      .set({ updatedAt: new Date(before - 1000) })
      .where('id', '=', stale.id)
      .execute()

    const leased = await database.createAccountImport({
      id: 'import-live-lease-query',
      accountId,
      actorId: 'actor-live-lease-query',
      options: '{}'
    })
    await database.updateAccountImport({
      id: leased.id,
      status: 'running',
      claimedUntil: now + 60_000
    })
    await testDb.db
      .updateTable('account_imports')
      .set({ updatedAt: new Date(before - 1000) })
      .where('id', '=', leased.id)
      .execute()

    const fresh = await database.createAccountImport({
      id: 'import-fresh-query',
      accountId,
      actorId: 'actor-fresh-query',
      options: '{}'
    })
    await database.updateAccountImport({ id: fresh.id, status: 'running' })

    const found = await database.getStaleAccountImports({
      now,
      before,
      limit: 100
    })
    expect(found.map((row) => row.id)).toEqual([stale.id])
  })

  it('clears cataloged item data when an item becomes done, skipped, or permanently failed', async () => {
    const accountImport = await database.createAccountImport({
      id: 'import-clear-data',
      accountId,
      actorId: 'actor-clear-data',
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: accountImport.id,
      actorId: accountImport.actorId,
      items: [
        { kind: 'status', sourceId: 'done-data', position: 1 },
        { kind: 'status', sourceId: 'skipped-data', position: 2 },
        { kind: 'status', sourceId: 'failed-data', position: 3 }
      ]
    })
    const items = await database.getAccountImportItems({
      importId: accountImport.id,
      limit: 10
    })
    for (const item of items) {
      await testDb.db
        .updateTable('account_import_items')
        .set({ data: '{"raw":true}' })
        .where('id', '=', item.id)
        .execute()
      await database.markAccountImportItem({
        id: item.id,
        state:
          item.sourceId === 'done-data'
            ? 'done'
            : item.sourceId === 'skipped-data'
              ? 'skipped'
              : 'failed',
        ...(item.sourceId === 'failed-data' ? { reason: 'invalid' } : {})
      })
    }
    expect(
      await database.resetRetryableAccountImportItems({
        importId: accountImport.id,
        reasons: ['invalid']
      })
    ).toBe(0)

    expect(
      (
        await database.getAccountImportItems({
          importId: accountImport.id,
          limit: 10
        })
      ).map((item) => item.data)
    ).toEqual([null, null, null])
  })

  it.each(['done', 'cancelled', 'failed'] as const)(
    'clears all remaining item data when an import becomes %s',
    async (status) => {
      const accountImport = await database.createAccountImport({
        id: `import-terminal-${status}`,
        accountId,
        actorId: `actor-terminal-${status}`,
        options: '{}'
      })
      await database.upsertAccountImportItems({
        importId: accountImport.id,
        actorId: accountImport.actorId,
        items: [
          {
            kind: 'status',
            sourceId: `pending-${status}`,
            position: 1,
            data: '{"raw":"pending"}'
          },
          {
            kind: 'like',
            sourceId: `failed-${status}`,
            position: 2,
            data: '{"raw":"failed"}'
          }
        ]
      })
      const failedItem = (
        await database.getAccountImportItems({
          importId: accountImport.id,
          limit: 10
        })
      )[1]
      await database.markAccountImportItem({
        id: failedItem.id,
        state: 'failed',
        reason: 'transient',
        retryable: true
      })

      await database.updateAccountImport({ id: accountImport.id, status })

      expect(
        (
          await database.getAccountImportItems({
            importId: accountImport.id,
            limit: 10
          })
        ).map((item) => item.data)
      ).toEqual([null, null])
    }
  )

  it('reclaims pending and failed items while preserving terminal items', async () => {
    const previous = await database.createAccountImport({
      id: 'import-reclaim-previous',
      accountId,
      actorId: 'actor-reclaim',
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: previous.id,
      actorId: previous.actorId,
      items: [
        {
          kind: 'status',
          sourceId: 'pending-source',
          position: 1,
          data: '{"v":1}'
        },
        {
          kind: 'status',
          sourceId: 'failed-source',
          position: 2,
          data: '{"v":2}'
        },
        {
          kind: 'status',
          sourceId: 'done-source',
          position: 3,
          data: '{"v":3}'
        },
        {
          kind: 'status',
          sourceId: 'skipped-source',
          position: 4,
          data: '{"v":4}'
        }
      ]
    })
    const previousItems = await database.getAccountImportItems({
      importId: previous.id,
      limit: 10
    })
    for (const [sourceId, state] of [
      ['failed-source', 'failed'],
      ['done-source', 'done'],
      ['skipped-source', 'skipped']
    ] as const) {
      await database.markAccountImportItem({
        id: previousItems.find((item) => item.sourceId === sourceId)!.id,
        state,
        ...(state === 'failed' ? { retryable: true } : {}),
        reason: state === 'failed' ? 'transient' : undefined,
        targetId: state === 'done' ? 'target-done' : undefined
      })
    }
    const doneBefore = (
      await database.getAccountImportItems({
        importId: previous.id,
        limit: 10
      })
    ).find((item) => item.sourceId === 'done-source')
    const skippedBefore = (
      await database.getAccountImportItems({
        importId: previous.id,
        limit: 10
      })
    ).find((item) => item.sourceId === 'skipped-source')
    expect(doneBefore?.data).toBeNull()
    expect(skippedBefore?.data).toBeNull()

    await database.updateAccountImport({
      id: previous.id,
      status: 'cancelled'
    })
    const next = await database.createAccountImport({
      id: 'import-reclaim-next',
      accountId,
      actorId: previous.actorId,
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: next.id,
      actorId: next.actorId,
      items: [
        {
          kind: 'status',
          sourceId: 'pending-source',
          position: 11,
          data: '{"v":11}'
        },
        {
          kind: 'status',
          sourceId: 'failed-source',
          position: 12,
          data: '{"v":12}'
        },
        {
          kind: 'status',
          sourceId: 'done-source',
          position: 13,
          data: '{"v":13}'
        },
        {
          kind: 'status',
          sourceId: 'skipped-source',
          position: 14,
          data: '{"v":14}'
        }
      ]
    })

    const oldItems = await database.getAccountImportItems({
      importId: previous.id,
      limit: 10
    })
    expect(oldItems.map((item) => item.sourceId).sort()).toEqual([
      'done-source',
      'skipped-source'
    ])
    expect(
      oldItems.find((item) => item.sourceId === 'done-source')
    ).toMatchObject({
      state: 'done',
      position: 3,
      targetId: 'target-done',
      data: null
    })
    expect(
      oldItems.find((item) => item.sourceId === 'skipped-source')
    ).toMatchObject({
      state: 'skipped',
      position: 4,
      data: null
    })
    const newItems = await database.getAccountImportItems({
      importId: next.id,
      limit: 10
    })
    expect(newItems.map((item) => item.sourceId).sort()).toEqual([
      'failed-source',
      'pending-source'
    ])
    expect(newItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'pending-source',
          state: 'pending',
          position: 11,
          data: '{"v":11}',
          reason: null
        }),
        expect.objectContaining({
          sourceId: 'failed-source',
          state: 'pending',
          position: 12,
          data: '{"v":12}',
          reason: null,
          targetId: null
        })
      ])
    )
  })

  it('reclaims skipped items whose reason can change with import options', async () => {
    const previous = await database.createAccountImport({
      id: 'import-option-skips-previous',
      accountId,
      actorId: 'actor-option-skips',
      options: '{}'
    })
    const sources = [
      ['like', 'like-source', 'option_disabled'],
      ['status', 'reply-source', 'reply-to-other'],
      ['status', 'invalid-source', 'archive_item_invalid']
    ] as const
    await database.upsertAccountImportItems({
      importId: previous.id,
      actorId: previous.actorId,
      items: sources.map(([kind, sourceId], index) => ({
        kind,
        sourceId,
        position: index + 1,
        data: JSON.stringify({ sourceId })
      }))
    })
    const previousItems = await database.getAccountImportItems({
      importId: previous.id,
      limit: 10
    })
    for (const item of previousItems) {
      await database.markAccountImportItem({
        id: item.id,
        state: 'skipped',
        reason: sources.find(([, sourceId]) => sourceId === item.sourceId)![2]
      })
    }
    await database.updateAccountImport({ id: previous.id, status: 'cancelled' })

    const next = await database.createAccountImport({
      id: 'import-option-skips-next',
      accountId,
      actorId: previous.actorId,
      options: '{"likes":true,"repliesToOthers":"keep"}'
    })
    await database.upsertAccountImportItems({
      importId: next.id,
      actorId: next.actorId,
      items: sources.map(([kind, sourceId], index) => ({
        kind,
        sourceId,
        position: index + 11,
        data: JSON.stringify({ sourceId, retried: true })
      }))
    })

    const nextItems = await database.getAccountImportItems({
      importId: next.id,
      limit: 10
    })
    expect(nextItems.map((item) => item.sourceId).sort()).toEqual([
      'like-source',
      'reply-source'
    ])
    expect(nextItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'like-source',
          state: 'pending',
          data: '{"sourceId":"like-source","retried":true}',
          reason: null
        }),
        expect.objectContaining({
          sourceId: 'reply-source',
          state: 'pending',
          data: '{"sourceId":"reply-source","retried":true}',
          reason: null
        })
      ])
    )
    expect(
      (
        await database.getAccountImportItems({
          importId: previous.id,
          limit: 10
        })
      ).find((item) => item.sourceId === 'invalid-source')
    ).toMatchObject({ state: 'skipped', reason: 'archive_item_invalid' })
  })

  it('looks up done item targets across imports without selecting catalog data', async () => {
    const previous = await database.createAccountImport({
      id: 'import-item-references-previous',
      accountId,
      actorId: 'actor-item-references',
      options: '{}'
    })
    const targets = [
      ['status', 'source-parent', 'target-parent'],
      ['media', 'media/archive.png', 'target-media'],
      ['gallery-gear', 'camera-source', 'target-camera'],
      ['fitness-gear', 'bike-source', 'target-bike']
    ] as const
    await database.upsertAccountImportItems({
      importId: previous.id,
      actorId: previous.actorId,
      items: targets.map(([kind, sourceId], index) => ({
        kind,
        sourceId,
        position: index + 1,
        data: '{"raw":true}'
      }))
    })
    const previousItems = await database.getAccountImportItems({
      importId: previous.id,
      limit: 10
    })
    for (const [kind, sourceId, targetId] of targets) {
      const item = previousItems.find((row) => row.kind === kind)!
      expect(item.sourceId).toBe(sourceId)
      await database.markAccountImportItem({
        id: item.id,
        state: 'done',
        targetId
      })
    }
    await database.updateAccountImport({ id: previous.id, status: 'cancelled' })
    const current = await database.createAccountImport({
      id: 'import-item-references-current',
      accountId,
      actorId: previous.actorId,
      options: '{}'
    })

    const params = {
      actorId: current.actorId,
      kinds: ['status', 'media', 'gallery-gear', 'fitness-gear'],
      sourceIds: [...targets.map(([, sourceId]) => sourceId), 'missing-source']
    }
    const result = await database.getAccountImportItemReferences(params)
    const queries = await testDb.captureQueries(() =>
      database.getAccountImportItemReferences(params)
    )

    expect(result).toEqual(
      expect.arrayContaining(
        targets.map(([kind, sourceId, targetId]) => ({
          kind,
          sourceId,
          state: 'done',
          targetId
        }))
      )
    )
    expect(queries.some((query) => query.sql.includes('"data"'))).toBe(false)
    expect(
      queries.some(
        (query) =>
          query.sql.includes('"actorId"') && query.sql.includes('"sourceId"')
      )
    ).toBe(true)
  })

  it('counts items by outcome for one import in a single query', async () => {
    const outcome = await database.createAccountImport({
      id: 'import-outcome',
      accountId,
      actorId: 'actor-outcome',
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: outcome.id,
      actorId: outcome.actorId,
      items: [
        { kind: 'status', sourceId: 's1', position: 0 },
        { kind: 'status', sourceId: 's2', position: 1 },
        { kind: 'media', sourceId: 'm1', position: 2 },
        { kind: 'like', sourceId: 'l1', position: 3 },
        { kind: 'bookmark', sourceId: 'b1', position: 4 },
        { kind: 'bookmark', sourceId: 'b2', position: 5 },
        { kind: 'fitness-file', sourceId: 'f1', position: 6 },
        { kind: 'fitness-file', sourceId: 'f2', position: 7 },
        { kind: 'status', sourceId: 'p1', position: 8 }
      ]
    })
    // Another import's items must not leak into the report.
    const other = await database.createAccountImport({
      id: 'import-outcome-other',
      accountId,
      actorId: 'actor-outcome-other',
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: other.id,
      actorId: other.actorId,
      items: [
        { kind: 'status', sourceId: 'other-1', position: 0 },
        { kind: 'status', sourceId: 'other-2', position: 1 }
      ]
    })
    const otherItems = await database.getAccountImportItems({
      importId: other.id,
      limit: 10
    })
    for (const item of otherItems) {
      await database.markAccountImportItem({
        id: item.id,
        state: 'done',
        targetId: 'other-target'
      })
    }
    const items = await database.getAccountImportItems({
      importId: outcome.id,
      limit: 10
    })
    const bySource = (sourceId: string) =>
      items.find((item) => item.sourceId === sourceId)!
    await database.markAccountImportItem({
      id: bySource('s1').id,
      state: 'done',
      targetId: 't1'
    })
    await database.markAccountImportItem({
      id: bySource('s2').id,
      state: 'done',
      targetId: 't2'
    })
    // A done item that still carries the reason of a failed first attempt
    // counts once under its kind; the stale reason must not split it.
    await database.markAccountImportItem({
      id: bySource('m1').id,
      state: 'failed',
      reason: 'item_failed'
    })
    await database.markAccountImportItem({
      id: bySource('m1').id,
      state: 'done',
      targetId: 't3'
    })
    await database.markAccountImportItem({
      id: bySource('l1').id,
      state: 'skipped',
      reason: 'option_disabled'
    })
    await database.markAccountImportItem({
      id: bySource('b1').id,
      state: 'skipped',
      reason: 'media_too_large'
    })
    await database.markAccountImportItem({
      id: bySource('b2').id,
      state: 'skipped',
      reason: 'option_disabled'
    })
    await database.markAccountImportItem({
      id: bySource('f1').id,
      state: 'failed',
      reason: 'item_failed'
    })
    // A failed row without a reason counts under `unknown`.
    await database.markAccountImportItem({
      id: bySource('f2').id,
      state: 'failed'
    })
    // p1 stays pending: no outcome, so it is not counted anywhere.

    const queries = await testDb.captureQueries(() =>
      database.countAccountImportItemsByOutcome({ importId: outcome.id })
    )
    expect(queries).toHaveLength(1)

    expect(
      await database.countAccountImportItemsByOutcome({ importId: outcome.id })
    ).toEqual({
      done: { status: 2, media: 1 },
      skipped: { option_disabled: 2, media_too_large: 1 },
      failed: { item_failed: 1, unknown: 1 }
    })
    // The other import's done items are its own report, not this one's.
    expect(
      await database.countAccountImportItemsByOutcome({ importId: other.id })
    ).toEqual({
      done: { status: 2 },
      skipped: {},
      failed: {}
    })
  })

  it('knows which rows an account import made', async () => {
    await database.createAccountImport({
      id: 'import-targets',
      accountId,
      actorId: 'actor-targets',
      options: '{}'
    })
    await database.upsertAccountImportItems({
      importId: 'import-targets',
      actorId: 'actor-targets',
      items: [
        { kind: 'status', sourceId: 'made', position: 0 },
        { kind: 'status', sourceId: 'pending', position: 1 }
      ]
    })
    const [made] = await database.getAccountImportItems({
      importId: 'import-targets',
      limit: 1
    })
    await database.markAccountImportItem({
      id: made.id,
      state: 'done',
      targetId: 'status-made'
    })

    const check = (params: {
      actorId?: string
      kind?: string
      targetId: string
    }) =>
      database.isAccountImportTarget({
        actorId: params.actorId ?? 'actor-targets',
        kind: params.kind ?? 'status',
        targetId: params.targetId
      })
    expect(await check({ targetId: 'status-made' })).toBe(true)
    expect(await check({ targetId: 'status-other' })).toBe(false)
    expect(await check({ targetId: 'status-made', kind: 'fitness-file' })).toBe(
      false
    )
    expect(
      await check({ targetId: 'status-made', actorId: 'actor-other' })
    ).toBe(false)
  })
})
