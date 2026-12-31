import * as bigInt from "big-integer"

import { ConstantsService } from "./constants.service"
import { removeSecure } from "../../app/utils/storage"
import { CryptoService as CryptoServiceAbstraction } from "../abstractions/crypto.service"
import { CryptoFunctionService } from "../abstractions/cryptoFunction.service"
import { LogService } from "../abstractions/log.service"
import { PlatformUtilsService } from "../abstractions/platformUtils.service"
import { KeySuffixOptions, StorageService } from "../abstractions/storage.service"
import { AsymmetricKeyType } from "../enums/asymmetricKeyType"
import { EncryptionType } from "../enums/encryptionType"
import { HashPurpose } from "../enums/hashPurpose"
import { KdfType } from "../enums/kdfType"
import { sequentialize } from "../misc/sequentialize"
import { Utils } from "../misc/utils"
import { EEFLongWordList } from "../misc/wordlist"
import { AsymmetricPublicKey, RecipientPublicKeys } from "../models/domain/asymmetricPublicKey"
import { EncArrayBuffer } from "../models/domain/encArrayBuffer"
import { EncryptedObject } from "../models/domain/encryptedObject"
import { EncString } from "../models/domain/encString"
import { SymmetricCryptoKey } from "../models/domain/symmetricCryptoKey"
import { ProfileOrganizationResponse } from "../models/response/profileOrganizationResponse"

export const Keys = {
  key: "key", // Master Key
  encOrgKeys: "encOrgKeys",
  encPrivateKey: "encPrivateKey", // RSA-2048
  encPqPrivateKey: "encPqPrivateKey", // ML-KEM-768 + P-384 (post-quantum hybrid)
  encKey: "encKey", // Generated Symmetric Key
  keyHash: "keyHash",
  autofillKeyHash: "autofillKeyHash",
}

// Storage slot of each user private key, encrypted with the user's symmetric key. During the
// post-quantum migration a user can hold both.
const PrivateKeyStorageKeys: Record<AsymmetricKeyType, string> = {
  [AsymmetricKeyType.Rsa2048]: Keys.encPrivateKey,
  [AsymmetricKeyType.MlKem768P384]: Keys.encPqPrivateKey,
}

export class CryptoService implements CryptoServiceAbstraction {
  private key: SymmetricCryptoKey | null = null
  private encKey: SymmetricCryptoKey | null = null

  private legacyEtmKey: SymmetricCryptoKey | null = null
  private keyHash: string | null = null
  private serverKeyHash: string | null = null
  private publicKeys = new Map<AsymmetricKeyType, ArrayBuffer>()
  private privateKeys = new Map<AsymmetricKeyType, ArrayBuffer>()
  private orgKeys: Map<string, SymmetricCryptoKey> | null = null
  // Keyed by key object: entries go away with the keys they belong to.
  private shareKeyIds = new WeakMap<SymmetricCryptoKey, string>()
  private legacyDecOrgKeysRemoved = false
  private autofillKeyHash: string | null = null

  // eslint-disable-next-line no-useless-constructor
  constructor(
    private storageService: StorageService,
    protected secureStorageService: StorageService,
    private cryptoFunctionService: CryptoFunctionService,
    protected platformUtilService: PlatformUtilsService,
    protected logService: LogService
  ) {}

  async setKey(key: SymmetricCryptoKey): Promise<any> {
    this.key = key
    await this.storeKey(key)
  }

  // `serverAccepted`: the server has just accepted this hash as the user's credential. An offline
  // unlock stores a local-only hash instead, which the server would refuse.
  setKeyHash(keyHash: string, serverAccepted = false): Promise<void> {
    this.keyHash = keyHash
    this.serverKeyHash = serverAccepted ? keyHash : null
    return this.storageService.save(Keys.keyHash, keyHash)
  }

  setAutofillKeyHash(autofillKeyHash: string): Promise<void> {
    this.autofillKeyHash = autofillKeyHash
    return this.storageService.save(Keys.autofillKeyHash, autofillKeyHash)
  }

  async setEncKey(encKey: string): Promise<void> {
    if (encKey == null) {
      return
    }

    await this.storageService.save(Keys.encKey, encKey)
    this.encKey = null
    return
  }

  async setEncPrivateKey(
    encPrivateKey: string | null | undefined,
    type: AsymmetricKeyType = AsymmetricKeyType.Rsa2048
  ): Promise<void> {
    if (encPrivateKey == null) {
      return
    }

    await this.storageService.save(this.privateKeyStorageKey(type), encPrivateKey)
    this.privateKeys.delete(type)
    this.publicKeys.delete(type)
  }

  setOrgKeys(orgs: ProfileOrganizationResponse[]): Promise<void> {
    const orgKeys: any = {}
    orgs.forEach((org) => {
      orgKeys[org.id] = org.key
    })

    this.orgKeys = null
    return this.storageService.save(Keys.encOrgKeys, orgKeys)
  }

  async getKey(keySuffix?: KeySuffixOptions): Promise<SymmetricCryptoKey | null> {
    if (this.key != null) {
      return this.key
    }

    keySuffix = keySuffix || "auto"
    const symmetricKey = await this.getKeyFromStorage(keySuffix)

    if (symmetricKey != null) {
      this.setKey(symmetricKey)
    }

    return symmetricKey
  }

  async getKeyFromStorage(keySuffix: KeySuffixOptions): Promise<SymmetricCryptoKey | null> {
    const key = await this.retrieveKeyFromStorage(keySuffix)
    if (key != null) {
      const symmetricKey = new SymmetricCryptoKey(Utils.fromB64ToArray(key).buffer as ArrayBuffer)

      if (!(await this.validateKey(symmetricKey))) {
        this.logService.warning("Wrong key, throwing away stored key")
        this.secureStorageService.remove(Keys.key, { keySuffix })
        return null
      }

      return symmetricKey
    }
    return null
  }

  async getKeyHash(): Promise<string | null> {
    if (this.keyHash != null) {
      return this.keyHash
    }

    const keyHash = await this.storageService.get<string>(Keys.keyHash)
    if (keyHash != null) {
      this.keyHash = keyHash
    }

    return keyHash == null ? null : this.keyHash
  }

  // The key hash of this session's online unlock. Null after an offline unlock.
  getServerKeyHash(): string | null {
    return this.serverKeyHash
  }

  async getAutofillKeyHash(): Promise<string | null> {
    if (this.autofillKeyHash != null) {
      return this.autofillKeyHash
    }

    const autofillKeyHash = await this.storageService.get<string>(Keys.autofillKeyHash)
    if (autofillKeyHash != null) {
      this.autofillKeyHash = autofillKeyHash
    }

    return autofillKeyHash == null ? null : this.autofillKeyHash
  }

  async compareAndUpdateKeyHash(masterPassword: string, key: SymmetricCryptoKey): Promise<boolean> {
    const storedKeyHash = await this.getKeyHash()
    if (masterPassword != null && storedKeyHash != null) {
      const localKeyHash = await this.hashPassword(
        masterPassword,
        key,
        HashPurpose.LocalAuthorization
      )
      if (localKeyHash != null && storedKeyHash === localKeyHash) {
        return true
      }

      // TODO: remove serverKeyHash check in 1-2 releases after everyone's keyHash has been updated
      const serverKeyHash = await this.hashPassword(
        masterPassword,
        key,
        HashPurpose.ServerAuthorization
      )
      if (serverKeyHash != null && storedKeyHash === serverKeyHash) {
        await this.setKeyHash(localKeyHash)
        return true
      }
    }

    return false
  }

  @sequentialize(() => "getEncKey")
  async getEncKey(key: SymmetricCryptoKey | null = null): Promise<SymmetricCryptoKey | null> {
    if (this.encKey != null) {
      return this.encKey
    }

    const encKey = await this.storageService.get<string>(Keys.encKey)
    if (encKey == null) {
      return null
    }

    if (key == null) {
      key = await this.getKey()
    }
    if (key == null) {
      return null
    }

    const decEncKey = await this.decryptEncKey(encKey, key)
    if (decEncKey == null) {
      return null
    }
    this.encKey = decEncKey
    return this.encKey
  }

  /**
   * Decrypt a protected user key with a master key, without storing anything
   */
  async decryptEncKey(encKey: string, key: SymmetricCryptoKey): Promise<SymmetricCryptoKey | null> {
    let decEncKey: ArrayBuffer | null
    const encKeyCipher = new EncString(encKey)
    if (encKeyCipher.encryptionType === EncryptionType.AesCbc256_B64) {
      decEncKey = await this.decryptToBytes(encKeyCipher, key)
    } else if (encKeyCipher.encryptionType === EncryptionType.AesCbc256_HmacSha256_B64) {
      const newKey = await this.stretchKey(key)
      decEncKey = await this.decryptToBytes(encKeyCipher, newKey)
    } else {
      throw new Error("Unsupported encKey type.")
    }

    if (decEncKey == null) {
      return null
    }
    return new SymmetricCryptoKey(decEncKey)
  }

  async getPublicKey(
    type: AsymmetricKeyType = AsymmetricKeyType.Rsa2048
  ): Promise<ArrayBuffer | null> {
    const cached = this.publicKeys.get(type)
    if (cached != null) {
      return cached
    }

    const privateKey = await this.getPrivateKey(type)
    if (privateKey == null) {
      return null
    }

    let publicKey: ArrayBuffer
    switch (type) {
      case AsymmetricKeyType.Rsa2048:
        publicKey = await this.cryptoFunctionService.rsaExtractPublicKey(privateKey)
        break
      case AsymmetricKeyType.MlKem768P384:
        publicKey = await this.cryptoFunctionService.kemExtractPublicKey(
          privateKey,
          "mlkem768-p384"
        )
        break
      default:
        throw new Error("Unsupported key type.")
    }
    this.publicKeys.set(type, publicKey)
    return publicKey
  }

  async getPrivateKey(
    type: AsymmetricKeyType = AsymmetricKeyType.Rsa2048
  ): Promise<ArrayBuffer | null> {
    const cached = this.privateKeys.get(type)
    if (cached != null) {
      return cached
    }

    const encPrivateKey = await this.storageService.get<string>(this.privateKeyStorageKey(type))
    if (encPrivateKey == null) {
      return null
    }

    const privateKey = await this.decryptToBytes(new EncString(encPrivateKey))
    if (privateKey != null) {
      this.privateKeys.set(type, privateKey)
    }
    return privateKey
  }

  async getFingerprint(userId: string, publicKey?: ArrayBuffer | null): Promise<string[]> {
    if (publicKey == null) {
      publicKey = await this.getPublicKey()
    }
    if (publicKey === null) {
      throw new Error("No public key available.")
    }
    const keyFingerprint = await this.cryptoFunctionService.hash(publicKey, "sha256")
    const userFingerprint = await this.cryptoFunctionService.hkdfExpand(
      keyFingerprint,
      userId,
      32,
      "sha256"
    )
    return this.hashPhrase(userFingerprint)
  }

  @sequentialize(() => "getOrgKeys")
  async getOrgKeys(): Promise<Map<string, SymmetricCryptoKey> | null> {
    if (this.orgKeys != null && this.orgKeys.size > 0) {
      return this.orgKeys
    }

    const encOrgKeys = await this.storageService.get<Record<string, string>>(Keys.encOrgKeys)
    if (encOrgKeys == null) {
      return null
    }

    await this.removeLegacyDecOrgKeys()

    const orgKeys: Map<string, SymmetricCryptoKey> = new Map<string, SymmetricCryptoKey>()
    let setKey = false

    for (const orgId in encOrgKeys) {
      if (!encOrgKeys.hasOwnProperty(orgId)) {
        continue
      }

      // One undecryptable org key must not cost the user every other org key
      try {
        const decValue = await this.decryptWithPrivateKey(encOrgKeys[orgId])
        orgKeys.set(orgId, new SymmetricCryptoKey(decValue))
        setKey = true
      } catch (e) {
        this.logService.error(
          `Failed to decrypt org key for organization ${orgId}: ${(e as Error)?.message ?? e}`
        )
      }
    }

    if (setKey) {
      this.orgKeys = orgKeys
    }

    return this.orgKeys
  }

  async getOrgKey(orgId: string): Promise<SymmetricCryptoKey | null> {
    if (orgId == null) {
      return null
    }

    const orgKeys = await this.getOrgKeys()
    if (orgKeys == null || !orgKeys.has(orgId)) {
      return null
    }

    return orgKeys.get(orgId) || null
  }

  async hasKey(): Promise<boolean> {
    return (
      this.hasKeyInMemory() ||
      (await this.hasKeyStored("auto")) ||
      (await this.hasKeyStored("biometric"))
    )
  }

  hasKeyInMemory(): boolean {
    return this.key != null
  }

  hasKeyStored(keySuffix: KeySuffixOptions): Promise<boolean> {
    return this.secureStorageService.has(Keys.key, { keySuffix })
  }

  async hasEncKey(): Promise<boolean> {
    const encKey = await this.storageService.get<string>(Keys.encKey)
    return encKey != null
  }

  async clearKey(clearSecretStorage = true): Promise<any> {
    this.key = this.legacyEtmKey = null
    if (clearSecretStorage) {
      this.clearStoredKey("auto")
      this.clearStoredKey("biometric")
    }
  }

  async clearStoredKey(keySuffix: KeySuffixOptions) {
    await this.secureStorageService.remove(Keys.key, { keySuffix })
  }

  clearKeyHash(): Promise<any> {
    this.keyHash = null
    this.serverKeyHash = null
    return this.storageService.remove(Keys.keyHash)
  }

  clearAutofillKeyHash(): Promise<any> {
    this.autofillKeyHash = null
    return this.storageService.remove(Keys.autofillKeyHash)
  }

  clearEncKey(memoryOnly?: boolean): Promise<any> {
    this.encKey = null
    if (memoryOnly) {
      return Promise.resolve()
    }
    return this.storageService.remove(Keys.encKey)
  }

  clearKeyPair(memoryOnly?: boolean): Promise<any> {
    this.privateKeys.clear()
    this.publicKeys.clear()
    if (memoryOnly) {
      return Promise.resolve()
    }
    return Promise.all(
      Object.values(PrivateKeyStorageKeys).map((key) => this.storageService.remove(key))
    )
  }

  clearOrgKeys(memoryOnly?: boolean): Promise<any> {
    this.orgKeys = null
    if (memoryOnly) {
      return Promise.resolve()
    }
    return this.storageService.remove(Keys.encOrgKeys)
  }

  clearPinProtectedKey(): Promise<any> {
    return this.storageService.remove(ConstantsService.pinProtectedKey)
  }

  async clearKeys(): Promise<any> {
    await this.clearKey()
    await this.clearKeyHash()
    await this.clearAutofillKeyHash()
    await this.clearOrgKeys()
    await this.clearEncKey()
    await this.clearKeyPair()
    await this.clearPinProtectedKey()
  }

  async toggleKey(): Promise<any> {
    const key = await this.getKey()

    await this.setKey(key!)
  }

  async makeKey(
    password: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory?: number,
    kdfParallelism?: number
  ): Promise<SymmetricCryptoKey> {
    let key: ArrayBuffer | null = null
    if (kdf == null || kdf === KdfType.PBKDF2_SHA256) {
      if (kdfIterations == null) {
        kdfIterations = 5000
      } else if (kdfIterations < 5000) {
        throw new Error("PBKDF2 iteration minimum is 5000.")
      }
      key = await this.cryptoFunctionService.pbkdf2(password, salt, "sha256", kdfIterations)
    } else if (kdf === KdfType.ARGON2ID) {
      key = await this.cryptoFunctionService.argon2id(
        password,
        salt,
        kdfIterations ?? 3,
        kdfMemory ?? 64 * 1024,
        kdfParallelism ?? 4,
        32
      )
    } else {
      throw new Error("Unknown Kdf.")
    }
    return new SymmetricCryptoKey(key)
  }

  async makeKeyFromPin(
    pin: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory: number | null = null,
    kdfParallelism: number | null = null,
    protectedKeyCs: EncString | null = null
  ): Promise<SymmetricCryptoKey> {
    if (protectedKeyCs == null) {
      const pinProtectedKey = await this.storageService.get<string>(
        ConstantsService.pinProtectedKey
      )
      if (pinProtectedKey == null) {
        throw new Error("No PIN protected key found.")
      }
      protectedKeyCs = new EncString(pinProtectedKey)
    }
    const pinKey = await this.makePinKey(
      pin,
      salt,
      kdf,
      kdfIterations,
      kdfMemory || undefined,
      kdfParallelism || undefined
    )
    const decKey = await this.decryptToBytes(protectedKeyCs, pinKey)
    return new SymmetricCryptoKey(decKey!)
  }

  // Makes a key for a new share, wrapped to the current user's own public key
  async makeShareKey(): Promise<[EncString, SymmetricCryptoKey]> {
    const shareKey = await this.cryptoFunctionService.randomBytes(64)
    const encShareKey = await this.encryptToPublicKey(shareKey, await this.getOwnPublicKey())
    return [encShareKey, new SymmetricCryptoKey(shareKey)]
  }

  private async getOwnPublicKey(): Promise<AsymmetricPublicKey> {
    for (const type of [AsymmetricKeyType.MlKem768P384, AsymmetricKeyType.Rsa2048]) {
      const publicKey = await this.getPublicKey(type)
      if (publicKey != null) {
        return new AsymmetricPublicKey(type, publicKey)
      }
    }
    throw new Error("Public key unavailable.")
  }

  /** RSA only. Use `makeAsymmetricKeyPair(type, key)` for other key types. */
  async makeKeyPair(key?: SymmetricCryptoKey): Promise<[string, EncString]> {
    const [publicKey, privateEnc] = await this.makeAsymmetricKeyPair(AsymmetricKeyType.Rsa2048, key)
    return [publicKey.keyB64, privateEnc]
  }

  // Makes a user key pair of the given type. The private key is encrypted with `key` (or the
  // user's symmetric key); store it with `setEncPrivateKey(privateEnc.encryptedString, type)`.
  async makeAsymmetricKeyPair(
    type: AsymmetricKeyType,
    key?: SymmetricCryptoKey
  ): Promise<[AsymmetricPublicKey, EncString]> {
    let keyPair: [ArrayBuffer, ArrayBuffer]
    switch (type) {
      case AsymmetricKeyType.Rsa2048:
        keyPair = await this.cryptoFunctionService.rsaGenerateKeyPair(2048)
        break
      case AsymmetricKeyType.MlKem768P384:
        keyPair = await this.cryptoFunctionService.kemGenerateKeyPair("mlkem768-p384")
        break
      default:
        throw new Error("Unsupported key type.")
    }
    const privateEnc = await this.encrypt(keyPair[1], key)
    return [new AsymmetricPublicKey(type, keyPair[0]), privateEnc]
  }

  // Gives the user a key pair of `type` if they don't have one yet.
  // Call it once the server's encrypted private keys are stored locally (after unlock and sync),
  // otherwise it would make a second pair for a user who already has one.
  // `upload` must send the pair to the server and throw if the server refuses it, for example
  // because another device uploaded one first. The pair is stored only after the upload
  // succeeds, so this device never holds a private key the server doesn't have.
  // Returns true if a new pair was made and uploaded.
  @sequentialize((args) => "ensureKeyPair" + args[0])
  async ensureKeyPair(
    type: AsymmetricKeyType,
    upload: (publicKey: AsymmetricPublicKey, encPrivateKey: EncString) => Promise<void>
  ): Promise<boolean> {
    const storageKey = this.privateKeyStorageKey(type)
    if ((await this.storageService.get<string>(storageKey)) != null) {
      return false
    }

    // Pass the symmetric key explicitly: `encrypt` would otherwise fall back to the master key.
    const encKey = await this.getEncKey()
    if (encKey == null) {
      throw new Error("Vault is locked.")
    }

    const [publicKey, privateEnc] = await this.makeAsymmetricKeyPair(type, encKey)
    await upload(publicKey, privateEnc)
    await this.setEncPrivateKey(privateEnc.encryptedString!, type)
    return true
  }

  async makePinKey(
    pin: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory?: number,
    kdfParallelism?: number
  ): Promise<SymmetricCryptoKey> {
    const pinKey = await this.makeKey(pin, salt, kdf, kdfIterations, kdfMemory, kdfParallelism)
    return await this.stretchKey(pinKey)
  }

  async makeSendKey(keyMaterial: ArrayBuffer): Promise<SymmetricCryptoKey> {
    const salt = new Uint8Array([98, 105, 116, 119, 97, 114, 100, 101, 110, 45, 115, 101, 110, 100])
    const sendKey = await this.cryptoFunctionService.hkdf(
      keyMaterial,
      salt.buffer,
      "send",
      64,
      "sha256"
    )
    return new SymmetricCryptoKey(sendKey)
  }

  async hashPassword(
    password: string,
    key: SymmetricCryptoKey | null,
    hashPurpose?: HashPurpose
  ): Promise<string> {
    if (key == null) {
      key = await this.getKey()
    }
    if (password == null || key == null) {
      throw new Error("Invalid parameters.")
    }

    const iterations = hashPurpose === HashPurpose.LocalAuthorization ? 2 : 1
    const hash = await this.cryptoFunctionService.pbkdf2(key.key, password, "sha256", iterations)
    return Utils.fromBufferToB64(hash)
  }

  async hashPasswordAutofill(password: string, key: string): Promise<string> {
    if (password == null || key == null) {
      throw new Error("Invalid parameters.")
    }

    const iterations = 3 // for autofill :>
    const hash = await this.cryptoFunctionService.pbkdf2(key, password, "sha256", iterations)
    return Utils.fromBufferToB64(hash)
  }

  async makeEncKey(key: SymmetricCryptoKey): Promise<[SymmetricCryptoKey, EncString]> {
    const theKey = await this.getKeyForEncryption(key)
    const encKey = await this.cryptoFunctionService.randomBytes(64)
    return this.buildEncKey(theKey!, encKey)
  }

  async remakeEncKey(
    key: SymmetricCryptoKey,
    encKey?: SymmetricCryptoKey | null
  ): Promise<[SymmetricCryptoKey, EncString]> {
    if (encKey == null) {
      encKey = await this.getEncKey()
    }
    return this.buildEncKey(key, encKey!.key)
  }

  async encrypt(plainValue: string | ArrayBuffer, key?: SymmetricCryptoKey): Promise<EncString> {
    if (plainValue == null) {
      return Promise.resolve(null) as never
    }

    let plainBuf: ArrayBuffer
    if (typeof plainValue === "string") {
      plainBuf = Utils.fromUtf8ToArray(plainValue).buffer as ArrayBuffer
    } else {
      plainBuf = plainValue
    }

    const encObj = await this.aesEncrypt(plainBuf, key!)
    const iv = Utils.fromBufferToB64(encObj.iv)
    const data = Utils.fromBufferToB64(encObj.data)
    const mac = encObj.mac != null ? Utils.fromBufferToB64(encObj.mac) : null
    return new EncString(encObj.key.encType, data, iv, mac!)
  }

  async encryptToBytes(plainValue: ArrayBuffer, key?: SymmetricCryptoKey): Promise<EncArrayBuffer> {
    const encValue = await this.aesEncrypt(plainValue, key!)
    let macLen = 0
    if (encValue.mac != null) {
      macLen = encValue.mac.byteLength
    }

    const encBytes = new Uint8Array(1 + encValue.iv.byteLength + macLen + encValue.data.byteLength)
    encBytes.set([encValue.key.encType])
    encBytes.set(new Uint8Array(encValue.iv), 1)
    if (encValue.mac != null) {
      encBytes.set(new Uint8Array(encValue.mac), 1 + encValue.iv.byteLength)
    }

    encBytes.set(new Uint8Array(encValue.data), 1 + encValue.iv.byteLength + macLen)
    return new EncArrayBuffer(encBytes.buffer)
  }

  async rsaEncrypt(data: ArrayBuffer, publicKey?: ArrayBuffer | null): Promise<EncString> {
    if (publicKey == null) {
      publicKey = await this.getPublicKey()
    }
    if (publicKey == null) {
      throw new Error("Public key unavailable.")
    }

    const encBytes = await this.cryptoFunctionService.rsaEncrypt(data, publicKey, "sha1")
    return new EncString(EncryptionType.Rsa2048_OaepSha1_B64, Utils.fromBufferToB64(encBytes))
  }

  async rsaDecrypt(encValue: string, privateKeyValue?: ArrayBuffer | null): Promise<ArrayBuffer> {
    const headerPieces = encValue.split(".")
    let encType: EncryptionType | null = null
    let encPieces: string[] | null = null

    if (headerPieces.length === 1) {
      encType = EncryptionType.Rsa2048_OaepSha256_B64
      encPieces = [headerPieces[0]]
    } else if (headerPieces.length === 2) {
      try {
        encType = parseInt(headerPieces[0])
        encPieces = headerPieces[1]?.split("|")
      } catch (e) {
        //
      }
    }

    switch (encType) {
      case EncryptionType.Rsa2048_OaepSha256_B64:
      case EncryptionType.Rsa2048_OaepSha1_B64:
      // HmacSha256 types are deprecated
      case EncryptionType.Rsa2048_OaepSha256_HmacSha256_B64:
      case EncryptionType.Rsa2048_OaepSha1_HmacSha256_B64:
        break
      default:
        throw new Error("encType unavailable.")
    }

    if (encPieces == null || encPieces.length <= 0) {
      throw new Error("encPieces unavailable.")
    }

    const data = Utils.fromB64ToArray(encPieces[0]).buffer
    const privateKey = privateKeyValue ?? (await this.getPrivateKey())
    if (privateKey == null) {
      throw new Error("No private key.")
    }

    let alg: "sha1" | "sha256" = "sha1"
    switch (encType) {
      case EncryptionType.Rsa2048_OaepSha256_B64:
      case EncryptionType.Rsa2048_OaepSha256_HmacSha256_B64:
        alg = "sha256"
        break
      case EncryptionType.Rsa2048_OaepSha1_B64:
      case EncryptionType.Rsa2048_OaepSha1_HmacSha256_B64:
        break
      default:
        throw new Error("encType unavailable.")
    }

    return this.cryptoFunctionService.rsaDecrypt(data as ArrayBuffer, privateKey, alg)
  }

  // Wraps `data` (usually a symmetric key) for the owner of `publicKey`, using whichever
  // algorithm that key is for.
  async encryptToPublicKey(data: ArrayBuffer, publicKey: AsymmetricPublicKey): Promise<EncString> {
    if (data == null) {
      throw new Error("No data to encrypt.")
    }
    if (publicKey == null) {
      throw new Error("Public key unavailable.")
    }

    switch (publicKey.type) {
      case AsymmetricKeyType.Rsa2048:
        return this.rsaEncrypt(data, publicKey.key)
      case AsymmetricKeyType.MlKem768P384:
        return this.mlKemEncrypt(data, publicKey.key)
      default:
        throw new Error("Unsupported public key type.")
    }
  }

  // Picks the key to wrap a key for another user. Returns null if they have no key pair yet
  getRecipientPublicKey(keys: RecipientPublicKeys): AsymmetricPublicKey | null {
    if (keys?.pqPublicKey) {
      return AsymmetricPublicKey.fromB64(AsymmetricKeyType.MlKem768P384, keys.pqPublicKey)
    }
    if (keys?.publicKey) {
      return AsymmetricPublicKey.fromB64(AsymmetricKeyType.Rsa2048, keys.publicKey)
    }
    return null
  }

  // `getRecipientPublicKey`, then `encryptToPublicKey`. Returns null when the recipient has no
  // key pair yet.
  async encryptToRecipient(
    data: ArrayBuffer,
    keys: RecipientPublicKeys
  ): Promise<EncString | null> {
    const publicKey = this.getRecipientPublicKey(keys)
    return publicKey == null ? null : this.encryptToPublicKey(data, publicKey)
  }

  // Unwraps a value encrypted to the current user's public key. The algorithm is read from
  // the encryption type, so RSA-wrapped and ML-KEM-wrapped values both work.
  async decryptWithPrivateKey(encValue: string): Promise<ArrayBuffer> {
    const encString = new EncString(encValue)
    if (encString.encryptionType === EncryptionType.MlKem768P384_AesCbc256_HmacSha256_B64) {
      return this.mlKemDecrypt(encString)
    }
    return this.rsaDecrypt(encValue)
  }

  // Identifies a share key without revealing it. Sent as `key_id` with writes to a share, so the
  // server can reject a write made with a key the share was rotated away from.
  // See core-js docs/post-quantum/format.md#share-key-id
  async getShareKeyId(key: SymmetricCryptoKey): Promise<string> {
    const cached = this.shareKeyIds.get(key)
    if (cached != null) {
      return cached
    }
    const id = Utils.fromBufferToB64(
      await this.cryptoFunctionService.hkdf(key.key, "locker-share-key-id", "v1", 16, "sha256")
    )
    this.shareKeyIds.set(key, id)
    return id
  }

  async decryptToBytes(
    encString: EncString,
    key?: SymmetricCryptoKey
  ): Promise<ArrayBuffer | null> {
    const iv = Utils.fromB64ToArray(encString.iv!).buffer
    const data = Utils.fromB64ToArray(encString.data!).buffer

    const mac = encString.mac ? Utils.fromB64ToArray(encString.mac).buffer : null
    const decipher = await this.aesDecryptToBytes(
      encString.encryptionType!,
      data as ArrayBuffer,
      iv as ArrayBuffer,
      mac as ArrayBuffer,
      key!
    )

    if (decipher == null) {
      return null
    }

    return decipher
  }

  async decryptToUtf8(encString: EncString, key?: SymmetricCryptoKey): Promise<string | null> {
    return await this.aesDecryptToUtf8(
      encString.encryptionType!,
      encString.data!,
      encString.iv!,
      encString.mac!,
      key!
    )
  }

  async decryptFromBytes(
    encBuf: ArrayBuffer,
    key: SymmetricCryptoKey
  ): Promise<ArrayBuffer | null> {
    if (encBuf == null) {
      throw new Error("no encBuf.")
    }

    const encBytes = new Uint8Array(encBuf)
    const encType = encBytes[0]
    let ctBytes: Uint8Array | null = null
    let ivBytes: Uint8Array | null = null
    let macBytes: Uint8Array | null = null

    switch (encType) {
      case EncryptionType.AesCbc128_HmacSha256_B64:
      case EncryptionType.AesCbc256_HmacSha256_B64:
        if (encBytes.length <= 49) {
          // 1 + 16 + 32 + ctLength
          return null
        }

        ivBytes = encBytes.slice(1, 17)
        macBytes = encBytes.slice(17, 49)
        ctBytes = encBytes.slice(49)
        break
      case EncryptionType.AesCbc256_B64:
        if (encBytes.length <= 17) {
          // 1 + 16 + ctLength
          return null
        }

        ivBytes = encBytes.slice(1, 17)
        ctBytes = encBytes.slice(17)
        break
      default:
        return null
    }

    return await this.aesDecryptToBytes(
      encType,
      ctBytes.buffer as ArrayBuffer,
      ivBytes.buffer as ArrayBuffer,
      (macBytes != null ? macBytes.buffer : null) as ArrayBuffer,
      key
    )
  }

  // EFForg/OpenWireless
  // ref https://github.com/EFForg/OpenWireless/blob/master/app/js/diceware.js
  async randomNumber(min: number, max: number): Promise<number> {
    let rval = 0
    const range = max - min + 1
    const bitsNeeded = Math.ceil(Math.log2(range))
    if (bitsNeeded > 53) {
      throw new Error("We cannot generate numbers larger than 53 bits.")
    }

    const bytesNeeded = Math.ceil(bitsNeeded / 8)
    const mask = Math.pow(2, bitsNeeded) - 1
    // 7776 -> (2^13 = 8192) -1 == 8191 or 0x00001111 11111111

    // Fill a byte array with N random numbers
    const byteArray = new Uint8Array(await this.cryptoFunctionService.randomBytes(bytesNeeded))

    let p = (bytesNeeded - 1) * 8
    for (let i = 0; i < bytesNeeded; i++) {
      rval += byteArray[i] * Math.pow(2, p)
      p -= 8
    }

    // Use & to apply the mask and reduce the number of recursive lookups
    // tslint:disable-next-line
    rval = rval & mask

    if (rval >= range) {
      // Integer out of acceptable range
      return this.randomNumber(min, max)
    }

    // Return an integer that falls within the range
    return min + rval
  }

  async validateKey(key: SymmetricCryptoKey) {
    try {
      const encPrivateKey = await this.storageService.get<string>(Keys.encPrivateKey)
      const encKey = await this.getEncKey(key)
      if (encPrivateKey == null || encKey == null) {
        return false
      }

      const privateKey = await this.decryptToBytes(new EncString(encPrivateKey), encKey!)
      await this.cryptoFunctionService.rsaExtractPublicKey(privateKey!)
    } catch (e) {
      return false
    }

    return true
  }

  // Helpers

  private privateKeyStorageKey(type: AsymmetricKeyType): string {
    const storageKey = PrivateKeyStorageKeys[type]
    if (storageKey == null) {
      throw new Error("Unsupported key type.")
    }
    return storageKey
  }

  // Older versions kept decrypted org keys in the keychain under their org ID. That copy went
  // stale when a share key was rotated, so it is no longer read, only deleted.
  private async removeLegacyDecOrgKeys(): Promise<void> {
    if (this.legacyDecOrgKeysRemoved) {
      return
    }
    await removeSecure("decOrgKeys")
    this.legacyDecOrgKeysRemoved = true
  }

  private async mlKemEncrypt(data: ArrayBuffer, publicKey: ArrayBuffer): Promise<EncString> {
    const [encapsulatedKey, sharedSecret] = await this.cryptoFunctionService.kemEncapsulate(
      publicKey,
      "mlkem768-p384"
    )
    const wrapKey = await this.makeKemWrapKey(sharedSecret)
    const inner = await this.encrypt(data, wrapKey)
    return new EncString(
      EncryptionType.MlKem768P384_AesCbc256_HmacSha256_B64,
      inner.data,
      inner.iv,
      inner.mac,
      Utils.fromBufferToB64(encapsulatedKey)
    )
  }

  private async mlKemDecrypt(encString: EncString): Promise<ArrayBuffer> {
    if (
      encString.encapsulatedKey == null ||
      encString.iv == null ||
      encString.data == null ||
      encString.mac == null
    ) {
      throw new Error("encPieces unavailable.")
    }

    const privateKey = await this.getPrivateKey(AsymmetricKeyType.MlKem768P384)
    if (privateKey == null) {
      throw new Error("No post-quantum private key.")
    }

    const sharedSecret = await this.cryptoFunctionService.kemDecapsulate(
      Utils.fromB64ToArray(encString.encapsulatedKey).buffer as ArrayBuffer,
      privateKey,
      "mlkem768-p384"
    )
    const wrapKey = await this.makeKemWrapKey(sharedSecret)
    const inner = new EncString(
      EncryptionType.AesCbc256_HmacSha256_B64,
      encString.data,
      encString.iv,
      encString.mac
    )
    const decValue = await this.decryptToBytes(inner, wrapKey)
    if (decValue == null) {
      throw new Error("Unable to decrypt with post-quantum private key.")
    }
    return decValue
  }

  // KEM shared secret -> 64-byte AES-256-CBC + HMAC-SHA256 key.
  private async makeKemWrapKey(sharedSecret: ArrayBuffer): Promise<SymmetricCryptoKey> {
    const key = await this.cryptoFunctionService.hkdf(
      sharedSecret,
      "locker-kem-key-wrap",
      "mlkem768-p384-aes256cbc-hmacsha256-v1",
      64,
      "sha256"
    )
    return new SymmetricCryptoKey(key, EncryptionType.AesCbc256_HmacSha256_B64)
  }

  protected async storeKey(key: SymmetricCryptoKey) {
    if ((await this.shouldStoreKey("auto")) || (await this.shouldStoreKey("biometric"))) {
      // this.secureStorageService.save(Keys.key, key.keyB64);
      this.secureStorageService.save(Keys.key, key.keyB64, { keySuffix: "auto" })
      this.secureStorageService.save(Keys.key, key.keyB64, { keySuffix: "biometric" })
    } else {
      // this.secureStorageService.remove(Keys.key);
      this.secureStorageService.remove(Keys.key, { keySuffix: "auto" })
      this.secureStorageService.remove(Keys.key, { keySuffix: "biometric" })
    }
  }

  protected async shouldStoreKey(keySuffix: KeySuffixOptions) {
    let shouldStoreKey = false
    if (keySuffix === "auto") {
      const vaultTimeout = await this.storageService.get<number>(ConstantsService.vaultTimeoutKey)
      shouldStoreKey = vaultTimeout == null
    } else if (keySuffix === "biometric") {
      const biometricUnlock = await this.storageService.get<boolean>(
        ConstantsService.biometricUnlockKey
      )
      shouldStoreKey = biometricUnlock && this.platformUtilService.supportsSecureStorage()
    }
    return shouldStoreKey
  }

  protected retrieveKeyFromStorage(keySuffix: KeySuffixOptions) {
    return this.secureStorageService.get<string>(Keys.key, { keySuffix })
  }

  private async aesEncrypt(data: ArrayBuffer, key: SymmetricCryptoKey): Promise<EncryptedObject> {
    const obj = new EncryptedObject()
    obj.key = (await this.getKeyForEncryption(key)) as SymmetricCryptoKey
    obj.iv = await this.cryptoFunctionService.randomBytes(16)
    obj.data = await this.cryptoFunctionService.aesEncrypt(data, obj.iv, obj.key.encKey!)

    if (obj.key.macKey != null) {
      const macData = new Uint8Array(obj.iv.byteLength + obj.data.byteLength)
      macData.set(new Uint8Array(obj.iv), 0)
      macData.set(new Uint8Array(obj.data), obj.iv.byteLength)
      obj.mac = await this.cryptoFunctionService.hmac(macData.buffer, obj.key.macKey, "sha256")
    }

    return obj
  }

  private async aesDecryptToUtf8(
    encType: EncryptionType,
    data: string,
    iv: string,
    mac: string,
    key: SymmetricCryptoKey
  ): Promise<string | null> {
    const keyForEnc = await this.getKeyForEncryption(key)
    const theKey = this.resolveLegacyKey(encType, keyForEnc!)

    if (theKey.macKey != null && mac == null) {
      this.logService.error("mac required.")
      return null
    }

    if (theKey.encType !== encType) {
      this.logService.error("encType unavailable.")
      return null
    }

    const fastParams = this.cryptoFunctionService.aesDecryptFastParameters(data, iv, mac, theKey)
    if (fastParams.macKey != null && fastParams.mac != null) {
      const computedMac = await this.cryptoFunctionService.hmacFast(
        fastParams.macData,
        fastParams.macKey,
        "sha256"
      )
      const macsEqual = await this.cryptoFunctionService.compareFast(fastParams.mac, computedMac)
      if (!macsEqual) {
        this.logService.error("mac failed.")
        return null
      }
    }

    return this.cryptoFunctionService.aesDecryptFast(fastParams)
  }

  private async aesDecryptToBytes(
    encType: EncryptionType,
    data: ArrayBuffer,
    iv: ArrayBuffer,
    mac: ArrayBuffer,
    key: SymmetricCryptoKey
  ): Promise<ArrayBuffer | null> {
    const keyForEnc = await this.getKeyForEncryption(key)
    const theKey = this.resolveLegacyKey(encType, keyForEnc!)

    if (theKey.macKey != null && mac == null) {
      return null
    }

    if (theKey.encType !== encType) {
      return null
    }

    if (theKey.macKey != null && mac != null) {
      const macData = new Uint8Array(iv.byteLength + data.byteLength)
      macData.set(new Uint8Array(iv), 0)
      macData.set(new Uint8Array(data), iv.byteLength)
      const computedMac = await this.cryptoFunctionService.hmac(
        macData.buffer,
        theKey.macKey,
        "sha256"
      )
      if (computedMac === null) {
        return null
      }

      const macsMatch = await this.cryptoFunctionService.compare(mac, computedMac)
      if (!macsMatch) {
        this.logService.error("mac failed.")
        return null
      }
    }

    return await this.cryptoFunctionService.aesDecrypt(data, iv, theKey.encKey!)
  }

  private async getKeyForEncryption(key?: SymmetricCryptoKey): Promise<SymmetricCryptoKey | null> {
    if (key != null) {
      return key
    }

    const encKey = await this.getEncKey()
    if (encKey != null) {
      return encKey
    }

    return await this.getKey()
  }

  private resolveLegacyKey(encType: EncryptionType, key: SymmetricCryptoKey): SymmetricCryptoKey {
    if (
      encType === EncryptionType.AesCbc128_HmacSha256_B64 &&
      key.encType === EncryptionType.AesCbc256_B64
    ) {
      // Old encrypt-then-mac scheme, make a new key
      if (this.legacyEtmKey == null) {
        this.legacyEtmKey = new SymmetricCryptoKey(key.key, EncryptionType.AesCbc128_HmacSha256_B64)
      }
      return this.legacyEtmKey
    }

    return key
  }

  private async stretchKey(key: SymmetricCryptoKey): Promise<SymmetricCryptoKey> {
    const newKey = new Uint8Array(64)
    const encKey = await this.cryptoFunctionService.hkdfExpand(key.key, "enc", 32, "sha256")
    const macKey = await this.cryptoFunctionService.hkdfExpand(key.key, "mac", 32, "sha256")
    newKey.set(new Uint8Array(encKey))
    newKey.set(new Uint8Array(macKey), 32)
    return new SymmetricCryptoKey(newKey.buffer)
  }

  private async hashPhrase(hash: ArrayBuffer, minimumEntropy = 64) {
    const entropyPerWord = Math.log(EEFLongWordList.length) / Math.log(2)
    let numWords = Math.ceil(minimumEntropy / entropyPerWord)

    const hashArr = Array.from(new Uint8Array(hash))
    const entropyAvailable = hashArr.length * 4
    if (numWords * entropyPerWord > entropyAvailable) {
      throw new Error("Output entropy of hash function is too small")
    }

    const phrase: string[] = []
    let hashNumber = bigInt.fromArray(hashArr, 256)
    while (numWords--) {
      const remainder = hashNumber.mod(EEFLongWordList.length)
      hashNumber = hashNumber.divide(EEFLongWordList.length)
      phrase.push(EEFLongWordList[remainder as any])
    }
    return phrase
  }

  private async buildEncKey(
    key: SymmetricCryptoKey,
    encKey: ArrayBuffer
  ): Promise<[SymmetricCryptoKey, EncString]> {
    let encKeyEnc: EncString | null = null
    if (key.key.byteLength === 32) {
      const newKey = await this.stretchKey(key)
      encKeyEnc = await this.encrypt(encKey, newKey)
    } else if (key.key.byteLength === 64) {
      encKeyEnc = await this.encrypt(encKey, key)
    } else {
      throw new Error("Invalid key size.")
    }
    return [new SymmetricCryptoKey(encKey), encKeyEnc]
  }
}
