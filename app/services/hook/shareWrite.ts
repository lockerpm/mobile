import { Cipher } from "core/models/domain"
import { CipherView } from "core/models/view"

import { GeneralApiProblem } from "../api/apiProblem"

/**
 * Writes to a share made from a device that may hold a stale share key.
 * See core-js docs/post-quantum/README.md#stale-share-keys
 *
 * The server answers 409 when the share key was rotated since this device last synced
 * (`share_key_changed`), or when the item changed on the server meanwhile (`revision_conflict`).
 */
const CONFLICT_CODES = ["share_key_changed", "revision_conflict"]

type ApiResult = { kind: string; status?: number; code?: string }

type ContentKey =
  | "type"
  | "name"
  | "notes"
  | "favorite"
  | "reprompt"
  | "organizationId"
  | "folderId"
  | "collectionIds"
  | "login"
  | "card"
  | "identity"
  | "fields"
  | "attachments"
  | "passwordHistory"

/** The parts of an item that count as its content. Fits both `CipherView` and `CipherAppView`. */
export type ItemContent = { [K in ContentKey]?: CipherView[K] | null }

/** The server's current copy of an item: encrypted, and decrypted with the current share key */
export type LatestCipher = { cipher: Cipher; view: CipherView }

export const isShareConflict = (res: ApiResult) =>
  res.kind === "rejected" && res.status === 409 && CONFLICT_CODES.includes(res.code ?? "")

const pick = <T extends object>(source: T | null | undefined, keys: (keyof T)[]) =>
  keys.map((key) => {
    const value = source?.[key]
    return value instanceof Date ? value.getTime() : value || null
  })

// What the user sees and edits. A rotation re-encrypts an item but never changes this.
const getContent = (c: ItemContent) => [
  pick(c, ["type", "name", "notes", "favorite", "reprompt", "organizationId", "folderId"]),
  [...(c.collectionIds ?? [])].sort(),
  pick(c.login, ["username", "password", "totp"]),
  (c.login?.uris ?? []).map((u) => pick(u, ["uri", "match"])),
  (c.login?.fido2Credentials ?? []).map((f) =>
    pick(f, [
      "credentialId",
      "keyValue",
      "prfKey",
      "rpId",
      "rpName",
      "userHandle",
      "userName",
      "userDisplayName",
      "creationDate",
    ])
  ),
  pick(c.card, ["cardholderName", "brand", "number", "expMonth", "expYear", "code"]),
  pick(c.identity, [
    "title",
    "firstName",
    "middleName",
    "lastName",
    "address1",
    "address2",
    "address3",
    "city",
    "state",
    "postalCode",
    "country",
    "company",
    "email",
    "phone",
    "ssn",
    "username",
    "passportNumber",
    "licenseNumber",
  ]),
  (c.fields ?? []).map((f) => pick(f, ["type", "name", "value"])),
  // Attachments are encrypted in parallel and saved in any order
  (c.attachments ?? []).map((a) => pick(a, ["id", "fileName"]).join()).sort(),
  (c.passwordHistory ?? []).map((p) => p.password),
]

export const hasSameContent = (a: ItemContent, b: ItemContent) =>
  JSON.stringify(getContent(a)) === JSON.stringify(getContent(b))

/**
 * Calls `send`, which must encrypt and send the write, and on a share conflict loads the
 * current share key and calls it once more. `send` must encrypt again on every call, so the
 * retry uses the new key.
 *
 * Pass `edit` when changing an existing item, with `opened`, the item as the user opened it. The
 * retry only happens if the server's copy still has the same content, and gets that copy to build
 * the request on. Otherwise, or if `opened` is unknown, someone else may have edited the item:
 * this returns `item-changed` so the user's edit doesn't overwrite theirs.
 */
export const sendToShare = async <T extends ApiResult>(
  send: (latest?: LatestCipher) => Promise<T>,
  options: {
    refreshKeys: () => Promise<{ kind: "ok" } | GeneralApiProblem>
    edit?: {
      opened: ItemContent | null
      fetchLatest: () => Promise<{ kind: "ok"; data: LatestCipher } | GeneralApiProblem>
    }
  }
): Promise<T | GeneralApiProblem> => {
  const res = await send()
  if (!isShareConflict(res)) {
    return res
  }

  const keys = await options.refreshKeys()
  if (keys.kind !== "ok") {
    return keys
  }
  if (!options.edit) {
    return send()
  }

  const latest = await options.edit.fetchLatest()
  if (latest.kind !== "ok") {
    return latest
  }
  const { opened } = options.edit
  if (!opened || !hasSameContent(latest.data.view, opened)) {
    return { kind: "item-changed" }
  }
  return send(latest.data)
}
