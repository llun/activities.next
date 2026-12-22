import {
  P256Keypair,
  P256_JWT_ALG,
  SECP256K1_JWT_ALG,
  Secp256k1Keypair,
  formatDidKey,
  multibaseToBytes
} from '@atproto/crypto'

import {
  PDS_KEM_KEY_HKDF_INFO,
  PDS_SIGNING_KEY_HKDF_INFO,
  decryptSecret,
  encryptSecret
} from '@/lib/utils/secretBox'

export type PdsSigningKeySecretOptions = {
  secretPhase?: string
}

/** The did:key of a DID document's verification method. */
export const toDidKey = (key: { type: string; publicKeyMultibase: string }) => {
  if (key.type === 'Multikey') return `did:key:${key.publicKeyMultibase}`
  const bytes = multibaseToBytes(key.publicKeyMultibase)
  return formatDidKey(
    key.type === 'EcdsaSecp256r1VerificationKey2019'
      ? P256_JWT_ALG
      : SECP256K1_JWT_ALG,
    bytes
  )
}

/**
 * Generates a fresh exportable secp256k1 signing keypair for a PDS repo.
 * Never log the keypair or its exported bytes.
 */
export const createPdsSigningKey = (): Promise<Secp256k1Keypair> =>
  Secp256k1Keypair.create({ exportable: true })

/**
 * Exports a secp256k1 private key as base64 and encrypts it with the instance's
 * versioned AES-256-GCM envelope, binding the ciphertext to `did` via AAD.
 */
export const encryptPdsSigningKey = async (
  keypair: Secp256k1Keypair,
  did: string,
  options: PdsSigningKeySecretOptions = {}
): Promise<string> => {
  if (!did) {
    throw new Error('DID is required to encrypt a PDS signing key')
  }
  const exported = await keypair.export()
  const base64PrivateKey = Buffer.from(
    exported.buffer,
    exported.byteOffset,
    exported.byteLength
  ).toString('base64')
  return encryptSecret(base64PrivateKey, {
    info: PDS_SIGNING_KEY_HKDF_INFO,
    aad: did,
    ...options
  })
}

/**
 * Decrypts and imports the secp256k1 signing keypair stored on a `pds_repos` row,
 * verifying that the ciphertext is bound to `repoRow.did`.
 */
export const loadPdsSigningKey = async (
  repoRow: { did: string; signingKey: string },
  // `exportable` lets the key be encrypted again, as a resumed create does.
  {
    exportable = false,
    ...options
  }: PdsSigningKeySecretOptions & {
    exportable?: boolean
  } = {}
): Promise<Secp256k1Keypair> => {
  if (!repoRow.did) {
    throw new Error('DID is required to decrypt a PDS signing key')
  }
  const base64PrivateKey = decryptSecret(repoRow.signingKey, {
    info: PDS_SIGNING_KEY_HKDF_INFO,
    aad: repoRow.did,
    ...options
  })
  const rawPrivateKey = Buffer.from(base64PrivateKey, 'base64')
  return Secp256k1Keypair.import(rawPrivateKey, { exportable })
}

const exportBase64 = async (
  keypair: P256Keypair | Secp256k1Keypair
): Promise<string> => {
  const exported = await keypair.export()
  return Buffer.from(
    exported.buffer,
    exported.byteOffset,
    exported.byteLength
  ).toString('base64')
}

/**
 * Generates a fresh exportable P-256 KEM keypair (`#atproto_kem`): spaces use
 * it to derive the MAC keys of their responses. It never signs and is never
 * logged.
 */
export const createPdsKemKey = (): Promise<P256Keypair> =>
  P256Keypair.create({ exportable: true })

/**
 * Encrypts a P-256 KEM private key in the same envelope as the signing key,
 * under its own HKDF label and bound to `did` via AAD.
 */
export const encryptPdsKemKey = async (
  keypair: P256Keypair,
  did: string,
  options: PdsSigningKeySecretOptions = {}
): Promise<string> => {
  if (!did) {
    throw new Error('DID is required to encrypt a PDS KEM key')
  }
  return encryptSecret(await exportBase64(keypair), {
    info: PDS_KEM_KEY_HKDF_INFO,
    aad: did,
    ...options
  })
}

/**
 * Decrypts and imports the KEM keypair stored on a `pds_repos` row, verifying
 * that the ciphertext is bound to `did`.
 */
export const loadPdsKemKey = async (
  repoRow: { did: string; kemKey: string },
  options: PdsSigningKeySecretOptions = {}
): Promise<P256Keypair> => {
  if (!repoRow.did) {
    throw new Error('DID is required to decrypt a PDS KEM key')
  }
  const base64PrivateKey = decryptSecret(repoRow.kemKey, {
    info: PDS_KEM_KEY_HKDF_INFO,
    aad: repoRow.did,
    ...options
  })
  return P256Keypair.import(Buffer.from(base64PrivateKey, 'base64'), {
    exportable: false
  })
}
