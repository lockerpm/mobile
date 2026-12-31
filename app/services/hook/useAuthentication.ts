import moment from "moment"
import DeviceInfo from "react-native-device-info"

import { useStores } from "app/models"
import { removeSecure } from "app/utils/storage"
import { AsymmetricKeyType, CipherType } from "core/enums"
import { SymmetricCryptoKey } from "core/models/domain"
import { CipherRequest } from "core/models/request"
import { CipherView, LoginUriView, LoginView } from "core/models/view"

import { useAppLocale } from "@/i18n"
import { MPEncodeConfig, SessionSnapshot } from "@/static/types/user.types"
import { autofillKeyChain } from "@/utils/autofill.ios"
import { delay } from "@/utils/delay"
import { Logger } from "@/utils/logger"

import { useHelper } from "./useHelper"
import { useSocialLogout } from "./useSocialLogin"
import { useCoreService } from "../coreService"
import { getDeviceAuthCapabilities, promptDeviceAuth, useToast } from "../utils"

export function useAuthentication() {
  const { uiStore, user, cipherStore, folderStore, collectionStore, toolStore, enterpriseStore } =
    useStores()
  const {
    cryptoService,
    userService,
    folderService,
    cipherService,
    collectionService,
    platformUtilsService,
    messagingService,
    tokenService,
  } = useCoreService()
  const { translate } = useAppLocale()
  const { setApiTokens, setVaultTokens } = useHelper()
  const { notify, notifyTx, notifyApiError } = useToast()
  const { logoutAllServices } = useSocialLogout()

  // -------------------- AUTHENTICATION --------------------

  // Login vault using API
  const _loginUsingApi = async (
    keyConfig: {
      key: SymmetricCryptoKey
      keyHash: string
    } & MPEncodeConfig,
    masterPassword?: string,
    createMasterPasswordItem?: () => Promise<void>,
    onPremiseData?: boolean,
    validateSession?: (data: SessionSnapshot) => Promise<boolean>
  ) => {
    // Session login API
    const res = await user.sessionLogin({
      client_id: "mobile",
      password: keyConfig.keyHash, // keyHash,
      device_name: platformUtilsService.getDeviceString(),
      device_type: platformUtilsService.getDevice(),
      // device_identifier: await storageService.get('device_id') || randomString(),
      device_identifier: await DeviceInfo.getUniqueId(),
      email: user.email,
    })
    if (res.kind === "unauthorized") {
      notifyTx("error", "error:token_expired")
      return { kind: "unauthorized" }
    }

    if (res.kind !== "ok") {
      if (res.kind === "bad-data") {
        if (res.data.code === "1008") {
          notify(
            "error",
            `${translate("error:login_locked")} ${moment
              .duration(res.data.wait, "seconds")
              .humanize()}`
          )
        } else if (res.data.code === "1009") {
          return { kind: "enterprise-lock" }
        } else if (res.data.code === "1010") {
          return { kind: "enterprise-system-lock" }
        } else if (res.data.code === "1011") {
          return { kind: "enterprise-belongs" }
        } else if (res.data.code === "0004") {
          notifyTx("error", "error:incorrect_pw")
        } else {
          notifyApiError(res)
        }
        return res
      }
      notifyTx("error", "error:session_login_failed")
      return res
    }

    if (validateSession && !(await validateSession(res.data))) {
      notifyTx("error", "error:session_login_failed")
      return { kind: "bad-data" }
    }

    setVaultTokens(res.data?.access_token ?? "")

    if (onPremiseData) {
      setApiTokens(res.data?.access_token)
    }
    await Promise.all([user.getUser(), user.getUserPw()])

    // Setup service
    messagingService.send("loggedIn")

    await tokenService.setTokens(res.data.access_token, res.data.refresh_token)
    await userService.setInformation(
      tokenService.getUserId(),
      user.email,
      keyConfig.kdf,
      keyConfig.kdf_version ?? 0,
      keyConfig.kdf_iterations,
      keyConfig.kdf_memory ?? 0,
      keyConfig.kdf_parallelism ?? 0
    )
    await cryptoService.setKey(keyConfig.key)
    await cryptoService.setKeyHash(keyConfig.keyHash, true)
    await cryptoService.setEncKey(res.data.key)
    // Drop the stored pairs first: the server may have cleared the post-quantum one since (password
    // reset), and `setEncPrivateKey` ignores null. A leftover would wrap new share keys to a dead
    // key and stop a new pair from being created.
    await cryptoService.clearKeyPair()
    await cryptoService.setEncPrivateKey(res.data.private_key)
    await cryptoService.setEncPrivateKey(res.data.pq_private_key, AsymmetricKeyType.MlKem768P384)
    // setup service offline
    if (masterPassword) {
      const autofillHashedPassword = await cryptoService.hashPasswordAutofill(
        masterPassword,
        keyConfig.key.keyB64
      )
      await cryptoService.setAutofillKeyHash(autofillHashedPassword)
      // await syncAutofillData();
    }

    if (res.data.has_no_master_pw_item && createMasterPasswordItem !== undefined) {
      await createMasterPasswordItem()
      uiStore.setHasNoMasterPwItem(true)
    }
    return { kind: "ok" }
  }

  // Session login
  const sessionLogin = async (
    encodeConfig: MPEncodeConfig,
    masterPassword: string,
    createMasterPasswordItem?: () => Promise<void>,
    onPremiseData?: boolean
  ): Promise<{ kind: string }> => {
    try {
      await delay(100)

      const key = await cryptoService.makeKey(
        masterPassword,
        user.email,
        encodeConfig.kdf,
        encodeConfig.kdf_iterations,
        encodeConfig.kdf_memory,
        encodeConfig.kdf_parallelism
      )

      // Offline compare
      if (uiStore.isOffline) {
        const storedKeyHash = await cryptoService.getKeyHash()
        if (storedKeyHash) {
          const passwordValid = await cryptoService.compareAndUpdateKeyHash(masterPassword, key)
          if (passwordValid) {
            messagingService.send("loggedIn")

            // Fake set key
            await cryptoService.setKey(key)
            const autofillHashedPassword = await cryptoService.hashPasswordAutofill(
              masterPassword,
              key.keyB64
            )
            await cryptoService.setAutofillKeyHash(autofillHashedPassword)
            return { kind: "ok" }
          }
        }
      }

      // Online session login
      const keyHash = await cryptoService.hashPassword(masterPassword, key)

      return _loginUsingApi(
        {
          key,
          keyHash,
          ...encodeConfig,
        },
        masterPassword,
        createMasterPasswordItem,
        onPremiseData
      )
    } catch (e) {
      Logger.error("sessionLogin: " + e)
      notifyTx("error", "error:session_login_failed")
      return { kind: "bad-data" }
    }
  }

  // Passkey (PRF) login, the key derived from the passkey is used in place of the master key
  const passkeyLogin = async (
    encodeConfig: MPEncodeConfig,
    passkeyKey: { key: SymmetricCryptoKey; keyHash: string }
  ): Promise<{ kind: string }> => {
    try {
      return await _loginUsingApi(
        { ...encodeConfig, ...passkeyKey },
        undefined,
        undefined,
        undefined,
        // The returned vault key must be protected by this passkey before anything is stored
        async (data) =>
          (await cryptoService.decryptEncKey(data.key, passkeyKey.key).catch(() => null)) != null
      )
    } catch (e) {
      Logger.error("passkeyLogin: " + e)
      notifyTx("error", "error:session_login_failed")
      return { kind: "bad-data" }
    }
  }

  // Biometric login
  const biometricLogin = async (encodeConfig: MPEncodeConfig): Promise<{ kind: string }> => {
    try {
      await delay(100)
      const { hasBiometric, hasDevicePasscode } = await getDeviceAuthCapabilities()
      if (!hasBiometric && !hasDevicePasscode) {
        notifyTx("error", "error:biometric_not_support")
        return { kind: "bad-data" }
      }

      // Validate biometric (or device passcode fallback)
      const { success, error } = await promptDeviceAuth({
        promptMessage: translate("common:unlock_locker"),
        allowDeviceCredential: true,
        fallbackLabel: translate("common:use_device_passcode"),
      })
      if (!success) {
        if (error !== "user_cancel" && error !== "system_cancel") {
          notifyTx(
            "error",
            hasBiometric ? "error:biometric_unlock_failed" : "error:device_passcode_unlock_failed"
          )
        }
        return { kind: "bad-data" }
      }
      // Offline login
      if (uiStore.isOffline) {
        const hasKey = await cryptoService.hasKey()
        if (!hasKey) {
          notifyTx("error", "error:session_login_failed")
          return { kind: "bad-data" }
        }
        // Fake set key
        messagingService.send("loggedIn")
        const storedKey = await cryptoService.getKey()
        await cryptoService.setKey(storedKey)
        return { kind: "ok" }
      }

      // Online login
      const key = await cryptoService.getKey()
      const keyHash = await cryptoService.getKeyHash()
      return _loginUsingApi({
        key: key!,
        keyHash: keyHash!,
        ...encodeConfig,
      })
    } catch {
      return { kind: "bad-data" }
    }
  }

  // Set master password
  const registerLocker = async (
    masterPassword: string,
    hint: string,
    passwordStrength: number,
    encodeConfig: MPEncodeConfig
  ) => {
    try {
      await delay(100)
      const referenceData = ""
      const key = await cryptoService.makeKey(
        masterPassword,
        user.email,
        encodeConfig.kdf,
        encodeConfig.kdf_iterations,
        encodeConfig.kdf_memory,
        encodeConfig.kdf_parallelism
      )
      const encKey = await cryptoService.makeEncKey(key)
      const hashedPassword = await cryptoService.hashPassword(masterPassword, key)
      const keys = await cryptoService.makeKeyPair(encKey[0])

      const res = await user.registerLocker({
        name: user.full_name,
        email: user.email,
        master_password_hash: hashedPassword,
        master_password_hint: hint,
        key: encKey[1].encryptedString,
        kdf: encodeConfig.kdf,
        kdf_iterations: encodeConfig.kdf_iterations,
        kdf_memory: encodeConfig.kdf_memory,
        kdf_parallelism: encodeConfig.kdf_parallelism,
        reference_data: referenceData,
        keys: {
          public_key: keys[0],
          encrypted_private_key: keys[1].encryptedString,
        },
        score: passwordStrength,
      })

      // API failed
      if (res.kind !== "ok") {
        notifyApiError(res)
        return { kind: "bad-data" }
      }

      await cryptoService.setKey(key)
      await cryptoService.setKeyHash(hashedPassword, true)
      await cryptoService.setEncKey(encKey[1].encryptedString)
      await cryptoService.setEncPrivateKey(keys[1].encryptedString)

      const autofillHashedPassword = await cryptoService.hashPasswordAutofill(
        masterPassword,
        key.keyB64
      )
      await cryptoService.setAutofillKeyHash(autofillHashedPassword)

      // Success
      notifyTx("success", "success:master_password_updated")

      await delay(300)

      return { kind: "ok" }
    } catch (e) {
      Logger.error("registerLocker: " + e)
      notifyTx("error", "error:something_went_wrong")
      return { kind: "bad-data" }
    }
  }

  const _createMasterPwItem = (newPassword: string) => {
    const cipher = new CipherView()
    cipher.type = CipherType.Login
    const loginData = new LoginView()
    loginData.username = "locker.io"
    loginData.password = newPassword
    const uriView = new LoginUriView()
    uriView.uri = "https://locker.io"
    loginData.uris = [uriView]
    cipher.login = loginData
    cipher.name = "Locker Master Password"
    return cipher
  }

  const _createMasterPwItemRequest = async (newPassword: string) => {
    try {
      const cipher = _createMasterPwItem(newPassword)
      const cipherEnc = await cipherService.encrypt(cipher)
      const data = new CipherRequest(cipherEnc)
      data.type = CipherType.MasterPassword
      return data
    } catch (e) {
      Logger.error("_createMasterPwItemRequest: ", e)
      return null
    }
  }

  // Change master password
  const changeMasterPassword = async (
    oldPassword: string,
    newPassword: string,
    hint: string,
    encodeConfig: MPEncodeConfig
  ): Promise<{ kind: string }> => {
    try {
      // createMasterPwItem
      const data = await _createMasterPwItemRequest(newPassword)

      await delay(100)
      const key = await cryptoService.makeKey(
        newPassword,
        user.email,
        encodeConfig.kdf,
        encodeConfig.kdf_iterations,
        encodeConfig.kdf_memory,
        encodeConfig.kdf_parallelism
      )
      const keyHash = await cryptoService.hashPassword(newPassword, key)
      let encKey = null
      const existingEncKey = await cryptoService.getEncKey()
      if (existingEncKey == null) {
        encKey = await cryptoService.makeEncKey(key)
      } else {
        encKey = await cryptoService.remakeEncKey(key)
      }

      // Derive from the old password, the stored key comes from a passkey after a passkey unlock
      const oldKey = await cryptoService.makeKey(
        oldPassword,
        user.email,
        userService.getKdf(),
        userService.getKdfIterations(),
        userService.getKdfMemory(),
        userService.getKdfParallelism()
      )
      const oldKeyHash = await cryptoService.hashPassword(oldPassword, oldKey)
      // Send API
      const res = await user.changeMasterPassword({
        key: encKey[1].encryptedString,
        new_master_password_hash: keyHash,
        master_password_hash: oldKeyHash,
        master_password_cipher: data,
        new_master_password_hint: hint || undefined,
        kdf: encodeConfig.kdf,
        kdf_iterations: encodeConfig.kdf_iterations,
        kdf_memory: encodeConfig.kdf_memory ?? 0,
        kdf_parallelism: encodeConfig.kdf_parallelism ?? 0,
      })
      if (res.kind !== "ok") {
        notifyApiError(res)
        return { kind: "bad-data" }
      }

      // Setup service
      notifyTx("success", "success:master_password_updated")
      await cryptoService.clearKeys()
      await logout()
      return { kind: "ok" }
    } catch (e) {
      Logger.error("changeMasterPassword: " + e)
      notifyTx("error", "error:something_went_wrong")
      return { kind: "bad-data" }
    }
  }

  // Logout
  const logout = async () => {
    try {
      await Promise.all([user.updateFCM(null), user.logout(), clearAllData(), logoutAllServices()])
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("logout: " + e)
    }
  }

  // Lock screen
  const lock = async () => {
    folderService.clearCache()
    cipherService.clearCache()
    collectionService.clearCache()

    cipherStore.lock()
    collectionStore.lock()
    folderStore.lock()
    toolStore.lock()
    user.lock()
  }

  // Clear all data
  const clearAllData = async (dataOnly?: boolean) => {
    try {
      cipherStore.clearStore(dataOnly)
      collectionStore.clearStore(dataOnly)
      folderStore.clearStore(dataOnly)
      toolStore.clearStore(dataOnly)
      enterpriseStore.clearStore(dataOnly)

      // Reset shared data
      await autofillKeyChain.resetAll()

      // Decrypted org keys kept by older versions
      await removeSecure("decOrgKeys")

      // Clear services
      await Promise.all([
        folderService.clearCache(),
        cipherService.clearCache(),
        // searchService.clearCache()
        collectionService.clearCache(),
      ])

      const userId = await userService.getUserId()
      await Promise.all([
        folderService.clear(userId),
        cipherService.clear(userId),
        collectionService.clear(userId),
        cryptoService.clearKeys(),
        userService.clear(),
      ])
    } catch (e) {
      Logger.error("clearAllData: " + e)
    }
  }

  return {
    sessionLogin,
    biometricLogin,
    passkeyLogin,

    logout,
    lock,
    registerLocker,
    changeMasterPassword,
    clearAllData,
  }
}
