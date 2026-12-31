import { ImageSourcePropType } from "react-native"

import { CipherType } from "core/enums"
import { CipherRepromptType } from "core/enums/cipherRepromptType"
import { CipherRequest } from "core/models/request/cipherRequest"
import { FolderRequest } from "core/models/request/folderRequest"
import {
  AttachmentView,
  CardView,
  CipherView,
  FieldView,
  IdentityView,
  LoginView,
  SecureNoteView,
} from "core/models/view"
import { CollectionView } from "core/models/view/collectionView"
import { PasswordHistoryView } from "core/models/view/passwordHistoryView"

import { AccountRoleText, SharingStatus, SharingType } from "./enum"

export enum CipherActionsModal {
  DEFAULT = "default",
  OTP_ACTIONS = "otpActions",
  SHARE = "share",
  DELETE = "delete",
  LEAVE_SHARE = "leaveShare",
  PREMIUM_ACTION = "premiumAction",
  PREMIUM_LIMIT = "premiumLimit",
}

export enum CipherEditHelperModal {
  PLAN_STORAGE_LIMIT = "planStorageLimit",
  HIDE_EMAIL = "hideEmail",
  GENERATE_PASSWORD = "generatePassword",
  PREMIUM_ACTION = "premiumAction",
  PASSWORD_OTP = "passwordOtp",
  MOVE_TO_FOLDER = "moveToFolder",
}

export type EditShareCipherData = {
  role: AccountRoleText
  hide_passwords?: boolean
}

export type ImportCipherWithFolderData = {
  ciphers: CipherRequest[]
  folders: FolderRequest[]
  folderRelationships: {
    key: number
    value: number
  }[]
}

export type ImportFolderData = {
  folders: FolderRequest[]
}

export type ImportCipherData = {
  ciphers: CipherRequest[]
}

export type MoveFolderData = {
  ids: string[]
  folderId: string | null
}

export type QuickShareCipherData = {
  cipher: CipherRequest
  cipher_id: string
  key: string
  each_email_access_count: number | null
  emails: string[]
  expiration_date: number | null
  max_access_count: number | null
  require_otp: boolean
}

export type ShareMultipleCiphersMembers = {
  username: string
  role: AccountRoleText
  key: string | null
  hide_passwords: boolean
}[]

export type ShareMembers = {
  email: string
  role: AccountRoleText
  hidePasswords: boolean
}

export type ShareGroups = {
  name: string
  id: string
  role: AccountRoleText
  hidePasswords: boolean
}

export type ShareMultipleCiphersGroups = {
  id: string
  role: string
  hide_passwords: boolean
  members: {
    username: string
    key: string | null
  }[]
}[]

export type ShareMultipleCiphersData = {
  ciphers: {
    cipher: CipherRequest & { id: string }
    members: ShareMultipleCiphersMembers
    groups: ShareMultipleCiphersGroups
  }[]
  sharing_key: string
}

// `key_id` is the share's: the server reads it here, not in `cipher`
export type ShareFolderItemData = {
  key_id?: string
  cipher: CipherRequest & { id: string }
}

export type StopShareCipherData = {
  cipher: CipherRequest & { id: string }
}

export type ConfirmShareCipherData = {
  key: string
}

export type SharingInvitationType = {
  access_time: number
  cipher_type: number
  id: string
  item_type: "folder" | "cipher"
  owner: {
    email: string
    full_name: string
  }
  role: AccountRoleText
  share_type: SharingType
  status: SharingStatus
  hide_passwords: boolean
  team: {
    id: string
    name: string
    organization_id: string
  }
}

export type MyShareType = {
  id: string
  description: string
  name: string
  organization_id: string
  members: SharedMemberType[]
  groups: SharedGroupType[]
}

export type SharedMemberType = {
  access_time: string
  avatar: string
  email: string
  full_name: string
  hide_passwords: boolean
  id: string
  pwd_user_id: string
  role: AccountRoleText
  share_type: SharingType
  status: SharingStatus
  username: string
}

export type SharedGroupType = {
  access_time: number
  id: string
  name: string
  role: AccountRoleText
  share_type: SharingType
  hide_passwords: boolean
}

export type GetCiphersParams = {
  deleted: boolean
  searchText: string
  filters: ((c: CipherView) => boolean)[]
  includeExtensions?: boolean
}

export type CipherEditMode = "add" | "edit" | "clone"

export type CipherAppView = {
  id: string
  organizationId: string | null
  folderId: string
  name: string
  notes: string
  type: CipherType
  favorite: boolean
  organizationUseTotp: boolean
  edit: boolean
  viewPassword: boolean
  localData: any
  login: LoginView
  identity: IdentityView
  card: CardView
  secureNote: SecureNoteView
  attachments: AttachmentView[]
  fields: FieldView[]
  passwordHistory: PasswordHistoryView[]
  collectionIds: string[]
  revisionDate: Date | null
  deletedDate: Date
  reprompt: CipherRepromptType
  imgLogo: ImageSourcePropType
  notSync: boolean
  isDeleted: boolean
}

export type CipherShareType = CipherAppView & {
  description: string
  status?: string
  members?: SharedMemberType[]
  groups?: SharedGroupType[]
}

export type FolderShareType = {
  collection: CollectionView
  description: string
  status?: string
  members?: SharedMemberType[]
  groups?: SharedGroupType[]
}

export type ConfirmShareItemInfo =
  | {
      type: "cipher"
      hasFido2Credentials: boolean
      cipherType: CipherType
      imgLogo: ImageSourcePropType
      name: string
      description?: string
    }
  | {
      type: "folder"
      name: string
      cipherCount?: number
    }

export type SharedWithYouType = CipherAppView & {
  isShared?: boolean
  description?: string
  isAccepted?: boolean
}

export type PendingSharedFolderType = {
  // invitation id — used for accept/reject
  id: string
  organizationId: string
  name: string
  description: string
  isAccepted: boolean
}

export interface FileData {
  name: string
  uri: string
  type: string
  size: number
}

export type CipherRequestWithId = CipherRequest & {
  id: string
}

export type Fido2SimpleView = {
  credentialId: string // Base64URL
  keyValue: string // Base64URL
  prfKey: string | null // Base64URL
  rpId: string
  userHandle: string // Base64URL
  userName: string
  creationDate: string
}
