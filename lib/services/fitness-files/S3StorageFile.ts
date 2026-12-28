import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3Client
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import crypto from 'crypto'
import { format } from 'date-fns/format'
import { Readable } from 'stream'
import type { ReadableStream as WebReadableStream } from 'stream/web'

import {
  DEFAULT_FITNESS_MAX_FILE_SIZE,
  FitnessStorageS3Config
} from '@/lib/config/fitnessStorage'
import { Database } from '@/lib/database/types'
import { sanitizeStoredFileName } from '@/lib/services/medias/fileName'
import { checkQuotaAvailable } from '@/lib/services/medias/quota'
import { PRESIGNED_UPLOAD_SIGNED_HEADERS } from '@/lib/services/storage/presignedUpload'
import { createStorageS3Client } from '@/lib/services/storage/s3Client'
import { watchPresignedUpload } from '@/lib/services/storage/unusedUploads'
import { FitnessFile } from '@/lib/types/database/fitnessFile'
import { Actor } from '@/lib/types/domain/actor'
import { logger } from '@/lib/utils/logger'
import {
  assertByteLengthWithinLimit,
  readUnknownBodyToBufferWithLimit
} from '@/lib/utils/streamLimit'

import { QuotaExceededError } from './errors'
import {
  FitnessFileUploadSchema,
  FitnessStorage,
  FitnessStorageGetFileOutput,
  FitnessStorageSaveFileOutput,
  PresignedFitnessUrlOutput,
  getFitnessFileType
} from './types'

// An hour: the ZIP of a Strava archive can be very large.
const PRESIGNED_UPLOAD_TTL_SECONDS = 60 * 60

const normalizeContentType = (contentType?: string) =>
  contentType?.split(';')[0]?.trim().toLowerCase() ?? ''

const isS3NotFoundError = (error: unknown) => {
  const nodeError = error as {
    name?: string
    $metadata?: { httpStatusCode?: number }
  }
  return (
    nodeError.name === 'NoSuchKey' ||
    nodeError.name === 'NotFound' ||
    nodeError.$metadata?.httpStatusCode === 404
  )
}

export class S3FitnessStorage implements FitnessStorage {
  private static _instance: FitnessStorage
  private _config: FitnessStorageS3Config
  private _host: string
  private _database: Database
  private _client: S3Client

  static getStorage(
    config: FitnessStorageS3Config,
    host: string,
    database: Database
  ) {
    if (!S3FitnessStorage._instance) {
      S3FitnessStorage._instance = new S3FitnessStorage(config, host, database)
    }
    return S3FitnessStorage._instance
  }

  constructor(
    config: FitnessStorageS3Config,
    host: string,
    database: Database
  ) {
    this._config = config
    this._host = host
    this._database = database
    this._client = createStorageS3Client(config)
  }

  async getFile(filePath: string) {
    const { bucket, prefix } = this._config
    const fullPath = prefix ? `${prefix}${filePath}` : filePath

    try {
      const s3client = this._client
      const command = new GetObjectCommand({
        Bucket: bucket,
        Key: fullPath
      })
      const object = await s3client.send(command)
      if (!object.Body) return null

      const message = object.Body
      const maxBytes = this._config.maxFileSize ?? DEFAULT_FITNESS_MAX_FILE_SIZE
      assertByteLengthWithinLimit({
        byteLength: object.ContentLength,
        maxBytes,
        label: 'Fitness object body'
      })
      return FitnessStorageGetFileOutput.parse({
        type: 'buffer',
        contentType: object.ContentType ?? 'application/octet-stream',
        buffer: await readUnknownBodyToBufferWithLimit(
          message,
          maxBytes,
          'Fitness object body'
        )
      })
    } catch (error) {
      const nodeError = error as {
        name?: string
        $metadata?: { httpStatusCode?: number }
      }
      if (
        nodeError.name === 'NoSuchKey' ||
        nodeError.name === 'NotFound' ||
        nodeError.$metadata?.httpStatusCode === 404
      ) {
        return null
      }
      throw error
    }
  }

  async deleteFile(filePath: string): Promise<boolean> {
    try {
      const { bucket, prefix } = this._config
      const fullPath = prefix ? `${prefix}${filePath}` : filePath
      const s3client = this._client
      const command = new DeleteObjectCommand({
        Bucket: bucket,
        Key: fullPath
      })
      await s3client.send(command)
      return true
    } catch (e) {
      const error = e as Error
      if (error.name === 'NoSuchKey') {
        return true
      }
      logger.error({
        message: 'Failed to delete fitness file from S3',
        filePath,
        error: error.message
      })
      return false
    }
  }

  async saveFile(actor: Actor, fitnessFile: FitnessFileUploadSchema) {
    const { file, description, importBatchId, sourceUrl } = fitnessFile

    // Check quota before saving
    const quotaCheck = await checkQuotaAvailable(
      this._database,
      actor,
      file.size
    )
    if (!quotaCheck.available) {
      throw new QuotaExceededError(
        'Storage quota exceeded',
        quotaCheck.used,
        quotaCheck.limit
      )
    }

    const { bucket, prefix } = this._config
    // Detect the type from the raw name: `sanitizeStoredFileName` caps the name
    // at 200 bytes, which can truncate a very long name past its extension, and
    // `getFitnessFileType` throws when neither the name nor the MIME type
    // identifies a type. The detected type is one of four literals and is the
    // only part of the name that reaches the object key.
    const fileType = getFitnessFileType(file.name, file.type)
    const ext = `.${fileType}`
    // The supplied name itself is only persisted and rendered back to the user,
    // so it is reduced to an inert, bounded segment first. `fitness_files.fileName`
    // is `varchar(255) not null`, which an unbounded name fails to insert into.
    const storedFileName = sanitizeStoredFileName(file.name)

    const currentTime = Date.now()
    const randomPrefix = crypto.randomBytes(8).toString('hex')
    const timeDirectory = format(currentTime, 'yyyy-MM-dd')
    const fileName = `${timeDirectory}/${randomPrefix}${ext}`
    const key = prefix ? `${prefix}${fileName}` : fileName

    // Upload to S3 using a stream to avoid buffering large files in memory.
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: Readable.fromWeb(file.stream() as WebReadableStream),
      ContentType: file.type,
      ContentLength: file.size
    })

    await this._client.send(command)

    // Create database record
    const storedFile = await this._database.createFitnessFile({
      actorId: actor.id,
      path: fileName, // Store relative path without prefix
      fileName: storedFileName,
      fileType,
      mimeType: file.type,
      bytes: file.size,
      description,
      importBatchId,
      sourceUrl
    })

    if (!storedFile) {
      throw new Error('Failed to store fitness file')
    }

    const protocol =
      this._host.startsWith('localhost') ||
      this._host.startsWith('127.0.0.1') ||
      this._host.startsWith('::1') ||
      this._host.startsWith('[::1]')
        ? 'http'
        : 'https'
    const url = `${protocol}://${this._host}/api/v1/fitness-files/${storedFile.id}`

    return FitnessStorageSaveFileOutput.parse({
      id: storedFile.id,
      type: 'fitness',
      file_type: fileType,
      mime_type: file.type,
      url,
      fileName: storedFileName,
      size: file.size,
      description,
      hasMapData: false
    })
  }

  async getPresignedForSaveFileUrl(
    actor: Actor,
    input: {
      fileName: string
      contentType: string
      size: number
      importBatchId?: string
      description?: string
    }
  ): Promise<PresignedFitnessUrlOutput | null> {
    const quotaCheck = await checkQuotaAvailable(
      this._database,
      actor,
      input.size
    )
    if (!quotaCheck.available) {
      throw new QuotaExceededError(
        'Storage quota exceeded',
        quotaCheck.used,
        quotaCheck.limit
      )
    }

    const { bucket, prefix } = this._config
    const currentTime = Date.now()
    const randomPrefix = crypto.randomBytes(8).toString('hex')
    const timeDirectory = format(currentTime, 'yyyy-MM-dd')
    const fileName = `${timeDirectory}/${randomPrefix}.zip`
    const key = prefix ? `${prefix}${fileName}` : fileName

    // Use presigned PUT instead of presigned POST: PUT sends the raw File body
    // with a known Content-Length, which is reliable for large uploads (2 GB+).
    // Presigned POST wraps the file in multipart/form-data and browsers may
    // fall back to chunked transfer encoding for large bodies, causing S3 to
    // reject the request with 403 because the content-length-range policy
    // condition cannot be validated.
    //
    // The archive is always a ZIP, whatever type the caller declared: the
    // presigned PUT signs `Content-Type`, so the stored object's type is fixed
    // here rather than taken from the request.
    const command = new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: 'application/zip',
      ContentLength: input.size
    })
    const url = await getSignedUrl(this._client, command, {
      expiresIn: PRESIGNED_UPLOAD_TTL_SECONDS,
      // The presigner leaves Content-Type UNSIGNED by default, so the holder of
      // this URL could store the object as `text/html` — and an object that is
      // never completed still sits in the bucket. Signing it binds the stored
      // type to the ZIP type declared above.
      signableHeaders: PRESIGNED_UPLOAD_SIGNED_HEADERS
    })

    const storedFile = await this._database.createFitnessFile({
      actorId: actor.id,
      path: fileName,
      // The presigned flow takes the name as a plain request field, so it is
      // untrusted even when a browser is the client.
      fileName: sanitizeStoredFileName(input.fileName),
      fileType: 'zip',
      mimeType: 'application/zip',
      bytes: input.size,
      description: input.description,
      importBatchId: input.importBatchId
    })

    if (!storedFile) {
      throw new Error(
        'Failed to pre-create fitness file record for presigned upload'
      )
    }
    await watchPresignedUpload(
      { storage: 'fitness', id: storedFile.id, path: fileName },
      PRESIGNED_UPLOAD_TTL_SECONDS
    )

    return PresignedFitnessUrlOutput.parse({
      url,
      fitnessFileId: storedFile.id
    })
  }

  async verifyPresignedUpload(
    actor: Actor,
    fitnessFile: FitnessFile
  ): Promise<boolean> {
    if (fitnessFile.actorId !== actor.id) {
      return false
    }

    const { bucket, prefix } = this._config
    const key = prefix ? `${prefix}${fitnessFile.path}` : fitnessFile.path
    const object = await this._client
      .send(
        new HeadObjectCommand({
          Bucket: bucket,
          Key: key
        })
      )
      .catch((error) => {
        if (isS3NotFoundError(error)) {
          return null
        }
        throw error
      })
    if (!object) {
      return false
    }
    const contentLength = object.ContentLength
    const contentType = normalizeContentType(object.ContentType)
    const expectedContentType = normalizeContentType(fitnessFile.mimeType)
    const isValid =
      contentLength === fitnessFile.bytes && contentType === expectedContentType

    if (!isValid) {
      await this.deleteFile(fitnessFile.path).catch(() => false)
      await this._database
        .deleteFitnessFile({ id: fitnessFile.id })
        .catch(() => false)
    }

    return isValid
  }
}
