import { AsymmetricKeyType } from "../../enums/asymmetricKeyType"
import { Utils } from "../../misc/utils"

/**
 * A recipient's public key together with its algorithm, so callers can wrap a key for
 * another user without knowing which algorithm that user has.
 */
export class AsymmetricPublicKey {
  constructor(
    readonly type: AsymmetricKeyType,
    readonly key: ArrayBuffer
  ) {
    if (key == null) {
      throw new Error("Must provide key")
    }
  }

  static fromB64(type: AsymmetricKeyType, b64: string): AsymmetricPublicKey {
    return new AsymmetricPublicKey(type, Utils.fromB64ToArray(b64).buffer as ArrayBuffer)
  }

  get keyB64(): string {
    return Utils.fromBufferToB64(this.key)
  }
}

/**
 * Another user's public keys as the server returns them (base64)
 */
export interface RecipientPublicKeys {
  publicKey?: string | null
  pqPublicKey?: string | null
}
