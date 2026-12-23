import crypto from 'crypto'
import { z } from 'zod'

import { getContentChecksConfig } from '@/lib/config/contentChecks'

import { requestCheck } from './requestCheck'
import { ContentCheckUnavailableError } from './verdict'

const TIMEOUT_MS = 10_000

export type FileHashes = { md5: string; sha1: string; sha256: string }
/** At least one of them: all that is known of a file that is not here yet. */
export type KnownHashes = Partial<FileHashes>

/** Reads the file in pieces: a video is not held in memory. */
export const hashFile = async (
  file: Blob | Uint8Array | AsyncIterable<Uint8Array>
): Promise<FileHashes> => {
  const hashes = {
    md5: crypto.createHash('md5'),
    sha1: crypto.createHash('sha1'),
    sha256: crypto.createHash('sha256')
  }
  const chunks =
    file instanceof Uint8Array
      ? [file]
      : file instanceof Blob
        ? (file.stream() as unknown as AsyncIterable<Uint8Array>)
        : file
  for await (const chunk of chunks) {
    for (const hash of Object.values(hashes)) hash.update(chunk)
  }
  return {
    md5: hashes.md5.digest('hex'),
    sha1: hashes.sha1.digest('hex'),
    sha256: hashes.sha256.digest('hex')
  }
}

const Answer = z.object({ matches: z.array(z.boolean()) })

/**
 * The hashes that a list of known illegal files (child sexual abuse material)
 * has. Only the hashes leave the server, never the files.
 *
 * @throws ContentCheckUnavailableError
 */
export const findKnownFiles = async (
  hashes: KnownHashes[]
): Promise<KnownHashes[]> => {
  if (hashes.length === 0) return []
  const { hash: config } = getContentChecksConfig()
  if (!config) {
    throw new ContentCheckUnavailableError('The file check is not configured')
  }
  const { matches } = await requestCheck({
    name: 'file',
    endpoint: config.endpoint,
    apiKey: config.apiKey,
    body: { hashes },
    schema: Answer,
    timeoutMs: TIMEOUT_MS
  })
  if (matches.length !== hashes.length) {
    throw new ContentCheckUnavailableError(
      'The file check did not answer for every file'
    )
  }
  return hashes.filter((_, index) => matches[index])
}
