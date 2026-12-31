import crypto from "react-native-quick-crypto"

import type { KemAlgorithm } from "core/abstractions/cryptoFunction.service"

/**
 * Native implementation of the `mlkem768-p384` KEM. It must stay byte-compatible with
 * core-js `src/misc/kem.ts` (format in core-js `docs/post-quantum/format.md`), which the web
 * clients use. The vectors in `docs/pq-interop` check that.
 *
 *   publicKey  = mlkemPK (1184) || P-384 uncompressed point (97)              = 1281 bytes
 *   privateKey = mlkemSeed d||z (64) || ECPrivateKey DER, no publicKey (64)   = 128 bytes
 *   ciphertext = mlkemCT (1088) || ephemeral P-384 uncompressed point (97)    = 1185 bytes
 *   sharedSecret = SHA3-256(mlkemSS || Z || tradCT || tradPK || "MLKEM768-P384") = 32 bytes
 *
 * ML-KEM, ECDH and SHA3 run in OpenSSL because the pure JS versions are slow on Hermes. Only
 * sync calls are used, for the reason given on `MobileCryptoFunctionService.randomBytes`.
 */
const MLKEM = "ml-kem-768"
const CURVE = "secp384r1"
const MLKEM_PK_LEN = 1184
const MLKEM_CT_LEN = 1088
const MLKEM_SEED_LEN = 64
const EC_SCALAR_LEN = 48
const EC_POINT_LEN = 97 // 0x04 || X || Y
const LABEL = Uint8Array.from("MLKEM768-P384", (c) => c.charCodeAt(0))

// RFC 5915 ECPrivateKey for secp384r1 with the publicKey field omitted:
// SEQUENCE { INTEGER 1, OCTET STRING (48), [0] OID 1.3.132.0.34 }
const EC_DER_PREFIX = Uint8Array.of(0x30, 0x3e, 0x02, 0x01, 0x01, 0x04, 0x30)
const EC_DER_SUFFIX = Uint8Array.of(0xa0, 0x07, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22)
const EC_DER_LEN = EC_DER_PREFIX.length + EC_SCALAR_LEN + EC_DER_SUFFIX.length // 64

const PUBLIC_KEY_LEN = MLKEM_PK_LEN + EC_POINT_LEN
const PRIVATE_KEY_LEN = MLKEM_SEED_LEN + EC_DER_LEN
const CIPHERTEXT_LEN = MLKEM_CT_LEN + EC_POINT_LEN

function checkAlgorithm(algorithm: KemAlgorithm) {
  if (algorithm !== "mlkem768-p384") {
    throw new Error("Unsupported KEM algorithm: " + algorithm)
  }
}

function checkLength(name: string, bytes: Uint8Array, expected: number) {
  if (bytes.byteLength !== expected) {
    throw new Error(`Invalid ${name} length: expected ${expected}, got ${bytes.byteLength}.`)
  }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.byteLength
  }
  return out
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i])
}

// Always copies: callers wipe the result, which must not wipe the caller's key. `new Uint8Array`
// copies a typed array, but only makes a view of an ArrayBuffer.
function toBytes(value: ArrayBuffer | Uint8Array): Uint8Array {
  return ArrayBuffer.isView(value) ? new Uint8Array(value) : new Uint8Array(value).slice()
}

// OpenSSL also accepts compressed points. The format only allows uncompressed ones.
function checkEcPoint(name: string, point: Uint8Array) {
  checkLength(name, point, EC_POINT_LEN)
  if (point[0] !== 0x04) {
    throw new Error(`Invalid ${name}: must be an uncompressed point.`)
  }
}

function encodeEcPrivateKey(scalar: Uint8Array): Uint8Array {
  return concat(EC_DER_PREFIX, scalar, EC_DER_SUFFIX)
}

function decodeEcPrivateKey(der: Uint8Array): Uint8Array {
  checkLength("ECPrivateKey", der, EC_DER_LEN)
  const prefix = der.subarray(0, EC_DER_PREFIX.length)
  const suffix = der.subarray(EC_DER_LEN - EC_DER_SUFFIX.length)
  if (!bytesEqual(prefix, EC_DER_PREFIX) || !bytesEqual(suffix, EC_DER_SUFFIX)) {
    throw new Error("Invalid ECPrivateKey encoding.")
  }
  return der.slice(EC_DER_PREFIX.length, EC_DER_PREFIX.length + EC_SCALAR_LEN)
}

// OpenSSL drops leading zero bytes of the scalar
function ecPrivateScalar(ecdh: ReturnType<typeof crypto.createECDH>): Uint8Array {
  const raw = toBytes(ecdh.getPrivateKey())
  const scalar = new Uint8Array(EC_SCALAR_LEN)
  scalar.set(raw, EC_SCALAR_LEN - raw.byteLength)
  raw.fill(0)
  return scalar
}

function ecPublicPoint(ecdh: ReturnType<typeof crypto.createECDH>): Uint8Array {
  const point = toBytes(ecdh.getPublicKey() as unknown as Buffer)
  checkEcPoint("P-384 public key", point)
  return point
}

// SP 800-56A ECC CDH: Z is the x-coordinate of the shared point. OpenSSL validates the point.
function ecSharedSecret(
  ecdh: ReturnType<typeof crypto.createECDH>,
  publicPoint: Uint8Array
): Uint8Array {
  const z = toBytes(ecdh.computeSecret(crypto.Buffer.from(publicPoint)))
  checkLength("P-384 shared secret", z, EC_SCALAR_LEN)
  return z
}

function mlkemPrivateKey(seed: Uint8Array) {
  return crypto.createPrivateKey({ key: seed, format: "raw-seed", asymmetricKeyType: MLKEM })
}

function mlkemPublicKeyBytes(privateKey: ReturnType<typeof mlkemPrivateKey>): Uint8Array {
  const publicKey = toBytes(crypto.createPublicKey(privateKey).export({ format: "raw-public" }))
  checkLength("ML-KEM public key", publicKey, MLKEM_PK_LEN)
  return publicKey
}

function loadPrivateKey(privateKey: ArrayBuffer) {
  const sk = toBytes(privateKey)
  checkLength("private key", sk, PRIVATE_KEY_LEN)
  const seed = sk.slice(0, MLKEM_SEED_LEN)
  const scalar = decodeEcPrivateKey(sk.subarray(MLKEM_SEED_LEN))
  const mlkem = mlkemPrivateKey(seed)
  const ecdh = crypto.createECDH(CURVE)
  ecdh.setPrivateKey(crypto.Buffer.from(scalar))
  sk.fill(0)
  seed.fill(0)
  scalar.fill(0)
  return { mlkem, ecdh }
}

function combine(
  mlkemSS: Uint8Array,
  tradSS: Uint8Array,
  tradCT: Uint8Array,
  tradPK: Uint8Array
): ArrayBuffer {
  const input = concat(mlkemSS, tradSS, tradCT, tradPK, LABEL)
  const ss = toBytes(crypto.createHash("sha3-256").update(input).digest())
  input.fill(0)
  mlkemSS.fill(0)
  tradSS.fill(0)
  return ss.buffer as ArrayBuffer
}

/** Returns `[publicKey, privateKey]`, matching the order of `rsaGenerateKeyPair`. */
export function kemGenerateKeyPair(algorithm: KemAlgorithm): [ArrayBuffer, ArrayBuffer] {
  checkAlgorithm(algorithm)
  const seed = toBytes(crypto.randomBytes(MLKEM_SEED_LEN))
  const ecdh = crypto.createECDH(CURVE)
  ecdh.generateKeys()
  const scalar = ecPrivateScalar(ecdh)

  const publicKey = concat(mlkemPublicKeyBytes(mlkemPrivateKey(seed)), ecPublicPoint(ecdh))
  const privateKey = concat(seed, encodeEcPrivateKey(scalar))
  seed.fill(0)
  scalar.fill(0)
  return [publicKey.buffer as ArrayBuffer, privateKey.buffer as ArrayBuffer]
}

export function kemExtractPublicKey(algorithm: KemAlgorithm, privateKey: ArrayBuffer): ArrayBuffer {
  checkAlgorithm(algorithm)
  const { mlkem, ecdh } = loadPrivateKey(privateKey)
  return concat(mlkemPublicKeyBytes(mlkem), ecPublicPoint(ecdh)).buffer as ArrayBuffer
}

/** Returns `[encapsulatedKey, sharedSecret]`. */
export function kemEncapsulate(
  algorithm: KemAlgorithm,
  publicKey: ArrayBuffer
): [ArrayBuffer, ArrayBuffer] {
  checkAlgorithm(algorithm)
  const pk = toBytes(publicKey)
  checkLength("public key", pk, PUBLIC_KEY_LEN)
  const tradPK = pk.slice(MLKEM_PK_LEN)
  checkEcPoint("P-384 public key", tradPK)

  const mlkemPK = crypto.createPublicKey({
    key: pk.slice(0, MLKEM_PK_LEN),
    format: "raw-public",
    asymmetricKeyType: MLKEM,
  })
  const mlkem = crypto.encapsulate(mlkemPK)
  if (!mlkem) {
    throw new Error("ML-KEM encapsulation failed.")
  }
  const mlkemCT = toBytes(mlkem.ciphertext)
  checkLength("ML-KEM ciphertext", mlkemCT, MLKEM_CT_LEN)

  const ephemeral = crypto.createECDH(CURVE)
  ephemeral.generateKeys()
  const tradCT = ecPublicPoint(ephemeral)
  const tradSS = ecSharedSecret(ephemeral, tradPK)

  const sharedSecret = combine(toBytes(mlkem.sharedKey), tradSS, tradCT, tradPK)
  return [concat(mlkemCT, tradCT).buffer as ArrayBuffer, sharedSecret]
}

export function kemDecapsulate(
  algorithm: KemAlgorithm,
  encapsulatedKey: ArrayBuffer,
  privateKey: ArrayBuffer
): ArrayBuffer {
  checkAlgorithm(algorithm)
  const ct = toBytes(encapsulatedKey)
  checkLength("encapsulated key", ct, CIPHERTEXT_LEN)
  const tradCT = ct.slice(MLKEM_CT_LEN)
  checkEcPoint("P-384 ciphertext", tradCT)

  const { mlkem, ecdh } = loadPrivateKey(privateKey)
  const mlkemSS = crypto.decapsulate(mlkem, ct.slice(0, MLKEM_CT_LEN))
  if (!mlkemSS) {
    throw new Error("ML-KEM decapsulation failed.")
  }
  const tradSS = ecSharedSecret(ecdh, tradCT)
  return combine(toBytes(mlkemSS), tradSS, tradCT, ecPublicPoint(ecdh))
}
