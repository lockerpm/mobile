import { Platform } from "react-native"
import chunk from "lodash/chunk"

import { useStores } from "app/models"
import { FREE_PLAN_LIMIT, IMPORT_BATCH_SIZE, TEMP_PREFIX } from "app/static/constants"
import { GetCiphersParams } from "app/static/types"
import { AccountRoleText, EmergencyAccessType } from "app/static/types/enum"
import { AnalyticEvents, logFirebaseEvent } from "app/utils/analytics"
import { AppEventType, EventBus } from "app/utils/eventBus"
import { SyncQueue } from "app/utils/queue"
import { CipherType } from "core/enums"
import { CipherData, FolderData } from "core/models/data"
import { Cipher, SymmetricCryptoKey } from "core/models/domain"
import { ImportResult } from "core/models/domain/importResult"
import { CipherRequest, FolderRequest } from "core/models/request"
import { CollectionRequest } from "core/models/request/collectionRequest"
import { ImportCiphersRequest } from "core/models/request/importCiphersRequest"
import { KvpRequest } from "core/models/request/kvpRequest"
import { CipherView, LoginUriView, LoginView } from "core/models/view"
import { CollectionView } from "core/models/view/collectionView"
import { Fido2CredentialView } from "core/models/view/fido2CredentialView"
import { FolderView } from "core/models/view/folderView"

import { useAppLocale } from "@/i18n"
import {
  IosAutofillOTP,
  IosAutofillPassword,
  IosAutofillTemporaryPasskey,
  IosAutofillTemporaryPassword,
  autofillKeyChain,
} from "@/utils/autofill.ios"
import { Logger } from "@/utils/logger"

import { useToast } from "../utils"
import { ItemContent, LatestCipher, sendToShare } from "./shareWrite"
import { useCipherHelper } from "./useCipherHelper"
import { useHelper } from "./useHelper"
import { useShareKeys } from "./useShareKeys"
import { useCoreService } from "../coreService"

export function useCipherData() {
  const { cipherStore, folderStore, uiStore, collectionStore, user, enterpriseStore } = useStores()
  const {
    userService,
    cipherService,
    folderService,
    storageService,
    collectionService,
    searchService,
    syncService,
    cryptoService,
  } = useCoreService()
  const { translate } = useAppLocale()
  const { randomString } = useHelper()
  const { notify, notifyTx, notifyApiError } = useToast()
  const { newCipher } = useCipherHelper()
  const { wrapKeyFor, refreshShareKeys, fetchLatestCipher } = useShareKeys()
  const syncQueue = SyncQueue

  // ----------------------------- METHODS ---------------------------
  // Get ciphers
  const getCiphers = async (params: GetCiphersParams) => {
    try {
      const deletedFilter = (c: CipherView) => c.isDeleted === params.deleted
      const filters = [deletedFilter, ...params.filters]
      if (!params.includeExtensions) {
        filters.unshift((c: CipherView) => ![CipherType.TOTP].includes(c.type))
      }
      return (await searchService.searchCiphers(params.searchText || "", filters, null)) || []
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("getCiphers: " + e)
      return []
    }
  }

  // Get cipher by id
  const getCipherById = async (id: string) => {
    const ciphers = await getCiphers({
      deleted: false,
      searchText: "",
      filters: [(c) => c.id === id],
    })
    return ciphers[0] || new CipherView()
  }

  // Prepare to save password
  const createMasterPasswordItem = async (masterPassword: string, passwordStrength: number) => {
    const payload: CipherView = newCipher(CipherType.MasterPassword)

    const data = new LoginView()
    data.username = "locker.io"
    data.password = masterPassword

    const uriView = new LoginUriView()
    uriView.uri = "https://locker.io"
    data.uris = [uriView]

    payload.name = "Locker Master Password"
    payload.login = data

    const res = await createCipher(payload, passwordStrength, [], true)
    if (res.kind !== "ok") {
      notifyTx("error", "error:master_password")
    }
  }

  const createRandomPasswords = async (params: { count: number; type: CipherType }) => {
    const { count, type } = params

    for (let i = 0; i < count; i++) {
      const name = Math.random().toString()

      const payload = newCipher(type)
      payload.name = name
      const passwordStrength = 1
      await createCipher(payload, passwordStrength, [])
    }

    notify("success", "Done")
  }

  // Reload offline cache
  const reloadCache = async (options?: { isOnline?: boolean; notCipher?: boolean }) => {
    Logger.debug("reload cache")
    cipherStore.setLastCacheUpdate()
    if (!options?.notCipher) {
      cipherService.clearCache()
    }
    folderService.clearCache()
    collectionService.clearCache()
    await Promise.all([loadFolders(), loadCollections(), loadOrganizations()])

    await _updateAutofillData()
    EventBus.emit(AppEventType.PASSWORD_UPDATE, null)
  }

  // Reload offline cache of a single cipher only
  const minimalReloadCache = async (payload: { cipher?: CipherView; deletedIds?: string[] }) => {
    const { cipher, deletedIds } = payload
    Logger.debug("minimal reload cache")

    if (cipher) {
      cipherService.csUpdateDecryptedCache([cipher])
    }
    if (deletedIds) {
      cipherService.csDeleteFromDecryptedCache(deletedIds)
    }

    await Promise.all([loadFolders(), loadCollections(), loadOrganizations()])
    _updateAutofillData()
    if (uiStore.hasNoMasterPwItem) {
      startSyncProcess(Date.now())
      uiStore.setHasNoMasterPwItem(false)
    }
    cipherStore.setLastCacheUpdate()

    if (cipher?.type === CipherType.Login || !!deletedIds) {
      EventBus.emit(AppEventType.PASSWORD_UPDATE, null)
    }
  }

  // Sync gradually
  const startSyncProcess = (bumpTimestamp: number) => {
    syncQueue.clear()
    return syncQueue.add(async () => {
      try {
        const pageSize = 300
        let page = 1
        let cipherIds: string[] = []
        cipherStore.setIsSynching(true)
        // Sync api
        let res = await cipherStore.syncData(page, pageSize)
        if (res.kind !== "ok") {
          notifyApiError(res)
          return res
        }

        // Set last sync
        cipherStore.setLastSync(bumpTimestamp)
        await syncService.setLastSync(new Date(bumpTimestamp))
        // Sync service with data from first page
        const userId = await userService.getUserId()
        await syncService.syncProfile(res.data.profile)
        await syncService.syncFolders(userId, res.data.folders)
        await syncService.syncCollections(res.data.collections)
        await syncService.syncSomeCiphers(userId, res.data.ciphers)
        await syncService.syncSends(userId, res.data.sends)
        await syncService.syncSettings(userId, res.data.domains)
        await syncService.syncPolicies(res.data.policies)
        await syncQuickShares()
        cipherIds = res.data.ciphers.map((c) => c.id)
        // Load all loaded data
        loadOrganizations()
        cipherStore.setLastCacheUpdate()
        // Sync other ciphers
        const totalCipherCount = res.data.count?.ciphers ?? 0
        while (page * pageSize < totalCipherCount) {
          page += 1
          res = await cipherStore.syncData(page, pageSize)
          if (res.kind !== "ok") {
            notifyApiError(res)
            return res
          }
          await syncService.syncSomeCiphers(userId, res.data.ciphers)
          cipherIds = [...cipherIds, ...res.data.ciphers.map((c) => c.id)]
          cipherStore.setLastCacheUpdate()
        }

        // Clear deleted ciphers
        const deletedIds: string[] = []
        const storageRes: { [id: string]: any } = await storageService.get(`ciphers_${userId}`)
        for (const id in { ...storageRes }) {
          if (!cipherIds.includes(id)) {
            delete storageRes[id]
            deletedIds.push(id)
          }
        }
        await storageService.save(`ciphers_${userId}`, storageRes)
        cipherService.csDeleteFromDecryptedCache(deletedIds)
        // Load folders
        loadFolders()
        loadCollections()
        loadOrganizations()

        // Clear not updated list
        cipherStore.clearNotUpdate()
        folderStore.clearNotUpdate()
        collectionStore.clearNotUpdate()

        // Save to shared keychain for autofill service
        await _updateAutofillData()
        // Reload password health
        EventBus.emit(AppEventType.PASSWORD_UPDATE, null)

        return { kind: "ok" }
      } catch (e) {
        Logger.error("startSyncProcess: " + e)
        return { kind: "error" }
      } finally {
        cipherStore.setIsSynching(false)
      }
    })
  }

  // Sync offline data
  const syncOfflineData = async () => {
    // Prevent duplicate sync
    if (cipherStore.isSynchingOffline) {
      return
    }
    cipherStore.setIsSynchingOffline(true)

    const ciphers: CipherRequest[] = []
    const folders: FolderRequest[] = []
    const folderRelationships: {
      key: number
      value: number
    }[] = []

    // Prepare ciphers
    if (cipherStore.notSynchedCiphers.length > 0) {
      const notSynchedCiphers = await getEncryptedCiphers({
        deleted: false,
        searchText: "",
        filters: [(c: CipherView) => cipherStore.notSynchedCiphers.includes(c.id)],
        includeExtensions: true,
      })
      const notSynchedCiphersDeleted = await getEncryptedCiphers({
        deleted: true,
        searchText: "",
        filters: [(c: CipherView) => cipherStore.notSynchedCiphers.includes(c.id)],
        includeExtensions: true,
      })
      notSynchedCiphers.push(...notSynchedCiphersDeleted)

      notSynchedCiphers.forEach((enc: Cipher) => {
        const cipherReq = new CipherRequest(enc)
        if (!enc.id?.startsWith(TEMP_PREFIX)) {
          // @ts-ignore
          cipherReq.id = enc.id
        }
        if (enc.deletedDate) {
          // @ts-ignore
          cipherReq.deletedDate = new Date(enc.deletedDate).getTime() / 1000
        }
        ciphers.push(cipherReq)
      })
    }

    // Prepare folders
    if (folderStore.notSynchedFolders.length > 0) {
      const promises = []
      folderStore.folders
        .filter((f) => folderStore.notSynchedFolders.includes(f.id))
        .forEach((f: FolderView) => {
          promises.push(
            folderService.encrypt(f).then((enc) => {
              const folderReq = new FolderRequest(enc)
              // @ts-ignore
              folderReq.id = f.id
              folders.push(folderReq)
            })
          )
        })
      await Promise.all(promises)
    }

    // Prepare relationship
    folders.forEach((f, fIndex) => {
      if (f.id?.startsWith(TEMP_PREFIX)) {
        ciphers.forEach((c, cIndex) => {
          if (c.folderId === f.id) {
            c.folderId = null
            folderRelationships.push({
              key: cIndex,
              value: fIndex,
            })
          }
        })
        delete f.id
      }
    })

    // Done
    if (ciphers.length || folders.length) {
      await cipherStore.offlineSyncCipher({
        ciphers,
        folders,
        folderRelationships,
      })
      cipherStore.clearNotSync()
      folderStore.clearNotSync()
    }
    cipherStore.setIsSynchingOffline(false)
  }

  // Store password for autofill
  const _updateAutofillData = async () => {
    if (Platform.OS !== "ios") {
      return
    }

    // get password and otp ciphers
    const passwordRes = await getCiphers({
      filters: [
        (c: CipherView) =>
          (c.type === CipherType.Login && (!!c.login?.username || !!c.login?.password)) ||
          c.type === CipherType.TOTP,
      ],
      searchText: "",
      deleted: false,
      includeExtensions: true,
    })
    const passwordData: IosAutofillPassword = passwordRes
      .filter((c) => c.type === CipherType.Login)
      .map((c: CipherView) => ({
        id: c.id || "",
        name: c.name || "",
        uri: c.login.uri || "",
        username: c.login.username || "",
        password: c.login.password || "",
        otp: c.login.totp || "",
        isOwner: !c.organizationId,
        hidePassword: !c.viewPassword,
        fido2:
          c.login.fido2Credentials?.map((f) => ({
            credentialId: f.credentialId,
            keyValue: f.keyValue,
            prfKey: f.prfKey,
            rpId: f.rpId,
            userHandle: f.userHandle,
            userName: f.userName,
            userDisplayName: f.userDisplayName,
            creationDate: f.creationDate?.toISOString() || "",
          })) || [],
      }))
    await autofillKeyChain.savePassword(passwordData)

    const otpData: IosAutofillOTP = passwordRes
      .filter((c) => c.type === CipherType.TOTP)
      .map((c: CipherView) => ({
        id: c.id || "",
        name: c.name || "",
        otp: c.notes || "",
      }))
    await autofillKeyChain.saveOTP(otpData)
  }

  const createCipherBaseIosAutofillTempPassword = async (
    tempPasswords: IosAutofillTemporaryPassword
  ) => {
    const ciphers: CipherRequest[] = []

    for (const cipher of tempPasswords) {
      const payload = newCipher(CipherType.Login)
      const data = new LoginView()
      data.username = cipher.username
      data.password = cipher.password
      if (cipher.uri) {
        const uriView = new LoginUriView()
        uriView.uri = cipher.uri
        data.uris = [uriView]
      }
      payload.name = cipher.name
      payload.login = data

      const cipherEnc = await cipherService.encrypt(payload)
      const cipherReq = new CipherRequest(cipherEnc)
      ciphers.push(cipherReq)

      if (uiStore.isOffline) {
        await _offlineCreateCipher({
          cipher: payload,
          collectionIds: [],
        })
      }
    }

    if (!uiStore.isOffline) {
      await cipherStore.offlineSyncCipher({
        ciphers,
        folders: [],
        folderRelationships: [],
      })
    }
  }

  const createOrUpdateCipherBaseIosAutofillTempPasskey = async (
    tempPasskeys: IosAutofillTemporaryPasskey
  ) => {
    // map fido2 to cipher id
    const database: { [key: string]: Fido2CredentialView[] } = {}
    const ciphers: CipherRequest[] = []

    for (const cipher of tempPasskeys) {
      // create new cipher
      if (!cipher.id) {
        const payload = newCipher(CipherType.Login)
        const data = new LoginView()
        data.username = cipher.userName
        const uriView = new LoginUriView()
        uriView.uri = cipher.rpId
        data.uris = [uriView]

        const fido2 = new Fido2CredentialView()
        fido2.credentialId = cipher.credentialId
        fido2.keyValue = cipher.keyValue
        fido2.prfKey = cipher.prfKey
        fido2.rpId = cipher.rpId
        fido2.userHandle = cipher.userHandle
        fido2.userName = cipher.userName
        fido2.creationDate = new Date(cipher.creationDate)
        data.fido2Credentials = [fido2]

        payload.name = cipher.rpId
        payload.login = data

        const cipherEnc = await cipherService.encrypt(payload)
        const cipherReq = new CipherRequest(cipherEnc)
        ciphers.push(cipherReq)

        if (uiStore.isOffline) {
          await _offlineCreateCipher({
            cipher: payload,
            collectionIds: [],
          })
        }
      } else {
        // group fido2 by cipher id
        const fido2 = new Fido2CredentialView()
        fido2.credentialId = cipher.credentialId
        fido2.keyValue = cipher.keyValue
        fido2.prfKey = cipher.prfKey
        fido2.rpId = cipher.rpId
        fido2.userHandle = cipher.userHandle
        fido2.userName = cipher.userName
        fido2.userDisplayName = cipher.userName
        fido2.creationDate = new Date(cipher.creationDate)

        // A cipher stores exactly one passkey. If an older temporary payload
        // contains duplicates, the last (newest) entry wins.
        database[cipher.id] = [fido2]
      }
    }

    // sync new cipher
    if (!uiStore.isOffline) {
      await cipherStore.offlineSyncCipher({
        ciphers,
        folders: [],
        folderRelationships: [],
      })
    }

    // update existing cipher
    for (const id in database) {
      const cipher = await getCipherById(id)
      cipher.login.fido2Credentials = database[id]
      await updateCipher(id, cipher, 5, [], true)
    }
  }

  // Sync autofill data
  const syncAutofillData = async () => {
    try {
      // Prevent duplicate sync
      if (cipherStore.isSynchingAutofill) {
        return
      }
      cipherStore.setIsSynchingAutofill(true)

      // sync temporary passwords
      const tempPasswords = await autofillKeyChain.getTempPassword()
      if (tempPasswords && Array.isArray(tempPasswords)) {
        await createCipherBaseIosAutofillTempPassword(tempPasswords)
      }

      // sync tempPasskeys
      const tempPasskeys = await autofillKeyChain.getTempPasskey()
      if (tempPasskeys && Array.isArray(tempPasskeys)) {
        await createOrUpdateCipherBaseIosAutofillTempPasskey(tempPasskeys)
      }

      await autofillKeyChain.resetTempPassword()
      await autofillKeyChain.resetTempPasskey()
      await _updateAutofillData()
    } catch (e) {
      Logger.error("syncAutofillData: " + e)
    } finally {
      cipherStore.setIsSynchingAutofill(false)
    }
  }

  // Load organizations
  const loadOrganizations = async () => {
    try {
      const res = (await userService.getAllOrganizations()) || []
      cipherStore.setOrganizations(res)
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("loadOrganizations: " + e)
    }
  }

  // Load folders
  const loadFolders = async () => {
    try {
      const res = (await folderService.getAllDecrypted()) || []

      const folders = await Promise.all(
        res.map(async (folder) => {
          if (!folder.id) {
            const ciphers = await getEncryptedCiphers({
              deleted: false,
              searchText: "",
              // exclude share folder item
              filters: [(c: CipherView) => c.collectionIds.length === 0 && !c.folderId],
            })
            return {
              ...folder,
              cipherCount: ciphers ? ciphers.length : 0,
            }
          }
          const ciphers = await getEncryptedCiphers({
            deleted: false,
            searchText: "",
            // exclude share folder item
            filters: [
              (c: CipherView) =>
                (c.collectionIds.length === 0 && c.folderId && c.folderId === folder.id) || false,
            ],
          })
          return {
            ...folder,
            cipherCount: ciphers ? ciphers.length : 0,
          }
        })
      )

      folderStore.setFolders(folders)
      folderStore.setLastUpdate()
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("loadFolders: " + e)
    }
  }

  // Load collections
  const loadCollections = async () => {
    try {
      const res = (await collectionService.getAllDecrypted()) || []

      const collections = await Promise.all(
        res.map(async (collection) => {
          const ciphers = await getEncryptedCiphers({
            deleted: false,
            searchText: "",
            filters: [(c) => c.collectionIds.includes(collection.id)],
          })
          return {
            ...collection,
            cipherCount: ciphers ? ciphers.length : 0,
          }
        })
      )

      collectionStore.setCollections(collections)
      collectionStore.setLastUpdate()
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("loadCollections: " + e)
    }
  }

  const getEncKeyFromDecryptedKey = async (encryptKey: string) => {
    const keyBuffer = await cryptoService.decryptWithPrivateKey(encryptKey)
    return new SymmetricCryptoKey(keyBuffer)
  }

  // Get encrypted ciphers
  const getEncryptedCiphers = async (params: GetCiphersParams) => {
    try {
      const deletedFilter = (c: Cipher) => !!c.deletedDate === params.deleted
      const filters = [deletedFilter, ...params.filters]
      if (!params.includeExtensions) {
        filters.unshift((c: Cipher) => c.type !== CipherType.TOTP)
      }
      return (await searchService.searchEncryptedCiphers(filters, null)) || []
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("getEncryptedCiphers: " + e)
      return []
    }
  }

  // Get ciphers from cache only
  const getCiphersFromCache: (params: GetCiphersParams) => Promise<CipherView[]> = async (
    params: GetCiphersParams
  ) => {
    try {
      const deletedFilter = (c: CipherView) => c.isDeleted === params.deleted
      const filters = [deletedFilter, ...params.filters]
      if (!params.includeExtensions) {
        filters.unshift((c: CipherView) => ![CipherType.TOTP].includes(c.type))
      }
      return (
        (await searchService.searchCiphersFromCache(params.searchText || "", filters, null)) || []
      )
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("getCiphersFromCache: " + e)
      return []
    }
  }

  // Get collections
  const getCollections = async () => {
    try {
      let res = (await collectionService.getAllDecrypted()) || []
      res = res.filter((item) => item.id)
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("getCollections: " + e)
      return []
    }
  }

  // Import
  const importCiphers = async (payload) => {
    const { importResult, setImportedCount, setTotalCount, setIsLimited, isFreeAccount } = payload
    setTotalCount(importResult.ciphers.length)
    // Offline
    if (uiStore.isOffline) {
      await _offlineImportCiphers({
        importResult,
        setImportedCount,
        setTotalCount,
        setIsLimited,
        isFreeAccount,
      })
      notify(
        "success",
        translate("import:success") + " " + translate("success:will_sync_when_online")
      )
      return { kind: "ok" }
    }
    // Online
    const request = new ImportCiphersRequest()

    if (isFreeAccount) {
      let numberOfImportedCipher = 0
      let currentItemsCount = await _getCipherCount([
        CipherType.Login,
        CipherType.Card,
        CipherType.Identity,
        CipherType.SecureNote,
        CipherType.CryptoWallet,
      ])

      // TODO
      // unlimited for other cipher types

      for (let i = 0; i < importResult.ciphers.length; i++) {
        const cipher = importResult.ciphers[i]
        if (currentItemsCount < FREE_PLAN_LIMIT.ITEMS) {
          currentItemsCount += 1
        } else {
          setIsLimited(true)
          break
        }

        const countDuplicate = await _countDuplicateCipherName(cipher)
        if (countDuplicate > 0) {
          cipher.name = `${cipher.name} (${countDuplicate})`
        }
        const enc = await cipherService.encrypt(cipher)
        request.ciphers.push(new CipherRequest(enc))
        numberOfImportedCipher += 1
        setImportedCount(numberOfImportedCipher)
      }
    } else {
      for (let i = 0; i < importResult.ciphers.length; i++) {
        const cipher = importResult.ciphers[i]
        const countDuplicate = await _countDuplicateCipherName(cipher)
        if (countDuplicate > 0) {
          cipher.name = `${cipher.name} (${countDuplicate})`
        }
        const enc = await cipherService.encrypt(cipher)

        request.ciphers.push(new CipherRequest(enc))
        setImportedCount(i + 1)
      }
    }
    if (importResult.folders != null) {
      for (let i = 0; i < importResult.folders.length; i++) {
        const folder = importResult.folders[i]
        const countDuplicate = _countDuplicateFolderName(folder)
        if (countDuplicate > 0) {
          folder.name = `${folder.name} (${countDuplicate})`
        }
        const enc = await folderService.encrypt(folder)
        request.folders.push(new FolderRequest(enc))
      }
    }
    if (importResult.folderRelationships != null) {
      importResult.folderRelationships.forEach((r) =>
        request.folderRelationships.push(new KvpRequest(r[0], r[1]))
      )
    }

    // Import folders first
    let folderIds: string[] = []
    // let importedFolderCount = 0
    const folderBatches = chunk(request.folders, IMPORT_BATCH_SIZE)
    for (const batch of folderBatches) {
      const res = await cipherStore.importFolders({ folders: batch })
      if (res.kind !== "ok") {
        notifyApiError(res)
        return res
      }
      // importedFolderCount += batch.length
      // setImportedFolderCount && setImportedFolderCount(importedFolderCount)
      folderIds = [...folderIds, ...res.data.ids]
    }

    // Then import ciphers with updated folderId
    request.ciphers = request.ciphers.map((cipher, index) => {
      const folderRelationship = request.folderRelationships.find((item) => item.key === index)
      return {
        ...cipher,
        // Fall back to any pre-assigned folderId (e.g. relate-to-existing-folder from
        // the import duplicate check) instead of clearing it.
        folderId: folderRelationship
          ? folderIds[folderRelationship.value]
          : (cipher.folderId ?? null),
      }
    })
    let importedCipherCount = 0
    const cipherBatches = chunk(request.ciphers, IMPORT_BATCH_SIZE)
    for (const batch of cipherBatches) {
      const res = await cipherStore.importCiphers({ ciphers: batch })
      if (res.kind !== "ok") {
        notifyApiError(res)
        return res
      }
      importedCipherCount += batch.length
      // setImportedCipherCount && setImportedCipherCount(importedCipherCount)
    }
    // await startSyncProcess(Date.now())
    if (importedCipherCount !== 0) {
      notifyTx("success", "import:success")
    }

    return { kind: "ok" }
  }

  const _getCipherCount = async (type: CipherType[]) => {
    const allCiphers = await getEncryptedCiphers({
      deleted: false,
      searchText: "",
      filters: [(c: CipherView) => type.includes(c.type)],
    })
    return allCiphers.length
  }

  const _offlineImportCiphers = async (payload: {
    importResult: ImportResult
    setImportedCount: (val: number) => void
    setTotalCount: (val: number) => void
    setIsLimited: (val: boolean) => void
    isFreeAccount: boolean
    isCaching?: boolean
    cipherRequests?: (CipherRequest & { id?: string })[]
    folderRequests?: (FolderRequest & { id?: string })[]
  }) => {
    const {
      importResult,
      setImportedCount,
      setIsLimited,
      isFreeAccount,
      isCaching,
      cipherRequests,
      folderRequests,
    } = payload

    const ciphers = cipherRequests || []
    const folders = folderRequests || []

    // Prepare ciphers
    if (!cipherRequests) {
      if (isFreeAccount) {
        let numberOfImportedCipher = 0
        let currentItemsCount = await _getCipherCount([
          CipherType.Login,
          CipherType.Card,
          CipherType.Identity,
          CipherType.SecureNote,
          CipherType.CryptoWallet,
        ])
        for (let i = 0; i < importResult.ciphers.length; i++) {
          const cipher = importResult.ciphers[i]
          if (currentItemsCount < FREE_PLAN_LIMIT.ITEMS) {
            currentItemsCount += 1
          } else {
            setIsLimited(true)
            break
          }

          const countDuplicate = await _countDuplicateCipherName(cipher)
          if (countDuplicate > 0) {
            cipher.name = `${cipher.name} (${countDuplicate})`
          }
          const enc = await cipherService.encrypt(cipher)
          const cr = new CipherRequest(enc)
          const tempId = TEMP_PREFIX + randomString()
          // @ts-ignore
          cr.id = tempId
          ciphers.push(cr)
          numberOfImportedCipher += 1
          setImportedCount(numberOfImportedCipher)
        }
      } else {
        for (let i = 0; i < importResult.ciphers.length; i++) {
          const cipher = importResult.ciphers[i]
          const countDuplicate = await _countDuplicateCipherName(cipher)
          if (countDuplicate > 0) {
            cipher.name = `${cipher.name} (${countDuplicate})`
          }
          const enc = await cipherService.encrypt(cipher)
          const cr = new CipherRequest(enc)
          const tempId = TEMP_PREFIX + randomString()
          // @ts-ignore
          cr.id = tempId
          ciphers.push(cr)
          setImportedCount(i + 1)
        }
      }
    }

    // Check for empty id
    for (const cipher of ciphers) {
      if (!cipher.id) {
        const tempId = TEMP_PREFIX + randomString()
        cipher.id = tempId
      }
    }

    // Prepare folders
    if (!folderRequests) {
      if (importResult.folders != null) {
        for (let i = 0; i < importResult.folders.length; i++) {
          const folder = importResult.folders[i]
          const countDuplicate = _countDuplicateFolderName(folder)
          if (countDuplicate > 0) {
            folder.name = `${folder.name} (${countDuplicate})`
          }
          const enc = await folderService.encrypt(folder)
          const fr = new FolderRequest(enc)
          const tempId = TEMP_PREFIX + randomString()
          // @ts-ignore
          fr.id = tempId
          folders.push(fr)
        }
      }
    }

    // Check for empty id
    for (const folder of folders) {
      if (!folder.id) {
        const tempId = TEMP_PREFIX + randomString()
        folder.id = tempId
      }
    }

    // Prepare relationships
    if (importResult.folderRelationships != null) {
      importResult.folderRelationships.forEach((r) => {
        ciphers[r[0]].folderId = folders[r[1]].id
      })
    }

    // Update cipher storage
    const userId = await userService.getUserId()
    if (ciphers.length) {
      const key = `ciphers_${userId}`
      const res = (await storageService.get(key)) || {}
      ciphers.forEach((c) => {
        if (!isCaching) {
          cipherStore.addNotSync(c.id)
        } else {
          cipherStore.addNotUpdate(c.id)
        }
        res[c.id] = {
          ...c,
          userId,
        }
      })
      await storageService.save(key, res)
    }

    // Update folder storage
    if (folders.length) {
      const key = `folders_${userId}`
      const res = (await storageService.get(key)) || {}
      ciphers.forEach((f) => {
        if (!isCaching) {
          folderStore.addNotSync(f.id)
        } else {
          folderStore.addNotUpdate(f.id)
        }
        res[f.id] = {
          ...f,
          userId,
        }
      })
      await storageService.save(key, res)
    }

    await reloadCache()
    return { kind: "ok" }
  }

  // Check cipher name duplication
  const _countDuplicateCipherName = async (_: CipherView) => {
    // TODO: no more counting duplicate cipher
    return 0

    // const ciphers = await getCiphers({
    //   deleted: false,
    //   searchText: cipher.name,
    //   filters: [(c: CipherView) => c.type === cipher.type && c.name.startsWith(cipher.name)]
    // })
    // let count = 1
    // let name = cipher.name
    // while (ciphers.some((c: CipherView) => c.name === name)) {
    //   name = `${cipher.name} (${count})`
    //   count += 1
    // }
    // return count - 1
  }

  // Check folder name duplication
  const _countDuplicateFolderName = (folder: FolderView) => {
    let count = 1
    let name = folder.name
    while (folderStore.folders.some((f: FolderView) => f.name === name)) {
      name = `${folder.name} (${count})`
      count += 1
    }
    return count - 1
  }

  // ----------------------- CIPHER ---------------------------

  // Create
  const createCipher = async (
    cipher: CipherView,
    score: number,
    collectionIds: string[] = [],
    silent?: boolean
  ) => {
    try {
      // Check name duplication
      const countDuplicate = await _countDuplicateCipherName(cipher)
      if (countDuplicate > 0) {
        notifyTx("error", "error:duplicate_cipher_name")
        return { kind: "bad-data" }
      }

      // Offline
      if (uiStore.isOffline) {
        await _offlineCreateCipher({ cipher, collectionIds })
        notify(
          "success",
          `${translate("success:cipher_created")} ${translate("success:will_sync_when_online")}`
        )
        return { kind: "ok" }
      }

      // Online
      let data!: CipherRequest
      const res = await sendShareWrite(async () => {
        data = new CipherRequest(await cipherService.encrypt(cipher))
        return cipherStore.createCipher(data, score, collectionIds)
      })
      if (res.kind === "ok") {
        await _offlineCreateCipher({
          cipher,
          collectionIds,
          cipherRequest: data,
          cipherId: res.data.id,
        })
        if (cipher.organizationId) {
          // Load the server's revision date, which later edits of a shared item must send
          syncSingleCipher(res.data.id)
        }
        if (!silent) {
          notifyTx("success", "success:cipher_created")
        }
      } else {
        notifyApiError(res)
      }
      logFirebaseEvent(AnalyticEvents.CREATE_ITEMS, user.email)
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("createCipher: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline create
  const _offlineCreateCipher = async (payload: {
    cipher: CipherView
    collectionIds: string[]
    cipherRequest?: CipherRequest
    cipherId?: string
  }) => {
    const { cipher, collectionIds, cipherRequest, cipherId } = payload
    const userId = await userService.getUserId()
    const key = `ciphers_${userId}`
    const res = (await storageService.get(key)) || {}

    const cipherEnc = await cipherService.encrypt(cipher)
    const data = cipherRequest || new CipherRequest(cipherEnc)
    const tempId = TEMP_PREFIX + randomString()
    const finalId = cipherId || tempId

    res[finalId] = {
      ...data,
      userId,
      id: finalId,
      collectionIds,
    }
    await storageService.save(key, res)
    if (!cipherId) {
      cipherStore.addNotSync(finalId)
    }

    // Update cache
    cipher.id = finalId
    await minimalReloadCache({ cipher })
  }
  // Offline update
  const _offlineUpdateCipher = async (payload: {
    cipher: CipherView
    collectionIds: string[]
    isAccepted?: boolean
    cipherRequest?: CipherRequest
  }) => {
    const { cipher, collectionIds, isAccepted, cipherRequest } = payload

    const userId = await userService.getUserId()
    const key = `ciphers_${userId}`
    const res = (await storageService.get(key)) || {}

    const cipherEnc = await cipherService.encrypt(cipher)
    const data = cipherRequest || new CipherRequest(cipherEnc)
    // The server rejects an edit of a shared item made on an outdated copy, by comparing revision
    // dates. Keep the last date it gave us, as this phone's clock may be ahead of the server's.
    const revisionDate =
      cipher.organizationId && cipher.revisionDate ? new Date(cipher.revisionDate) : new Date()

    res[cipher.id] = {
      ...res[cipher.id],
      ...data,
      collectionIds,
      revisionDate: revisionDate.toISOString(),
    }
    await storageService.save(key, res)
    if (!isAccepted) {
      cipherStore.addNotSync(cipher.id)
    }

    // Update cache
    cipher.collectionIds = collectionIds
    cipher.revisionDate = revisionDate
    await minimalReloadCache({ cipher })
  }

  // Sends a write that may target a share. If the share key was rotated, loads the new one and
  // sends again. `edit` is for changing an existing item, see `sendToShare`.
  const sendShareWrite = async <T extends { kind: string }>(
    send: (latest?: LatestCipher) => Promise<T>,
    edit?: { id: string; opened: ItemContent | null }
  ) => {
    let rotated = false
    try {
      return await sendToShare(send, {
        refreshKeys: async () => {
          const res = await refreshShareKeys()
          if (res.kind === "ok") {
            rotated = res.changed
            await loadOrganizations()
          }
          return res
        },
        edit: edit && { opened: edit.opened, fetchLatest: () => fetchLatestCipher(edit.id) },
      })
    } finally {
      // Load the items encrypted with the new key. Only after the write: the server caches the
      // sync response, and a write made while it builds one leaves outdated data in that cache.
      if (rotated) {
        startSyncProcess(Date.now())
      }
    }
  }

  // Encrypts an edit, on top of the server's copy of the item when there is one
  const _encryptEdit = (cipher: CipherView, latest?: LatestCipher) => {
    if (latest) {
      cipher.revisionDate = latest.view.revisionDate
    }
    return cipherService.encrypt(cipher, undefined, latest?.cipher)
  }

  // Update. `opened` is the item before the user's changes. Pass it for an item that may be
  // shared: without it, any share conflict is reported as someone else's edit.
  const updateCipher = async (
    id: string,
    cipher: CipherView,
    score: number,
    collectionIds: string[] = [],
    silent?: boolean,
    opened: ItemContent | null = null
  ) => {
    try {
      // Offline
      if (uiStore.isOffline) {
        await _offlineUpdateCipher({ cipher, collectionIds })
        notify(
          "success",
          `${translate("success:cipher_updated")} ${translate("success:will_sync_when_online")}`
        )
        return { kind: "ok" }
      }

      // Online
      let data!: CipherRequest
      const res = await sendShareWrite(
        async (latest) => {
          data = new CipherRequest(await _encryptEdit(cipher, latest))
          return cipherStore.updateCipher(id, data, score, collectionIds)
        },
        { id, opened }
      )
      if (res.kind === "ok") {
        await _offlineUpdateCipher({
          cipher,
          collectionIds,
          isAccepted: true,
          cipherRequest: data,
        })
        if (cipher.organizationId) {
          syncSingleCipher(id)
        }
        if (!silent) {
          notifyTx("success", "success:cipher_updated")
        }
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("updateCipher: " + e)
      return { kind: "unknown" }
    }
  }

  // Delete
  const deleteCiphers = async (ids: string[]) => {
    if (!ids.length) {
      return { kind: "ok" }
    }
    try {
      // Offline
      if (uiStore.isOffline) {
        await _offlineDeleteCiphers(ids)
        notifyTx("success", "success:cipher_deleted")
        return { kind: "ok" }
      }

      // Online
      const res = await cipherStore.deleteCiphers(ids)
      if (res.kind === "ok") {
        await _offlineDeleteCiphers(ids, true)
        notifyTx("success", "success:cipher_deleted")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("deleteCiphers: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline delete
  const _offlineDeleteCiphers = async (ids: string[], isAccepted?: boolean) => {
    if (!ids.length) {
      return
    }
    await cipherService.delete(ids)
    ids.forEach((id) => {
      if (!isAccepted) {
        cipherStore.removeNotSync(id)
      }
    })
    minimalReloadCache({})
  }

  // Restore
  const restoreCiphers = async (ids: string[]) => {
    if (!ids.length) {
      return { kind: "ok" }
    }

    // Offline
    if (uiStore.isOffline) {
      await _offlineRestoreCiphers(ids)
      notify(
        "success",
        `${translate("success:cipher_restored")} ${translate("success:will_sync_when_online")}`
      )
      return { kind: "ok" }
    }

    // Online
    try {
      const res = await cipherStore.restoreCiphers(ids)
      if (res.kind === "ok") {
        await _offlineRestoreCiphers(ids, true)
        notifyTx("success", "success:cipher_restored")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("restoreCiphers: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline restore
  const _offlineRestoreCiphers = async (ids: string[], isAccepted?: boolean) => {
    if (!ids.length) {
      return
    }
    await cipherService.restore(
      ids.map((id) => ({
        id,
        revisionDate: new Date().toISOString(),
      }))
    )

    ids.forEach((id) => {
      if (!isAccepted) {
        cipherStore.addNotSync(id)
      }
    })
    await minimalReloadCache({})
  }

  // Change master password
  const inviteEA = async (
    email: string,
    type: EmergencyAccessType,
    waitTime: number
  ): Promise<{ kind: string }> => {
    try {
      const publicKeyRes = await cipherStore.getSharingPublicKey(email)
      if (publicKeyRes.kind !== "ok") return { kind: "bad-data" }

      const encKey = await cryptoService.getEncKey()
      const key = encKey && (await wrapKeyFor(publicKeyRes.data, encKey))
      if (!key) {
        notifyTx("error", "error:something_went_wrong")
        return { kind: "bad-data" }
      }
      const res = await user.inviteEA(email, key, type, waitTime)
      if (res.kind !== "ok") {
        if (res.kind === "bad-data") {
          const errorData: {
            email?: string[]
            code: string
            message?: string
          } = res.data
          if (errorData.code === "0004") {
            return { kind: "exist-data" }
          }
        }
        return { kind: "bad-data" }
      }
      return { kind: "ok" }
    } catch (e) {
      Logger.error("inviteEA: " + e)
      notifyTx("error", "error:something_went_wrong")
      return { kind: "bad-data" }
    }
  }

  // -------------------------------------------------------

  // Confirm share cipher
  const confirmShareCipher = async (
    organizationId: string,
    memberId: string,
    publicKeys: { public_key: string; pq_public_key?: string | null }
  ) => {
    try {
      const orgKey = await cryptoService.getOrgKey(organizationId)
      const key = orgKey && (await wrapKeyFor(publicKeys, orgKey))
      if (!key) {
        notifyTx("error", "error:something_went_wrong")
        return { kind: "bad-data" }
      }
      const res = await cipherStore.confirmShareCipher(organizationId, memberId, { key })
      if (res.kind === "ok") {
        notifyTx("success", "success:done")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("confirmShareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  // Stop share cipher
  const stopShareCipher = async (cipher: CipherView, memberId: string) => {
    try {
      // Prepare cipher
      const personalKey = await cryptoService.getEncKey()
      const cipherEnc = await cipherService.encrypt(cipher, personalKey)
      const data = new CipherRequest(cipherEnc)

      // Send API
      const res = await cipherStore.stopShareCipher(cipher.organizationId, memberId, {
        cipher: {
          id: cipher.id,
          ...data,
        },
      })
      if (res.kind === "ok") {
        notifyTx("success", "success:done")

        // Remove member in local my share first
        const myShares = [...cipherStore.myShares]
        for (const share of myShares) {
          if (share.id === cipher.organizationId) {
            share.members = share.members.filter((m) => m.id !== memberId)
          }
        }
        cipherStore.setMyShares(myShares)
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("stopShareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  // Stop share for Groups
  const stopShareCipherForGroup = async (cipher: CipherView, groupId: string) => {
    try {
      // Prepare cipher
      const personalKey = await cryptoService.getEncKey()
      const cipherEnc = await cipherService.encrypt(cipher, personalKey)
      const data = new CipherRequest(cipherEnc)

      // Send API
      const res = await cipherStore.stopShareCipherForGroup(cipher.organizationId, {
        cipher: {
          id: cipher.id,
          ...data,
        },
      })
      if (res.kind === "ok") {
        notifyTx("success", "success:done")

        // Remove member in local my share first
        const myShares = [...cipherStore.myShares]
        for (const share of myShares) {
          if (share.id === cipher.organizationId) {
            share.groups = share.groups.filter((g) => g.id !== groupId)
          }
        }
        cipherStore.setMyShares(myShares)
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("stopShareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  // Edit share cipher
  const editShareCipher = async (
    organizationId: string,
    itemId: string,
    role: AccountRoleText,
    hidePasswords: boolean,
    isGroup?: boolean
  ) => {
    try {
      // Send API
      let res
      if (!isGroup) {
        res = await cipherStore.editShareCipher(organizationId, itemId, {
          role,
          hide_passwords: hidePasswords,
        })
      } else {
        res = await enterpriseStore.editShareCipher(organizationId, itemId, {
          role,
          hide_passwords: hidePasswords,
        })
      }

      if (res.kind === "ok") {
        notifyTx("success", "success:done")

        // Update member in local my share first
        const myShares = [...cipherStore.myShares]
        for (const share of myShares) {
          if (share.id === organizationId) {
            for (const member of share.members) {
              if (member.id === itemId) {
                member.role = role
                member.hide_passwords = hidePasswords
              }
            }
            for (const group of share.groups) {
              if (group.id === itemId) {
                group.role = role
                group.hide_passwords = hidePasswords
              }
            }
          }
        }
        cipherStore.setMyShares(myShares)
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("editShareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  // Leave share
  const leaveShare = async (organizationId: string, id?: string) => {
    const apiRes = await cipherStore.leaveShare(organizationId)
    if (apiRes.kind !== "ok") {
      notifyApiError(apiRes)
      return apiRes
    }
    if (id) {
      await cipherService.delete(id)
    }
    await minimalReloadCache({})
    cipherStore.setOrganizations(cipherStore.organizations.filter((o) => o.id !== organizationId))

    notifyTx("success", "success:done")
    return apiRes
  }

  // Accept share invitation
  const acceptShareInvitation = async (id: string) => {
    const res = await cipherStore.respondShare(id, true)
    if (res.kind === "ok") {
      notifyTx("success", "success:share_invitaion_accepted")
      cipherStore.setSharingInvitations(cipherStore.sharingInvitations.filter((i) => i.id !== id))
    } else {
      notifyApiError(res)
    }
    return res
  }

  // Reject share invitation
  const rejectShareInvitation = async (id: string) => {
    const res = await cipherStore.respondShare(id, false)
    if (res.kind === "ok") {
      notifyTx("success", "success:done")
      cipherStore.setSharingInvitations(cipherStore.sharingInvitations.filter((i) => i.id !== id))
    } else {
      notifyApiError(res)
    }
    return res
  }

  // ----------------------- FOLDER ---------------------------

  // Create folder
  const createFolder = async (folder: FolderView) => {
    try {
      // Offline
      if (uiStore.isOffline) {
        await _offlineCreateFolder({ folder })
        notify(
          "success",
          `${translate("folder:folder_created")} ${translate("success:will_sync_when_online")}`
        )
        return { kind: "ok" }
      }

      // Online
      const folderEnc = await folderService.encrypt(folder)
      const payload = new FolderRequest(folderEnc)
      const res = await folderStore.createFolder(payload)
      if (res.kind === "ok") {
        await _offlineCreateFolder({
          folder,
          folderRequest: payload,
          folderId: res.data.id,
        })
        notifyTx("success", "folder:folder_created")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("createFolder: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline create folder
  const _offlineCreateFolder = async (payload: {
    folder: FolderView
    folderRequest?: FolderRequest
    folderId?: string
  }) => {
    const { folder, folderRequest, folderId } = payload

    const userId = await userService.getUserId()
    const key = `folders_${userId}`
    const res = (await storageService.get(key)) || {}

    const folderEnc = await folderService.encrypt(folder)
    const data = folderRequest || new FolderRequest(folderEnc)
    const tempId = TEMP_PREFIX + randomString()
    const finalId = folderId || tempId

    res[finalId] = {
      ...data,
      userId,
      id: finalId,
    }
    await storageService.save(key, res)
    if (!folderId) {
      folderStore.addNotSync(finalId)
    }
    await reloadCache({ notCipher: true })
  }

  // Update folder
  const updateFolder = async (folder: FolderView) => {
    try {
      // Offline
      if (uiStore.isOffline) {
        await _offlineUpdateFolder({ folder })
        notify(
          "success",
          `${translate("folder:folder_updated")} ${translate("success:will_sync_when_online")}`
        )
        return { kind: "ok" }
      }

      // Online
      const folderEnc = await folderService.encrypt(folder)
      const payload = new FolderRequest(folderEnc)
      const res = await folderStore.updateFolder(folder.id, payload)
      if (res.kind === "ok") {
        await _offlineUpdateFolder({
          folder,
          isAccepted: true,
          folderRequest: payload,
        })
        notifyTx("success", "folder:folder_updated")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("updateFolder: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline update folder
  const _offlineUpdateFolder = async (payload: {
    folder: FolderView
    isAccepted?: boolean
    folderRequest?: FolderRequest
  }) => {
    const { folder, isAccepted, folderRequest } = payload

    const userId = await userService.getUserId()
    const key = `folders_${userId}`
    const res = (await storageService.get(key)) || {}

    const folderEnc = await folderService.encrypt(folder)
    const data = folderRequest || new FolderRequest(folderEnc)

    res[folder.id] = {
      ...res[folder.id],
      ...data,
    }
    await storageService.save(key, res)
    if (!isAccepted) {
      folderStore.addNotSync(folder.id)
    }
    await reloadCache({ notCipher: true })
  }

  // Delete folder
  const deleteFolder = async (id: string) => {
    try {
      // Offline
      if (uiStore.isOffline) {
        await _offlineDeleteFolder(id)
        notifyTx("success", "folder:folder_deleted")
        return { kind: "ok" }
      }

      // Online
      const res = await folderStore.deleteFolder(id)
      if (res.kind === "ok") {
        await _offlineDeleteFolder(id, true)
        notifyTx("success", "folder:folder_deleted")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("deleteFolder: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline delete folder
  const _offlineDeleteFolder = async (id: string, isAccepted?: boolean) => {
    const userId = await userService.getUserId()
    const key = `folders_${userId}`
    const res = (await storageService.get(key)) || {}

    delete res[id]
    if (!isAccepted) {
      folderStore.removeNotSync(id)
    }
    await storageService.save(key, res)
    await reloadCache()
  }

  // ----------------------- COLLECTION ---------------------------

  // Create collection
  const createCollection = async (collection: CollectionView) => {
    try {
      // Offline
      if (uiStore.isOffline) {
        return { kind: "unknown" }
      }

      // Online
      const collectionEnc = await collectionService.encrypt(collection)
      const payload = new CollectionRequest(collectionEnc)
      const res = await collectionStore.createCollection(collection.organizationId, payload)

      if (res.kind === "ok") {
        await _offlineCreateCollection({
          collection,
          collectionRequest: payload,
          collectionId: res.data.id,
        })
        notifyTx("success", "folder:folder_created")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("createCollection: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline create collection
  const _offlineCreateCollection = async (payload: {
    collection: CollectionView
    collectionRequest?: CollectionRequest
    collectionId?: string
  }) => {
    const { collection, collectionId, collectionRequest } = payload

    const userId = await userService.getUserId()
    const key = `collections_${userId}`
    const res = (await storageService.get(key)) || {}

    const collectionEnc = await collectionService.encrypt(collection)
    const data = collectionRequest || new CollectionRequest(collectionEnc)
    const tempId = TEMP_PREFIX + randomString()
    const finalId = collectionId || tempId

    res[finalId] = {
      ...data,
      userId,
      id: finalId,
    }
    await storageService.save(key, res)
    if (!collectionId) {
      collectionStore.addNotSync(finalId)
    }
    await reloadCache({ notCipher: true })
  }

  // Update collection
  const updateCollection = async (collection: CollectionView) => {
    try {
      // Offline
      if (uiStore.isOffline) {
        return { kind: "unknown" }
      }

      // Online
      let payload!: CollectionRequest
      const res = await sendShareWrite(async () => {
        const orgKey = await cryptoService.getOrgKey(collection.organizationId)
        payload = new CollectionRequest(await collectionService.encrypt(collection))
        return collectionStore.updateCollection(collection.id, collection.organizationId, {
          ...payload,
          key_id: orgKey ? await cryptoService.getShareKeyId(orgKey) : undefined,
        })
      })

      if (res.kind === "ok") {
        await _offlineUpdateCollection({
          collection,
          isAccepted: true,
          collectionRequest: payload,
        })
        notifyTx("success", "folder:folder_updated")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("updateCollection: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline Update collection
  const _offlineUpdateCollection = async (payload: {
    collection: CollectionView
    isAccepted?: boolean
    collectionRequest?: CollectionRequest
  }) => {
    const { collection, isAccepted, collectionRequest } = payload

    const userId = await userService.getUserId()
    const key = `collections_${userId}`
    const res = (await storageService.get(key)) || {}

    const collectionEnc = await collectionService.encrypt(collection)
    const data = collectionRequest || new CollectionRequest(collectionEnc)

    res[collection.id] = {
      ...res[collection.id],
      ...data,
    }
    await storageService.save(key, res)
    if (!isAccepted) {
      collectionStore.addNotSync(collection.id)
    }
    await reloadCache({ notCipher: true })
  }

  // Delete collection
  const deleteCollection = async (collection: CollectionView) => {
    try {
      // Offline
      if (uiStore.isOffline) {
        await _offlineDeleteCollection(collection.id)
        notifyTx("success", "folder:folder_deleted")
        return { kind: "ok" }
      }

      const personalKey = await cryptoService.getEncKey()
      const ciphers: CipherView[] =
        (await getCiphers({
          deleted: false,
          searchText: "",
          filters: [(c: CipherView) => c.collectionIds.includes(collection.id)],
        })) || []

      const data = []

      const prepareCipher = async (c: CipherView) => {
        const cipherEnc = await cipherService.encrypt(c, personalKey)
        const requestData = new CipherRequest(cipherEnc)
        data.push({
          id: c.id,
          ...requestData,
        })
      }
      await Promise.all(ciphers.map(prepareCipher))

      // Prepare folder name
      const folderNameEnc = await cryptoService.encrypt(collection.name, personalKey)

      const res = await collectionStore.deleteCollection(collection.id, collection.organizationId, {
        folder: {
          id: collection.id,
          name: folderNameEnc.encryptedString,
          ciphers: data,
        },
      })
      if (res.kind === "ok") {
        await _offlineDeleteCollection(collection.id, true)
        notifyTx("success", "folder:folder_deleted")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("deleteCollection: " + e)
      return { kind: "unknown" }
    }
  }

  // Offline delete collection
  const _offlineDeleteCollection = async (id: string, isAccepted?: boolean) => {
    const userId = await userService.getUserId()
    const key = `collections_${userId}`
    const res = (await storageService.get(key)) || {}

    delete res[id]
    if (!isAccepted) {
      collectionStore.removeNotSync(id)
    }
    await storageService.save(key, res)
    await reloadCache()
  }

  // --------------------------- MINIMAL SYNC --------------------------------

  // Sync single cipher
  const syncSingleCipher = async (id: string) => {
    return syncQueue.add(async () => {
      const cipherRes = await cipherStore.getCipher(id)

      // Error/Deleted
      if (cipherRes.kind !== "ok") {
        if (cipherRes.kind === "not-found" || cipherRes.kind === "forbidden") {
          await _offlineDeleteCiphers([id], true)
          cipherStore.setLastSync()
        } else {
          notifyApiError(cipherRes)
          return cipherRes
        }
        return cipherRes
      }
      cipherStore.setLastSync()
      // Create/Update
      const userId = await userService.getUserId()
      const key = `ciphers_${userId}`
      const res = (await storageService.get(key)) || {}

      const cipherData = new CipherData(cipherRes.data, userId, cipherRes.data.collectionIds)

      // Update cipher
      res[cipherData.id] = {
        ...cipherData,
      }
      cipherStore.removeNotUpdate(cipherData.id)

      // Remove temporary cipher
      for (const _id of Object.keys(res)) {
        if (
          _id.startsWith(TEMP_PREFIX) &&
          res[_id].name === cipherData.name &&
          res[_id].type === cipherData.type
        ) {
          delete res[_id]
          cipherStore.removeNotUpdate(_id)
          cipherService.csDeleteFromDecryptedCache([_id])
          break
        }
      }

      // Sync profile
      if (cipherData.organizationId) {
        // await syncSingleOrganization(cipher.organizationId)
        await syncProfile()
      }

      await storageService.save(key, res)

      // Decrypt and minimal reload cache
      const c = new Cipher(cipherData, false)
      const hasKey = await cryptoService.hasKey()

      if (hasKey) {
        await minimalReloadCache({
          cipher: await c.decrypt(),
        })
      } else {
        await reloadCache()
      }
      return cipherRes
    })
  }

  // Sync single folder
  const syncSingleFolder = async (id: string) => {
    return syncQueue.add(async () => {
      const folderRes = await folderStore.getFolder(id)

      // Error/Deleted
      if (folderRes.kind !== "ok") {
        if (folderRes.kind === "not-found") {
          await _offlineDeleteFolder(id, true)
          cipherStore.setLastSync()
        } else {
          notifyApiError(folderRes)
        }
        return folderRes
      }

      cipherStore.setLastSync()

      const userId = await userService.getUserId()
      const key = `folders_${userId}`
      const res = (await storageService.get(key)) || {}

      const folder = folderRes.data
      const folderData = new FolderData(folder, userId)

      // Update folder
      res[folder.id] = {
        ...folderData,
      }
      folderStore.removeNotUpdate(folder.id)

      // Remove temporary folder
      for (const _id of Object.keys(res)) {
        if (_id.startsWith(TEMP_PREFIX) && res[_id].name === folder.name) {
          delete res[_id]
          folderStore.removeNotUpdate(_id)
          break
        }
      }

      await storageService.save(key, res)
      await reloadCache({ notCipher: true })
      return folderRes
    })
  }

  // Loads the current share keys. If a share was rotated, its items stored here are still
  // encrypted with the old key, so load everything again.
  const _loadShareKeys = async () => {
    const res = await refreshShareKeys()
    if (res.kind === "ok") {
      await loadOrganizations()
      if (res.changed) {
        startSyncProcess(Date.now())
      }
    }
    return res
  }

  // Sync profile (nested use only --> no need to add to queue)
  const syncProfile = async () => {
    const res = await _loadShareKeys()
    if (res.kind !== "ok") {
      notifyApiError(res)
    }
    return res
  }

  // -------------------- QUICK SHARE ------------------------

  const syncQuickShares = async () => {
    try {
      const res = await cipherStore.syncQuickShares(0)
      const userId = await userService.getUserId()
      await syncService.syncSends(userId, res)
    } catch (error) {
      Logger.error(error)
    }
    cipherStore.setLastSyncQuickShare()
  }

  return {
    minimalReloadCache,
    reloadCache,
    startSyncProcess,
    syncOfflineData,
    syncAutofillData,
    getCiphers,
    getCiphersFromCache,
    getEncryptedCiphers,
    getCipherById,
    getCollections,
    loadOrganizations,
    loadFolders,
    loadCollections,

    syncQuickShares,
    sendShareWrite,
    createCipher,
    updateCipher,
    deleteCiphers,
    restoreCiphers,
    importCiphers,

    getEncKeyFromDecryptedKey,
    inviteEA,
    confirmShareCipher,
    stopShareCipher,
    stopShareCipherForGroup,
    editShareCipher,
    leaveShare,
    acceptShareInvitation,
    rejectShareInvitation,

    createFolder,
    updateFolder,
    deleteFolder,

    createCollection,
    updateCollection,
    deleteCollection,

    syncSingleCipher,
    syncSingleFolder,
    syncProfile,

    createRandomPasswords,
    createMasterPasswordItem,
  }
}
