import { generateKeyPairSync } from "node:crypto"

import type { StorageService } from "core/abstractions"
import type { LogService } from "core/abstractions/log.service"
import type { PlatformUtilsService } from "core/abstractions/platformUtils.service"
import { AsymmetricKeyType, EncryptionType } from "core/enums"
import { KdfType } from "core/enums/kdfType"
import { SymmetricCryptoKey } from "core/models/domain"
import { CryptoService } from "core/services/crypto.service"

import { MobileCryptoFunctionService } from "../app/services/coreService/services/MobileCryptoFunctionService"
import { useAuthentication } from "../app/services/hook/useAuthentication"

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

const mockStores = { uiStore: {}, user: {} as Record<string, unknown> }
const mockServices: Record<string, unknown> = {}

jest.mock("react-native-device-info", () => ({
  __esModule: true,
  default: { getUniqueId: async () => "device" },
}))
// Virtual: Jest can't resolve `app/*`, only `@/*`
jest.mock("app/models", () => ({ useStores: () => mockStores }), { virtual: true })
jest.mock("app/utils/storage", () => ({ removeSecure: jest.fn() }), { virtual: true })
jest.mock("../app/utils/storage", () => ({ removeSecure: jest.fn() }))
jest.mock("@/i18n", () => ({ useAppLocale: () => ({ translate: (key: string) => key }) }))
jest.mock("@/utils/autofill.ios", () => ({ autofillKeyChain: {} }))
jest.mock("@/utils/logger", () => ({ Logger: { error: jest.fn(), debug: jest.fn() } }))
jest.mock("../app/services/coreService", () => ({ useCoreService: () => mockServices }))
jest.mock("../app/services/hook/useHelper", () => ({
  useHelper: () => ({ setApiTokens: jest.fn(), setVaultTokens: jest.fn() }),
}))
jest.mock("../app/services/hook/useSocialLogin", () => ({ useSocialLogout: () => ({}) }))
jest.mock("../app/services/utils", () => ({
  useToast: () => ({ notify: jest.fn(), notifyTx: jest.fn(), notifyApiError: jest.fn() }),
}))

const PQ = AsymmetricKeyType.MlKem768P384
const KDF_CONFIG = { kdf: KdfType.PBKDF2_SHA256, kdf_iterations: 600000, kdf_version: 2 }

const createCryptoService = (data: Map<string, any>) => {
  const storage = {
    get: (key: string) => data.get(key),
    has: (key: string) => data.has(key),
    save: async (key: string, value: any) => void data.set(key, value),
    remove: async (key: string) => void data.delete(key),
  } as unknown as StorageService
  const platformUtils = { supportsSecureStorage: () => false } as unknown as PlatformUtilsService
  return new CryptoService(
    storage,
    storage,
    new MobileCryptoFunctionService(platformUtils),
    platformUtils,
    { error: jest.fn(), warning: jest.fn() } as unknown as LogService
  )
}

describe("key pairs at login", () => {
  let data: Map<string, any>
  let cryptoService: CryptoService

  beforeEach(() => {
    data = new Map()
    cryptoService = createCryptoService(data)
    Object.assign(mockServices, {
      cryptoService,
      userService: { setInformation: jest.fn() },
      tokenService: { setTokens: jest.fn(), getUserId: () => "user" },
      messagingService: { send: jest.fn() },
      platformUtilsService: { getDevice: () => 0, getDeviceString: () => "ios" },
    })
  })

  // An account as the server knows it. `seed` stands for the user's credential.
  const createAccount = async (seed: number) => {
    const key = new SymmetricCryptoKey(new Uint8Array(32).fill(seed).buffer)
    const [userKey, encUserKey] = await cryptoService.makeEncKey(key)
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 })
    const der = Uint8Array.from(privateKey.export({ type: "pkcs8", format: "der" }))
    const encRsaKey = await cryptoService.encrypt(der.buffer, userKey)
    return { key, encUserKey: encUserKey.encryptedString, encRsaKey: encRsaKey.encryptedString }
  }

  // Passkey login shares the code that stores the session with the other online logins
  const login = async (
    account: Awaited<ReturnType<typeof createAccount>>,
    encPqKey: string | null
  ) => {
    mockStores.user = {
      email: "user@example.com",
      getUser: jest.fn(),
      getUserPw: jest.fn(),
      sessionLogin: async () => ({
        kind: "ok",
        data: {
          access_token: "token",
          refresh_token: "token",
          key: account.encUserKey,
          private_key: account.encRsaKey,
          pq_private_key: encPqKey,
        },
      }),
    }
    // Every hook it calls is mocked, so it runs as a plain function
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const res = await useAuthentication().passkeyLogin(KDF_CONFIG, {
      key: account.key,
      keyHash: "hash",
    })
    expect(res.kind).toBe("ok")
  }

  it("drops a post-quantum pair the server no longer has", async () => {
    await login(await createAccount(1), null)
    await cryptoService.ensureKeyPair(PQ, async () => {})
    expect((await cryptoService.makeShareKey())[0].encryptionType).toBe(
      EncryptionType.MlKem768P384_AesCbc256_HmacSha256_B64
    )

    // The password was reset elsewhere, which cleared the pair, and the session ended with a 401
    await login(await createAccount(2), null)

    expect(await cryptoService.getPublicKey(PQ)).toBeNull()
    // The owner's copy of a new share key must not be wrapped to the dead key
    expect((await cryptoService.makeShareKey())[0].encryptionType).toBe(
      EncryptionType.Rsa2048_OaepSha1_B64
    )
    // The user can get a new pair
    const upload = jest.fn().mockResolvedValue(undefined)
    expect(await cryptoService.ensureKeyPair(PQ, upload)).toBe(true)
    expect(upload).toHaveBeenCalledTimes(1)
  })

  it("keeps the pair the server returns", async () => {
    const account = await createAccount(1)
    await login(account, null)
    await cryptoService.ensureKeyPair(PQ, async () => {})
    const encPqKey: string = data.get("encPqPrivateKey")
    const publicKey = await cryptoService.getPublicKey(PQ)

    await login(account, encPqKey)

    expect(data.get("encPqPrivateKey")).toBe(encPqKey)
    expect(await cryptoService.getPublicKey(PQ)).toEqual(publicKey)
    expect(await cryptoService.ensureKeyPair(PQ, jest.fn())).toBe(false)
  })
})
