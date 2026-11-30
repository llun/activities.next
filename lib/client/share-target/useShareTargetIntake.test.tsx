/**
 * @vitest-environment jsdom
 */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  markSharePurgePending,
  readSharePurgePending
} from './pendingSharePurge'
import {
  deleteStagedShare,
  peekStagedShare,
  stageShareFiles
} from './shareTargetDb'
import { useShareTargetIntake } from './useShareTargetIntake'

const replace = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace })
}))

const limits = {
  maxMediaFileSize: 10 * 1024 * 1024,
  maxFitnessFileSize: 50 * 1024 * 1024,
  maxMediaAttachments: 4,
  isMediaUploadEnabled: true
}

const file = (name: string, type: string) =>
  new File([new Uint8Array([1, 2, 3])], name, { type })

const setSearch = (search: string) => {
  window.history.replaceState(null, '', `/app${search}`)
}

describe('useShareTargetIntake', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory())
    replace.mockReset()
    localStorage.clear()
    setSearch('')
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  // Null, never the stored state: Next takes a state carrying its marker for
  // its own write and leaves the router on the address with the parameter.
  it('strips the share parameters with a null state', () => {
    window.history.replaceState(
      { __NA: true },
      '',
      '/app?shareUnavailable=1&keep=1#top'
    )
    const replaceState = vi.spyOn(window.history, 'replaceState')

    renderHook(() => useShareTargetIntake({ enabled: true, limits }))

    // The router takes its address from this write: the rest of it is kept.
    expect(replaceState).toHaveBeenCalledTimes(1)
    expect(replaceState).toHaveBeenCalledWith(null, '', '/app?keep=1#top')
  })

  it('does nothing without a share parameter', async () => {
    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await act(async () => {})
    expect(result.current).toMatchObject({
      seed: null,
      pending: null,
      notice: null,
      unavailable: false,
      expired: false
    })
  })

  // Any site can submit a share to this origin: nothing reaches the composer
  // (and so nothing uploads) until the reader confirms it.
  it('asks before using a share, then consumes it once on accept', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.pending).not.toBeNull())
    expect(result.current.seed).toBeNull()
    expect(result.current.pending!.summary).toBe('1 photo was shared')
    expect(result.current.pending!.media.map((f) => f.name)).toEqual([
      'photo.jpg'
    ])
    // Kept until the reader decides, so a reload asks again.
    expect(window.location.search).toBe(`?share=${id}`)
    expect(await peekStagedShare(id!)).not.toBeNull()

    await act(async () => {
      await result.current.accept()
    })

    expect(result.current.seed!.media.map((f) => f.name)).toEqual(['photo.jpg'])
    expect(result.current.seed!.fitnessFile).toBeUndefined()
    expect(result.current.pending).toBeNull()
    expect(window.location.search).toBe('')
    expect(await peekStagedShare(id!)).toBeNull()
  })

  // The manifest's title/text/url params let Android offer the app for a
  // plain link share: it is confirmed like files, then seeds the text.
  it('asks before using a shared link, then seeds it as text', async () => {
    const id = await stageShareFiles([], {
      title: 'A trail',
      url: 'https://example.com/trail'
    })
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.pending).not.toBeNull())
    // A link with only its page title is still a link share.
    expect(result.current.pending!.summary).toBe('A link was shared')
    expect(result.current.pending!.text).toBe(
      'A trail\nhttps://example.com/trail'
    )
    expect(result.current.seed).toBeNull()

    await act(async () => {
      await result.current.accept()
    })

    expect(result.current.seed).toEqual({
      media: [],
      fitnessFile: undefined,
      text: 'A trail\nhttps://example.com/trail'
    })
  })

  it('names a bare link share as a link', async () => {
    const id = await stageShareFiles([], { url: 'https://example.com/a' })
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.pending).not.toBeNull())
    expect(result.current.pending!.summary).toBe('A link was shared')
  })

  it('offers text only, for a text share', async () => {
    const id = await stageShareFiles([], { text: 'Felt strong today' })
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.pending).not.toBeNull())
    expect(result.current.pending!.text).toBe('Felt strong today')
    expect(result.current.pending!.media).toEqual([])
  })

  it('carries text alongside shared files', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')], {
      text: 'Summit',
      url: 'https://example.com/s'
    })
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.pending).not.toBeNull())
    expect(result.current.pending!.summary).toBe(
      '1 photo and some text were shared'
    )
    await act(async () => {
      await result.current.accept()
    })
    expect(result.current.seed!.media.map((f) => f.name)).toEqual(['photo.jpg'])
    expect(result.current.seed!.text).toBe('Summit\nhttps://example.com/s')
  })

  // StagedShare.skipped: files the worker refused (over 20, or the budget).
  it('names the files the worker could not keep', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')], {
      skipped: 3
    })
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.pending).not.toBeNull())
    expect(result.current.notice).toContain('3 files were past the share limit')
  })

  // A sign-out on this device could not clear the staged shares: the next
  // visit to the old `?share=` URL (from history) must read none of them.
  it("purges a failed sign-out's shares before reading, and reads nothing", async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    await markSharePurgePending(Date.now())
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.expired).toBe(true))
    expect(result.current.pending).toBeNull()
    expect(await peekStagedShare(id!)).toBeNull()
    expect(await readSharePurgePending()).toBe('none')
  })

  // A stale tab: the card was open when a sign-out elsewhere failed its
  // clear. Add to post must not hand the previous account's files over.
  it('seeds nothing when a purge is marked after the card opened', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    setSearch(`?share=${id}`)
    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )
    await waitFor(() => expect(result.current.pending).not.toBeNull())

    await markSharePurgePending(Date.now() + 1)
    await act(async () => {
      await result.current.accept()
    })

    expect(result.current.seed).toBeNull()
    expect(result.current.expired).toBe(true)
    expect(await peekStagedShare(id!)).toBeNull()
  })

  it('reads nothing when the purge marker cannot be read', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    setSearch(`?share=${id}`)
    vi.stubGlobal('caches', {
      open: async () => ({
        keys: async () => {
          throw new Error('keys rejected')
        }
      })
    })

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.expired).toBe(true))
    expect(result.current.pending).toBeNull()
    expect(await peekStagedShare(id!)).not.toBeNull()
  })

  it('reads nothing while a pending purge cannot run', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    await markSharePurgePending(Date.now())
    setSearch(`?share=${id}`)
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request: { onerror?: () => void; error: Error } = {
          error: new Error('broken')
        }
        setTimeout(() => request.onerror?.(), 0)
        return request
      }
    })

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.expired).toBe(true))
    expect(result.current.pending).toBeNull()
    expect(await readSharePurgePending()).not.toBe('none')
  })

  it('asks again after a reload until the reader decides', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    setSearch(`?share=${id}`)

    const first = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )
    await waitFor(() => expect(first.result.current.pending).not.toBeNull())
    first.unmount()

    const second = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )
    await waitFor(() => expect(second.result.current.pending).not.toBeNull())
    expect(second.result.current.pending!.id).toBe(id)
  })

  it('deletes a discarded share without seeding the composer', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )
    await waitFor(() => expect(result.current.pending).not.toBeNull())

    await act(async () => {
      await result.current.discard()
    })

    expect(result.current.seed).toBeNull()
    expect(result.current.pending).toBeNull()
    expect(window.location.search).toBe('')
    expect(await peekStagedShare(id!)).toBeNull()
  })

  it('offers one workout for the composer', async () => {
    const id = await stageShareFiles([
      file('run.fit', 'application/vnd.ant.fit')
    ])
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.pending).not.toBeNull())
    expect(result.current.pending!.summary).toBe('1 workout was shared')
    await act(async () => {
      await result.current.accept()
    })
    expect(result.current.seed!.fitnessFile?.name).toBe('run.fit')
    expect(result.current.seed!.media).toEqual([])
  })

  it('hands two workouts to the import page without consuming them', async () => {
    const id = await stageShareFiles([
      file('run.fit', 'application/vnd.ant.fit'),
      file('ride.gpx', 'application/gpx+xml')
    ])
    setSearch(`?share=${id}`)

    renderHook(() => useShareTargetIntake({ enabled: true, limits }))

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith(
        `/fitness/files?share=${encodeURIComponent(id!)}`
      )
    )
    expect(window.location.search).toBe('')
  })

  it('reports a share that could not be staged', async () => {
    setSearch('?shareUnavailable=1')

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.unavailable).toBe(true))
    expect(window.location.search).toBe('')
  })

  it('reports an expired or missing share as expired, not unavailable', async () => {
    setSearch('?share=missing')

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.expired).toBe(true))
    expect(result.current.unavailable).toBe(false)
  })

  // The record can expire or be evicted while the prompt is on screen.
  it('reports a share gone by the time Add to post is pressed as expired', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    setSearch(`?share=${id}`)
    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )
    await waitFor(() => expect(result.current.pending).not.toBeNull())
    await deleteStagedShare(id!)

    await act(async () => {
      await result.current.accept()
    })

    expect(result.current.expired).toBe(true)
    expect(result.current.unavailable).toBe(false)
    expect(result.current.seed).toBeNull()
  })

  it('reports skipped files', async () => {
    const id = await stageShareFiles([
      file('photo.heic', 'image/heic'),
      file('photo.jpg', 'image/jpeg')
    ])
    setSearch(`?share=${id}`)

    const { result } = renderHook(() =>
      useShareTargetIntake({ enabled: true, limits })
    )

    await waitFor(() => expect(result.current.pending).not.toBeNull())
    expect(result.current.notice).toContain('1 shared file was skipped')
  })

  it('waits until it is enabled', async () => {
    const id = await stageShareFiles([file('photo.jpg', 'image/jpeg')])
    setSearch(`?share=${id}`)

    const { result, rerender } = renderHook(
      ({ enabled }) => useShareTargetIntake({ enabled, limits }),
      { initialProps: { enabled: false } }
    )

    await act(async () => {})
    expect(result.current.pending).toBeNull()
    expect(window.location.search).toBe(`?share=${id}`)

    rerender({ enabled: true })
    await waitFor(() => expect(result.current.pending).not.toBeNull())
  })
})
