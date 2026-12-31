import type { StorageService } from "core/abstractions"
import type { LogService } from "core/abstractions/log.service"
import type { PlatformUtilsService } from "core/abstractions/platformUtils.service"
import { AsymmetricKeyType, EncryptionType } from "core/enums"
import { EncString, SymmetricCryptoKey } from "core/models/domain"
import { ProfileOrganizationResponse } from "core/models/response/profileOrganizationResponse"
import { CryptoService } from "core/services/crypto.service"

import {
  kemDecapsulate,
  kemEncapsulate,
  kemExtractPublicKey,
  kemGenerateKeyPair,
} from "../app/services/coreService/services/kem"
import { MobileCryptoFunctionService } from "../app/services/coreService/services/MobileCryptoFunctionService"
import wrapVectors from "../docs/pq-interop/test-vector-locker-org-key-wrap.json"
import kemVectors from "../docs/pq-interop/test-vector-mlkem768-p384.json"

// Node's OpenSSL has the same API as the native module, which also wraps OpenSSL
jest.mock("react-native-quick-crypto", () => {
  const crypto = jest.requireActual("node:crypto")
  const { Buffer } = jest.requireActual("node:buffer")
  return { __esModule: true, default: { ...crypto, Buffer }, ...crypto, Buffer }
})

// The app runs AES-CBC and HMAC-SHA256 in another native module
jest.mock("react-native-simple-crypto", () => {
  const crypto = jest.requireActual("node:crypto")
  const bytes = (value: ArrayBuffer) => new Uint8Array(value)
  const toArrayBuffer = (value: Uint8Array) => Uint8Array.from(value).buffer
  const run = (cipher: any, data: ArrayBuffer) =>
    toArrayBuffer(Uint8Array.of(...cipher.update(bytes(data)), ...cipher.final()))
  return {
    __esModule: true,
    default: {
      AES: {
        encrypt: async (data: ArrayBuffer, key: ArrayBuffer, iv: ArrayBuffer) =>
          run(crypto.createCipheriv("aes-256-cbc", bytes(key), bytes(iv)), data),
        decrypt: async (data: ArrayBuffer, key: ArrayBuffer, iv: ArrayBuffer) =>
          run(crypto.createDecipheriv("aes-256-cbc", bytes(key), bytes(iv)), data),
      },
      HMAC: {
        hmac256: async (data: ArrayBuffer, key: ArrayBuffer) =>
          toArrayBuffer(crypto.createHmac("sha256", bytes(key)).update(bytes(data)).digest()),
      },
    },
  }
})

jest.mock("../app/utils/storage", () => ({ removeSecure: jest.fn() }))

const ALG = "mlkem768-p384"
const PQ = AsymmetricKeyType.MlKem768P384

const fromB64 = (b64: string) => Uint8Array.from(Buffer.from(b64, "base64")).buffer as ArrayBuffer
const toB64 = (data: ArrayBuffer) => Buffer.from(new Uint8Array(data)).toString("base64")

class MemoryStorage implements StorageService {
  data = new Map<string, any>()
  get = (key: string) => this.data.get(key)
  has = (key: string) => this.data.has(key)
  save = async (key: string, value: any) => void this.data.set(key, value)
  remove = async (key: string) => void this.data.delete(key)
}

const createCryptoService = (userKey?: SymmetricCryptoKey) => {
  const storage = new MemoryStorage()
  const service = new CryptoService(
    storage as unknown as StorageService,
    storage as unknown as StorageService,
    new MobileCryptoFunctionService({} as PlatformUtilsService),
    {} as PlatformUtilsService,
    { error: jest.fn() } as unknown as LogService
  )
  if (userKey) {
    jest.spyOn(service, "getEncKey").mockResolvedValue(userKey)
  }
  return { service, storage }
}

const org = (id: string, key: string) => ({ id, key }) as unknown as ProfileOrganizationResponse

describe("ML-KEM-768 + P-384 KEM", () => {
  it.each(kemVectors.vectors)("matches the official vector: $source", ({ ek, dk, c, k }) => {
    expect(toB64(kemExtractPublicKey(ALG, fromB64(dk)))).toBe(ek)
    expect(toB64(kemDecapsulate(ALG, fromB64(c), fromB64(dk)))).toBe(k)
  })

  it("leaves the caller's private key intact", () => {
    const { dk, c, k } = kemVectors.vectors[0]
    const privateKey = fromB64(dk)
    kemDecapsulate(ALG, fromB64(c), privateKey)
    expect(toB64(privateKey)).toBe(dk)
    expect(toB64(kemDecapsulate(ALG, fromB64(c), privateKey))).toBe(k)
  })

  it("generates pairs that round trip", () => {
    const [publicKey, privateKey] = kemGenerateKeyPair(ALG)
    expect(publicKey.byteLength).toBe(1281)
    expect(privateKey.byteLength).toBe(128)
    expect(toB64(kemExtractPublicKey(ALG, privateKey))).toBe(toB64(publicKey))

    const [encapsulatedKey, sharedSecret] = kemEncapsulate(ALG, publicKey)
    expect(encapsulatedKey.byteLength).toBe(1185)
    expect(toB64(kemDecapsulate(ALG, encapsulatedKey, privateKey))).toBe(toB64(sharedSecret))
  })
})

describe("share key wrapping", () => {
  it.each(wrapVectors.valid)("opens what the web clients wrapped: $id", async (vector) => {
    const { recipient, orgKey, wrappedOrgKey } = vector
    const { service } = createCryptoService(new SymmetricCryptoKey(fromB64(recipient.userKey)))
    await service.setEncPrivateKey(recipient.encPqPrivateKey, PQ)

    expect(toB64((await service.getPrivateKey(PQ))!)).toBe(recipient.dk)
    expect(toB64((await service.getPublicKey(PQ))!)).toBe(recipient.ek)
    expect(toB64(await service.decryptWithPrivateKey(wrappedOrgKey))).toBe(orgKey)

    // The path a share key takes from the synced profile
    await service.setOrgKeys([org("org", wrappedOrgKey)])
    expect((await service.getOrgKey("org"))?.keyB64).toBe(orgKey)
  })

  it.each(wrapVectors.invalid)("rejects a bad value: $id", async ({ dk, wrappedOrgKey }) => {
    const { service } = createCryptoService()
    jest.spyOn(service, "getPrivateKey").mockResolvedValue(fromB64(dk))
    await expect(service.decryptWithPrivateKey(wrappedOrgKey)).rejects.toThrow()
  })

  it("wraps with the recipient's post-quantum key first, then RSA, then nothing", async () => {
    const { orgKey, recipient } = wrapVectors.valid[0]
    const { service } = createCryptoService(new SymmetricCryptoKey(fromB64(recipient.userKey)))
    await service.setEncPrivateKey(recipient.encPqPrivateKey, PQ)
    const rsa = jest
      .spyOn(service, "rsaEncrypt")
      .mockResolvedValue(new EncString(EncryptionType.Rsa2048_OaepSha1_B64, "AA=="))

    const wrapped = await service.encryptToRecipient(fromB64(orgKey), {
      publicKey: "AA==",
      pqPublicKey: recipient.ek,
    })
    expect(wrapped?.encryptedString).toMatch(/^7\./)
    expect(toB64(await service.decryptWithPrivateKey(wrapped!.encryptedString!))).toBe(orgKey)
    expect(rsa).not.toHaveBeenCalled()

    const rsaWrapped = await service.encryptToRecipient(fromB64(orgKey), { publicKey: "AA==" })
    expect(rsaWrapped?.encryptionType).toBe(EncryptionType.Rsa2048_OaepSha1_B64)

    expect(await service.encryptToRecipient(fromB64(orgKey), {})).toBeNull()
  })

  it("loads the new share key after a rotation", async () => {
    const { recipient, orgKey, wrappedOrgKey } = wrapVectors.valid[0]
    const { service } = createCryptoService(new SymmetricCryptoKey(fromB64(recipient.userKey)))
    await service.setEncPrivateKey(recipient.encPqPrivateKey, PQ)
    await service.setOrgKeys([org("org", wrappedOrgKey)])
    expect((await service.getOrgKey("org"))?.keyB64).toBe(orgKey)

    const rotated = new Uint8Array(64).fill(7).buffer as ArrayBuffer
    const wrapped = await service.encryptToRecipient(rotated, { pqPublicKey: recipient.ek })
    await service.setOrgKeys([org("org", wrapped!.encryptedString!)])
    expect((await service.getOrgKey("org"))?.keyB64).toBe(toB64(rotated))
  })

  it("keeps the other shares when one share key can't be opened", async () => {
    const { recipient, orgKey, wrappedOrgKey } = wrapVectors.valid[0]
    const { service } = createCryptoService(new SymmetricCryptoKey(fromB64(recipient.userKey)))
    await service.setEncPrivateKey(recipient.encPqPrivateKey, PQ)
    await service.setOrgKeys([
      org("bad", wrapVectors.invalid[0].wrappedOrgKey),
      org("good", wrappedOrgKey),
    ])
    expect(await service.getOrgKey("bad")).toBeNull()
    expect((await service.getOrgKey("good"))?.keyB64).toBe(orgKey)
  })

  it("derives the same share key ID as the web clients", async () => {
    const { service } = createCryptoService()
    const key = new SymmetricCryptoKey(Uint8Array.from({ length: 64 }, (_, i) => i).buffer)
    expect(await service.getShareKeyId(key)).toBe("WXTGxJIStBUPByucTiCclQ==")
  })
})

describe("ensureKeyPair", () => {
  const userKey = new SymmetricCryptoKey(new Uint8Array(64).fill(1).buffer)

  it("uploads a pair once and stores the private key", async () => {
    const { service, storage } = createCryptoService(userKey)
    const upload = jest.fn().mockResolvedValue(undefined)

    expect(await service.ensureKeyPair(PQ, upload)).toBe(true)
    expect(await service.ensureKeyPair(PQ, upload)).toBe(false)
    expect(upload).toHaveBeenCalledTimes(1)

    const [publicKey, encPrivateKey] = upload.mock.calls[0]
    expect(storage.get("encPqPrivateKey")).toBe(encPrivateKey.encryptedString)
    expect(toB64((await service.getPublicKey(PQ))!)).toBe(publicKey.keyB64)
  })

  it("discards the pair when the server refuses it", async () => {
    const { service, storage } = createCryptoService(userKey)
    const upload = jest.fn().mockRejectedValue(new Error("409"))
    await expect(service.ensureKeyPair(PQ, upload)).rejects.toThrow("409")
    expect(storage.has("encPqPrivateKey")).toBe(false)
  })
})

describe("server key hash", () => {
  it("is only known after the server accepted it", async () => {
    const { service } = createCryptoService()
    await service.setKeyHash("server", true)
    expect(service.getServerKeyHash()).toBe("server")
    await service.setKeyHash("local")
    expect(service.getServerKeyHash()).toBeNull()
  })
})
