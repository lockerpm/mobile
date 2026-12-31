import { useStores } from "app/models"
import { CipherData } from "core/models/data"
import { Cipher, SymmetricCryptoKey } from "core/models/domain"

import { LatestCipher } from "./shareWrite"
import { GeneralApiProblem } from "../api/apiProblem"
import { useCoreService } from "../coreService"

type PublicKeyResponse = { public_key?: string | null; pq_public_key?: string | null }

// Several writes can fail at once (moving many items): they share one request
let pendingRefresh: Promise<{ kind: "ok"; changed: boolean } | GeneralApiProblem> | null = null

/**
 * Share keys: wrapping them for other users, and loading the current ones after a rotation
 */
export function useShareKeys() {
  const { cipherStore } = useStores()
  const { cryptoService, storageService, syncService, userService } = useCoreService()

  // Every key wrapped for another user goes through here, so it uses their post-quantum key when
  // they have one and RSA otherwise. `response` is a server public key lookup. Returns null when
  // the user has no key pair yet (not registered).
  const wrapKeyFor = async (
    response: PublicKeyResponse,
    key: SymmetricCryptoKey
  ): Promise<string | null> => {
    const encKey = await cryptoService.encryptToRecipient(key.key, {
      publicKey: response.public_key,
      pqPublicKey: response.pq_public_key,
    })
    return encKey?.encryptedString ?? null
  }

  const _refresh = async () => {
    const before = (await storageService.get<Record<string, string>>("encOrgKeys")) || {}
    const res = await cipherStore.getProfile()
    if (res.kind !== "ok") {
      return res
    }
    await syncService.syncProfile(res.data)
    const after = (await storageService.get<Record<string, string>>("encOrgKeys")) || {}
    const changed = Object.keys(after).some((id) => before[id] && before[id] !== after[id])
    return { kind: "ok" as const, changed }
  }

  // Loads the share keys as they are on the server now. `changed` means a share this device knew
  // was rotated, so the items stored here for it can no longer be decrypted until the next sync.
  const refreshShareKeys = () => {
    if (!pendingRefresh) {
      pendingRefresh = _refresh().finally(() => {
        pendingRefresh = null
      })
    }
    return pendingRefresh
  }

  // The server's copy of an item. Call it after `refreshShareKeys`.
  const fetchLatestCipher = async (
    id: string
  ): Promise<{ kind: "ok"; data: LatestCipher } | GeneralApiProblem> => {
    const res = await cipherStore.getCipher(id)
    if (res.kind !== "ok") {
      return res
    }
    const userId = await userService.getUserId()
    const cipher = new Cipher(new CipherData(res.data, userId, res.data.collectionIds))
    return { kind: "ok", data: { cipher, view: await cipher.decrypt() } }
  }

  return { wrapKeyFor, refreshShareKeys, fetchLatestCipher }
}
