import { CipherType, FieldType } from "core/enums"
import { Cipher } from "core/models/domain"
import { AttachmentView, CardView, CipherView, FieldView, LoginView } from "core/models/view"

import { hasSameContent, sendToShare } from "../app/services/hook/shareWrite"

const ok = { kind: "ok" as const }
const conflict = (code: string) => ({ kind: "rejected" as const, status: 409, code })

const item = (changes: Partial<CipherView> = {}): CipherView => {
  const view = new CipherView()
  view.id = "1"
  view.type = CipherType.Login
  view.name = "Mail"
  view.organizationId = "org"
  view.login = Object.assign(new LoginView(), { username: "me", password: "pw" })
  return Object.assign(view, changes)
}

const setup = (latestView: CipherView = item()) => {
  const latest = { cipher: new Cipher(), view: latestView }
  return {
    latest,
    refreshKeys: jest.fn().mockResolvedValue(ok),
    fetchLatest: jest.fn().mockResolvedValue({ kind: "ok", data: latest }),
  }
}

describe("sendToShare", () => {
  it("sends once when there is no conflict", async () => {
    const { refreshKeys } = setup()
    const send = jest.fn().mockResolvedValue(ok)
    expect(await sendToShare(send, { refreshKeys })).toEqual(ok)
    expect(send).toHaveBeenCalledTimes(1)
    expect(refreshKeys).not.toHaveBeenCalled()
  })

  it("returns other errors without retrying", async () => {
    const { refreshKeys } = setup()
    const send = jest.fn().mockResolvedValue(conflict("something_else"))
    expect(await sendToShare(send, { refreshKeys })).toEqual(conflict("something_else"))
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("loads the new key and sends a new item again", async () => {
    const { refreshKeys } = setup()
    const send = jest
      .fn()
      .mockResolvedValueOnce(conflict("share_key_changed"))
      .mockResolvedValueOnce(ok)
    expect(await sendToShare(send, { refreshKeys })).toEqual(ok)
    expect(refreshKeys).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(2)
  })

  it("only retries once", async () => {
    const { refreshKeys } = setup()
    const send = jest.fn().mockResolvedValue(conflict("share_key_changed"))
    expect(await sendToShare(send, { refreshKeys })).toEqual(conflict("share_key_changed"))
    expect(send).toHaveBeenCalledTimes(2)
  })

  it.each(["share_key_changed", "revision_conflict"])(
    "sends an edit again on the server's copy when only the key changed: %s",
    async (code) => {
      const { refreshKeys, fetchLatest, latest } = setup()
      const send = jest.fn().mockResolvedValueOnce(conflict(code)).mockResolvedValueOnce(ok)
      const res = await sendToShare(send, { refreshKeys, edit: { opened: item(), fetchLatest } })
      expect(res).toEqual(ok)
      expect(send).toHaveBeenLastCalledWith(latest)
    }
  )

  it("doesn't overwrite someone else's edit", async () => {
    const { refreshKeys, fetchLatest } = setup(item({ name: "Mail (new)" }))
    const send = jest.fn().mockResolvedValue(conflict("revision_conflict"))
    const res = await sendToShare(send, { refreshKeys, edit: { opened: item(), fetchLatest } })
    expect(res).toEqual({ kind: "item-changed" })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it("doesn't retry an edit when the opened item is unknown", async () => {
    const { refreshKeys, fetchLatest } = setup()
    const send = jest.fn().mockResolvedValue(conflict("revision_conflict"))
    const res = await sendToShare(send, { refreshKeys, edit: { opened: null, fetchLatest } })
    expect(res).toEqual({ kind: "item-changed" })
  })

  it("stops when the new keys can't be loaded", async () => {
    const problem = { kind: "timeout" as const, temporary: true as const }
    const send = jest.fn().mockResolvedValue(conflict("share_key_changed"))
    const refreshKeys = jest.fn().mockResolvedValue(problem)
    expect(await sendToShare(send, { refreshKeys })).toEqual(problem)
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe("hasSameContent", () => {
  const field = (value: string) =>
    Object.assign(new FieldView(), { type: FieldType.Text, name: "pin", value })
  const file = (id: string) => Object.assign(new AttachmentView(), { id, fileName: id + ".txt" })

  it("ignores how empty values are written, dates and attachment order", () => {
    const opened = item({
      notes: "",
      folderId: "",
      fields: [],
      attachments: [file("a"), file("b")],
      revisionDate: new Date(1),
    })
    const server = item({
      attachments: [file("b"), file("a")],
      revisionDate: new Date(2),
    })
    server.card = new CardView()
    expect(hasSameContent(opened, server)).toBe(true)
  })

  it.each([
    ["password", { login: Object.assign(new LoginView(), { username: "me", password: "x" }) }],
    ["custom field", { fields: [field("2")] }],
    ["attachment", { attachments: [file("a"), file("c")] }],
    ["folder", { collectionIds: ["other"] }],
    ["favorite", { favorite: true }],
  ])("sees a changed %s", (_, changes) => {
    const opened = item({ fields: [field("1")], attachments: [file("a"), file("b")] })
    const server = item({ fields: [field("1")], attachments: [file("a"), file("b")], ...changes })
    expect(hasSameContent(opened, server)).toBe(false)
  })
})
