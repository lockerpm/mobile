import { useStores } from "app/models"
import { AsymmetricKeyType } from "core/enums"

import { Logger } from "@/utils/logger"

import { useCipherData } from "./useCipherData"
import { GeneralApiProblem } from "../api/apiProblem"
import { useCoreService } from "../coreService"

// Post-quantum keys are only created for accounts on this KDF version or later, the same gate as
// the web vault (PQ_KEY_TEST_KDF_VERSION). Only creation is gated: every account can open what
// others encrypted for it, and encrypt for others who have a post-quantum key.
export const PQ_KEY_MIN_KDF_VERSION = 2

export function usePqKeyPair() {
  const { user } = useStores()
  const { cryptoService, userService } = useCoreService()
  const { syncProfile } = useCipherData()

  // Creates and uploads the user's post-quantum key pair if they don't have one yet. Call it after
  // a successful sync, so a key already on the server is loaded first.
  // Never throws: a failure here must not get in the way of using the vault.
  const ensurePqKeyPair = async () => {
    let problem: GeneralApiProblem | null = null
    try {
      if (!(userService.getKdfVersion() >= PQ_KEY_MIN_KDF_VERSION)) {
        return
      }
      // After an offline unlock there is only a local hash. The server would answer 401, which
      // logs the user out, so wait for the next online unlock.
      const masterPasswordHash = cryptoService.getServerKeyHash()
      if (!masterPasswordHash) {
        return
      }
      await cryptoService.ensureKeyPair(
        AsymmetricKeyType.MlKem768P384,
        async (publicKey, encPrivateKey) => {
          const res = await user.uploadPqKeys({
            master_password_hash: masterPasswordHash,
            public_key: publicKey.keyB64,
            encrypted_private_key: encPrivateKey.encryptedString!,
          })
          if (res.kind !== "ok") {
            problem = res
            throw new Error(res.kind)
          }
        }
      )
    } catch (e) {
      // @ts-ignore: assigned in the callback above
      if (problem?.kind === "rejected" && problem.status === 409) {
        // Another device uploaded a key first. Ours was discarded, take the server's.
        await syncProfile()
        return
      }
      Logger.error("ensurePqKeyPair: " + e)
    }
  }

  return { ensurePqKeyPair }
}
