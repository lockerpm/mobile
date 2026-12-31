import { EncString, SymmetricCryptoKey } from "core/models/domain"
import { CipherRequest } from "core/models/request"
import { CipherView } from "core/models/view"

import { useStores } from "@/models"
import { useCoreService } from "@/services/coreService"
import { useCipherData } from "@/services/hook"
import { useShareKeys } from "@/services/hook/useShareKeys"
import { useToast } from "@/services/utils"
import { MAX_MULTIPLE_SHARE_COUNT } from "@/static/constants"
import {
  AccountRoleText,
  ShareGroups,
  ShareMembers,
  ShareMultipleCiphersData,
  ShareMultipleCiphersGroups,
  ShareMultipleCiphersMembers,
} from "@/static/types"
import { AnalyticEvents, logFirebaseEvent } from "@/utils/analytics"
import { Logger } from "@/utils/logger"

export const useShareMultipleCiphers = () => {
  const { cipherStore, user, enterpriseStore } = useStores()
  const { searchService, cryptoService, cipherService } = useCoreService()
  const { notifyTx, notifyApiError } = useToast()
  const { syncProfile } = useCipherData()
  const { wrapKeyFor } = useShareKeys()

  const prepareMemberPayload = async (
    orgKey: SymmetricCryptoKey,
    members: {
      email: string
      publicKeys: { public_key?: string | null; pq_public_key?: string | null }
      role: AccountRoleText
      hide_passwords: boolean
    }[]
  ) => {
    return await Promise.all(
      members.map(async (m) => {
        return {
          username: m.email,
          role: m.role,
          hide_passwords: m.hide_passwords,
          key: await wrapKeyFor(m.publicKeys, orgKey),
        }
      })
    )
  }

  const prepareGroupPayload = async (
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
            .filter((e) => e.email !== user.email)
            .map(async (member) => {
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

  // Share multiple ciphers
  const shareMultipleCiphers = async (
    ids: string[],
    emails: ShareMembers[],
    groups: ShareGroups[]
  ) => {
    try {
      const ciphers =
        (await searchService.searchCiphers("", [(c: CipherView) => ids.includes(c.id)])) || []
      if (!ciphers.length || ciphers.length > MAX_MULTIPLE_SHARE_COUNT) {
        return { kind: "ok" }
      }
      const sharedCiphers: ShareMultipleCiphersData["ciphers"] = []

      // An item already in a share keeps its share key. The server can't tell if the key given to
      // a new member is outdated, so load it first.
      if (ciphers.some((c) => c.organizationId)) {
        const profileRes = await syncProfile()
        if (profileRes.kind !== "ok") {
          return profileRes
        }
      }

      // Prepare org key
      const shareKey: [EncString, SymmetricCryptoKey] = await cryptoService.makeShareKey()
      const orgKey: SymmetricCryptoKey = shareKey[1]
      // Get public keys
      const members = await Promise.all(
        emails.map(async (e) => {
          const publicKeyRes = await cipherStore.getSharingPublicKey(e.email)
          return {
            email: e.email,
            publicKeys: publicKeyRes.kind === "ok" ? publicKeyRes.data : {},
            role: e.role,
            hide_passwords: e.hidePasswords,
          }
        })
      )
      // Prepare cipher
      const prepareCipher = async (c: CipherView) => {
        let _orgKey = orgKey
        if (c.organizationId) {
          const _tempOrgKey = await cryptoService.getOrgKey(c.organizationId)
          if (_tempOrgKey) {
            _orgKey = _tempOrgKey
          }
        }
        const cipherEnc = await cipherService.encrypt(c, _orgKey)
        const data = new CipherRequest(cipherEnc)

        const membersPayload: ShareMultipleCiphersMembers = await prepareMemberPayload(
          _orgKey,
          members
        )
        const groupsPayload: ShareMultipleCiphersGroups = await prepareGroupPayload(_orgKey, groups)

        sharedCiphers.push({
          cipher: {
            id: c.id,
            ...data,
          },
          members: membersPayload,
          groups: groupsPayload,
        })
      }
      await Promise.all(ciphers.map(prepareCipher))
      // Send API
      const res = await cipherStore.shareMultipleCiphers({
        ciphers: sharedCiphers,
        sharing_key: shareKey ? shareKey[0].encryptedString || "" : "",
      })
      if (res.kind === "ok") {
        notifyTx("success", "success:cipher_shared")
        logFirebaseEvent(AnalyticEvents.SHARE_ITENS, user.email)
      } else {
        notifyApiError(res)
      }
      return res
    } catch (e) {
      notifyTx("error", "error:something_went_wrong")
      Logger.error("shareMultipleCiphers: " + e)
      return { kind: "unknown" }
    }
  }
  return { shareMultipleCiphers }
}
