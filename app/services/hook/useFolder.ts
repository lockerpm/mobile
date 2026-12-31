import { Alert } from "react-native"

import { useStores } from "app/models"
import {
  CipherRequestWithId,
  ShareGroups,
  ShareMembers,
  ShareMultipleCiphersGroups,
} from "app/static/types"
import { EncString, SymmetricCryptoKey } from "core/models/domain"
import { CipherRequest } from "core/models/request"
import { CipherView } from "core/models/view"
import { CollectionView } from "core/models/view/collectionView"
import { FolderView } from "core/models/view/folderView"

import { useAppLocale } from "@/i18n"
import { Logger } from "@/utils/logger"

import { useToast } from "../utils"
import { useCipherData } from "./useCipherData"
import { useShareKeys } from "./useShareKeys"
import { useCoreService } from "../coreService"

export function useFolder() {
  const { cipherStore, folderStore, collectionStore, enterpriseStore, user } = useStores()
  const { cipherService, cryptoService } = useCoreService()
  const { getCiphers, reloadCache, syncProfile, sendShareWrite } = useCipherData()
  const { wrapKeyFor } = useShareKeys()
  const { notifyTx, notifyApiError } = useToast()
  const { translate } = useAppLocale()

  const _shareFolderToGroups = async (
    orgKey: SymmetricCryptoKey,
    groups: ShareGroups[]
  ): Promise<ShareMultipleCiphersGroups> => {
    if (!groups.length) {
      return []
    }
    const res = await Promise.all(
      groups.map(async (group) => {
        const groupMemberRes = await enterpriseStore.getListGroupMembers(group.id)
        if (groupMemberRes.kind !== "ok") {
          return null
        }
        if (!groupMemberRes.data.members || !groupMemberRes.data.members.length) {
          return null
        }
        const members = await Promise.all(
          groupMemberRes.data.members
            ?.filter((e) => e.email !== user.email)
            ?.map(async (member) => {
              return {
                username: member.email,
                key: await wrapKeyFor(member, orgKey),
              }
            })
        )
        return {
          id: group.id,
          role: group.role,
          members,
          hide_passwords: group.hidePasswords,
        }
      })
    )
    return res.filter((g) => g !== null)
  }

  // Share Folder
  const shareFolder = async (folder: FolderView, emails: ShareMembers[], groups: ShareGroups[]) => {
    if (!folder || (!emails.length && !groups?.length)) {
      return { kind: "ok" }
    }

    const ciphers: CipherView[] =
      (await getCiphers({
        deleted: false,
        searchText: "",
        filters: [(c: CipherView) => c.folderId === folder.id],
      })) || []

    try {
      if (ciphers.some((c) => c.organizationId)) {
        Alert.alert(
          translate("error:share_folder"),
          translate("shares:share_folder.error_share_item"),
          [
            {
              text: "OK",
            },
          ]
        )
        return { kind: "ok" }
      }
      // Prepare org key
      const shareKey: [EncString, SymmetricCryptoKey] = await cryptoService.makeShareKey()
      const orgKey: SymmetricCryptoKey = shareKey[1]

      // Get public keys
      const members = await Promise.all(
        emails.map(async (item) => {
          const publicKeyRes = await cipherStore.getSharingPublicKey(item.email)
          return {
            username: item.email,
            role: item.role,
            hide_passwords: item.hidePasswords,
            key: publicKeyRes.kind === "ok" ? await wrapKeyFor(publicKeyRes.data, orgKey) : null,
          }
        })
      )

      // Prepare cipher..  CipherRequest & { id: string }
      type ShareCipher = CipherRequest & { id: string }
      const sharedCiphers: ShareCipher[] = []

      const prepareCipher = async (c: CipherView) => {
        const cipherEnc = await cipherService.encrypt(c, orgKey)
        const data = new CipherRequest(cipherEnc)
        sharedCiphers.push({
          id: c.id,
          ...data,
        })
      }
      await Promise.all(ciphers.map(prepareCipher))

      // Prepare folder name
      const folderNameEnc = await cryptoService.encrypt(folder.name, orgKey)

      // prepare for share to groups
      const groupsPayload: ShareMultipleCiphersGroups = await _shareFolderToGroups(orgKey, groups)

      const res = await folderStore.shareFolder({
        sharing_key: shareKey ? shareKey[0].encryptedString || null : null,
        members,
        folder: {
          id: folder.id,
          name: folderNameEnc.encryptedString || "",
          ciphers: sharedCiphers,
        },
        groups: groupsPayload,
      })

      if (res.kind === "ok") {
        notifyTx("success", "shares:share_folder.success.shared")
        await reloadCache()
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("shareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  const shareFolderAddMember = async (
    collection: CollectionView,
    emails: ShareMembers[],
    _groups: ShareGroups[]
  ) => {
    if (!collection || !emails.length) {
      return { kind: "ok" }
    }

    try {
      // The server can't tell if the key given to a new member is outdated, so load it first
      const profileRes = await syncProfile()
      if (profileRes.kind !== "ok") {
        return profileRes
      }
      const orgKey: SymmetricCryptoKey | null = await cryptoService.getOrgKey(
        collection.organizationId
      )

      if (!orgKey) {
        return { kind: "ok" }
      }
      // Get public keys
      const members = await Promise.all(
        emails.map(async (item) => {
          const publicKeyRes = await cipherStore.getSharingPublicKey(item.email)
          return {
            username: item.email,
            role: item.role,
            hide_passwords: item.hidePasswords,
            key: publicKeyRes.kind === "ok" ? await wrapKeyFor(publicKeyRes.data, orgKey) : null,
          }
        })
      )

      // Prepare folder name
      const res = await collectionStore.addShareMember(collection.organizationId, members)

      if (res.kind === "ok") {
        notifyTx("success", "shares:share_folder.success.add_member")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("shareFolder " + e)
      return { kind: "unknown" }
    }
  }
  const shareFolderRemoveMember = async (
    collection: CollectionView,
    memberID: string,
    isGroup?: boolean
  ) => {
    try {
      const personalKey = await cryptoService.getEncKey()
      if (!personalKey) {
        return { kind: "ok" }
      }

      const ciphers: CipherView[] =
        (await getCiphers({
          deleted: false,
          searchText: "",
          filters: [(c: CipherView) => c.collectionIds.includes(collection.id)],
        })) || []

      const data = await _prepareCipher(ciphers, personalKey)
      // Prepare folder name
      const folderNameEnc = await cryptoService.encrypt(collection.name, personalKey)

      const res = await collectionStore.removeShareMember(
        memberID,
        collection.organizationId,
        {
          folder: {
            id: collection.id,
            name: folderNameEnc.encryptedString || "",
            ciphers: data,
          },
        },
        isGroup
      )

      if (res.kind === "ok") {
        notifyTx("success", "shares:share_folder.success.remove_member")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("shareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  const shareFolderAddItem = async (collection: CollectionView, cipher: CipherView) => {
    try {
      const orgKey: SymmetricCryptoKey | null = await cryptoService.getOrgKey(
        collection.organizationId
      )

      if (!orgKey) {
        return { kind: "unknown" }
      }

      const res = await sendShareWrite(async () => {
        // Read on every attempt: a retry after a rotation must use the new key
        const shareKey = (await cryptoService.getOrgKey(collection.organizationId)) ?? orgKey
        const cipherEnc = await cipherService.encrypt(cipher, shareKey)
        return collectionStore.updateShareItem(collection.id, collection.organizationId, {
          key_id: await cryptoService.getShareKeyId(shareKey),
          cipher: {
            id: cipher.id,
            ...new CipherRequest(cipherEnc),
          },
        })
      })

      if (res.kind === "ok") {
        await reloadCache()
        notifyTx("success", "shares:share_folder.success.add_items")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("shareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  const shareFolderAddMultipleItems = async (collection: CollectionView, cipherIds: string[]) => {
    if (!collection) return { kind: "unknown" }

    try {
      const ciphers: CipherView[] =
        (await getCiphers({
          deleted: false,
          searchText: "",
          filters: [(c: CipherView) => cipherIds.includes(c.id)],
        })) || []

      if (ciphers.some((c) => c.organizationId)) {
        notifyTx("error", "error:share_folder_move_item")
        return { kind: "unknown" }
      }

      const results = await Promise.all(
        ciphers.map((cipher) => shareFolderAddItem(collection, cipher))
      )
      // Each failure has already been shown
      const failed = results.find((res) => res.kind !== "ok")
      if (failed) {
        return failed
      }
      notifyTx("success", "folder:item_moved")
      return { kind: "ok" }
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("shareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  const shareFolderRemoveItem = async (id: string, organizationId: string, cipher: CipherView) => {
    try {
      const personalKey = await cryptoService.getEncKey()

      const res = await sendShareWrite(async () => {
        // The item leaves the share, so it is encrypted with the personal key. The server still
        // checks the share's key ID.
        const cipherEnc = await cipherService.encrypt(cipher, personalKey ?? undefined)
        const orgKey = await cryptoService.getOrgKey(organizationId)
        return collectionStore.removeShareItem(id, organizationId, {
          key_id: orgKey ? await cryptoService.getShareKeyId(orgKey) : undefined,
          cipher: {
            id: cipher.id,
            ...new CipherRequest(cipherEnc),
          },
        })
      })

      if (res.kind === "ok") {
        await reloadCache()
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("shareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  const stopShareFolder = async (collection: CollectionView) => {
    try {
      const personalKey = await cryptoService.getEncKey()

      if (!personalKey) {
        return { kind: "unknown" }
      }
      const ciphers: CipherView[] =
        (await getCiphers({
          deleted: false,
          searchText: "",
          filters: [(c: CipherView) => c.collectionIds.includes(collection.id)],
        })) || []

      const data = await _prepareCipher(ciphers, personalKey)
      // Prepare folder name
      const folderNameEnc = await cryptoService.encrypt(collection.name, personalKey)

      const res = await collectionStore.stopShare(collection.id, collection.organizationId, {
        folder: {
          id: collection.id,
          name: folderNameEnc.encryptedString || "",
          ciphers: data,
        },
      })

      if (res.kind === "ok") {
        await reloadCache()
        notifyTx("success", "shares:share_folder.success.stop")
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("shareCipher: " + e)
      return { kind: "unknown" }
    }
  }

  const _prepareCipher = async (ciphers: CipherView[], key: SymmetricCryptoKey) => {
    const data: CipherRequestWithId[] = []

    const prepareCipher = async (c: CipherView) => {
      const cipherEnc = await cipherService.encrypt(c, key)
      const requestData = new CipherRequest(cipherEnc)
      data.push({
        id: c.id,
        ...requestData,
      })
    }
    await Promise.all(ciphers.map(prepareCipher))
    return data
  }

  return {
    shareFolder,
    shareFolderAddMember,
    shareFolderRemoveMember,
    shareFolderAddItem,
    shareFolderAddMultipleItems,
    shareFolderRemoveItem,
    stopShareFolder,
  }
}
