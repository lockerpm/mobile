import { cast, types } from "mobx-state-tree"
import DeviceInfo from "react-native-device-info"

import { idApi } from "app/services/api/idApi"
import { passwordlessApi } from "app/services/api/passwordlessApi"
import { toolApi } from "app/services/api/toolApi"
import { userApi } from "app/services/api/userApi"
import {
  AuthPasskeyRequest,
  ChangePasswordRequest,
  UploadPqKeysRequest,
  CreateBackupCredentialRequest,
  Enterprise,
  LoginData,
  LoginPinCodeData,
  RegisterLockerRequest,
  RegisterPasskeyOptionRequest,
  RegisterPasskeyRequest,
  RegisterRequest,
  SessionLoginRequest,
  SocialLoginRequest,
  AgreeTermsRequest,
  UserIDType,
  UserLockerType,
  UserPlan,
} from "app/static/types"
import {
  AccountType,
  AppTimeoutType,
  EmergencyAccessType,
  PlanType,
  PlanTypeDuration,
  PolicyType,
  TimeoutActionType,
} from "app/static/types/enum"
import { AppEventType, EventBus } from "app/utils/eventBus"

import { withSetPropAction } from "../helpers/withSetPropAction"

/**
 * Model description here for TypeScript hints.
 */
export const UserModel = types
  .model("User")
  .props({
    apiToken: types.string,
    vaultToken: types.string,
    deviceId: types.string,

    // ID
    isLoggedIn: types.boolean,
    email: types.string,
    username: types.string,
    full_name: types.string,
    avatar: types.string,

    // PM
    isLoggedInPw: types.boolean,
    pwd_user_id: types.string,
    pwd_user_type: types.string,
    is_pwd_manager: types.boolean,
    fingerprint: types.string,
    hide_master_password: types.boolean,

    // Others data
    enterprise: types.maybeNull(types.frozen<Enterprise>()),
    plan: types.maybeNull(
      types.frozen<UserPlan>({
        name: "Free",
        is_family: false,
        alias: PlanType.FREE,
        cancel_at_period_end: false,
        duration: PlanTypeDuration.MONTHLY,
        next_billing_time: 0,
        payment_method: "",
        max_number: 0,
      })
    ),
    biometricIntroShown: types.maybeNull(types.boolean),

    // On premise user
    onPremiseUser: types.maybeNull(types.boolean),
    onPremiseLastBaseUrl: types.maybeNull(types.string),
    isPasswordlessLogin: types.maybeNull(types.boolean),

    // User settings
    isBiometricUnlockList: types.array(types.string), // store user email
    appTimeout: types.optional(types.number, AppTimeoutType.APP_CLOSE),
    appTimeoutAction: types.optional(types.string, TimeoutActionType.LOCK),
    disablePushNotifications: types.maybeNull(types.boolean),
    haveRequestedPushPermission: types.maybeNull(types.boolean),
  })
  .actions(withSetPropAction)
  .views((self) => ({
    get isFreePlan() {
      return self.plan?.alias === PlanType.FREE && self.pwd_user_type !== "enterprise"
    },
    get isFamilyPlan() {
      return self.plan?.alias === PlanType.FAMILY
    },
    get isLifeTimePremiumPlan() {
      return self.plan?.alias === PlanType.LIFETIME_PREMIUM
    },
    get isLifeTimeFamilyPlan() {
      return self.plan?.alias === PlanType.LIFETIME_FAMILY
    },
    get isLifeTimeTeamFamilyPlan() {
      return self.plan?.alias === PlanType.LIFETIME_FAMILY_TEAM
    },
    get isLifeTimeCouplePlan() {
      return self.plan?.alias === PlanType.LIFETIME_COUPLE
    },
    get isPremiumPlan() {
      return self.plan?.alias === PlanType.PREMIUM
    },
    get isEnterprise() {
      return self.pwd_user_type === "enterprise" && self.enterprise
    },
    get isBiometricUnlock() {
      return self.isBiometricUnlockList.includes(self.email)
    },
  })) // eslint-disable-line @typescript-eslint/no-unused-vars
  .actions((self) => ({
    setApiToken: (token: string) => {
      self.apiToken = token
    },
    setVaultToken: (token: string) => {
      self.vaultToken = token
    },
    setOnPremaiseEmail: (email: string) => {
      self.email = email
    },
    setOnPremiseUser: (val: boolean) => {
      self.onPremiseUser = val
    },
    setPasswordlessLogin: (val: boolean) => {
      self.isPasswordlessLogin = val
    },
    setOnPremiseLastBaseUrl: (baseUrl: string) => {
      self.onPremiseLastBaseUrl = baseUrl
    },
    saveUser: (userSnapshot: UserIDType) => {
      self.isLoggedIn = true
      self.email = userSnapshot.email
      self.username = userSnapshot.username
      self.full_name = userSnapshot.full_name
      self.avatar = userSnapshot.avatar
      // sync language with server
      // self.customer_language = userSnapshot.customer_language
      // self.language = userSnapshot.customer_language
    },
    saveUserPw: (userSnapshot: UserLockerType) => {
      self.pwd_user_id = userSnapshot.pwd_user_id
      self.is_pwd_manager = userSnapshot.is_pwd_manager
      self.pwd_user_type = userSnapshot.pwd_user_type
      self.hide_master_password = userSnapshot.hide_master_password
    },
    setHideMasterPassword: (value: boolean) => {
      self.hide_master_password = value
    },
    saveEnterprise: (enterprise: Enterprise[]) => {
      self.enterprise = enterprise[0]
    },
    setLoggedIn: (isLoggedIn: boolean) => {
      self.isLoggedIn = isLoggedIn
    },
    setLoggedInPw: (isLoggedInPw: boolean) => {
      self.isLoggedInPw = isLoggedInPw
    },
    setFingerprint: (fingerprint: string) => {
      self.fingerprint = fingerprint
    },
    setPlan: (plan: UserPlan) => {
      self.plan = cast(plan)
    },
    setBiometricIntroShown: (val: boolean) => {
      self.biometricIntroShown = val
    },
    // User settings
    setDeviceId: (id: string) => {
      self.deviceId = id
    },
    setBiometricUnlock: (isActive: boolean) => {
      if (isActive) {
        self.isBiometricUnlockList = cast([self.email, ...self.isBiometricUnlockList])
      } else {
        const index = self.isBiometricUnlockList.findIndex((e) => e === self.email)
        if (index >= 0) {
          self.isBiometricUnlockList.splice(index, 1)
        }
      }
    },
    setAppTimeout: (timeout: number) => {
      self.appTimeout = timeout
    },
    setAppTimeoutAction: (action: string) => {
      self.appTimeoutAction = action
    },
    setPushNotificationsSetting: (val: boolean) => {
      self.disablePushNotifications = val
    },
    setHaveRequestedPushPermission: (val: boolean) => {
      self.haveRequestedPushPermission = val
    },
    clearUser: () => {
      self.apiToken = ""
      self.vaultToken = ""

      // ID
      self.isLoggedIn = false
      self.email = ""
      self.username = ""
      self.full_name = ""
      self.avatar = ""

      // PM
      self.isLoggedInPw = false
      self.pwd_user_id = ""
      self.pwd_user_type = ""
      self.is_pwd_manager = false
      self.hide_master_password = false
      self.enterprise = null
      self.plan = null
      self.fingerprint = ""
      self.onPremiseUser = false
      self.onPremiseLastBaseUrl = ""
      self.isPasswordlessLogin = false
      self.biometricIntroShown = null
    },
    clearSettings: () => {
      self.appTimeout = AppTimeoutType.APP_CLOSE
      self.appTimeoutAction = TimeoutActionType.LOCK
      self.disablePushNotifications = false
    },
  })) // eslint-disable-line @typescript-eslint/no-unused-vars
  .actions((self) => ({
    // -------------------- ID ------------------------
    getUser: async (options?: { customToken?: string; dontSetData?: boolean }) => {
      const res = await userApi.getUser(options?.customToken || self.apiToken)
      if (res.kind === "ok" && !options?.dontSetData) {
        if (self.email && res.user.email !== self.email) {
          EventBus.emit(AppEventType.CLEAR_ALL_DATA, null)
          self.clearSettings()
        }
        self.saveUser(res.user)
      }
      return res
    },
    sendOtpEmail: async (username: string, password: string, request_code: string) => {
      const res = await idApi.sendOtpEmail({ username, password, request_code })
      return res
    },

    resetPassword: async (username: string, method: string, request_code: string) => {
      const res = await idApi.resetPassword({ username, method, request_code })
      return res
    },

    resetPasswordWithCode: async (username: string, code: string) => {
      const res = await idApi.resetPasswordWithCode({ username, code })
      return res
    },
    changeLanguage: async (language: string) => {
      const res = await userApi.setUserLanguage(self.apiToken, self.vaultToken, language)
      return res
    },

    webAuthListCredentials: async (paging: number) => {
      const res = await idApi.webAuthListCredentials(self.apiToken, self.vaultToken, paging)
      return res
    },

    registerByPinCode: async (otp: string, nonce: string, fromSignUp = false) => {
      const res = await idApi.pinCodeLogin(otp, nonce, fromSignUp)
      if (res.kind === "ok") {
        if (res.data.token) {
          const pmRes = await userApi.getPMToken(
            res.data.token,
            {
              SERVICE_URL: "/",
              SERVICE_SCOPE: "pwdmanager",
              CLIENT: "mobile",
            },
            self.deviceId
          )
          if (pmRes.kind === "ok") {
            self.setApiToken(pmRes.data.access_token)
            self.setLoggedIn(true)
          }
          return pmRes
        }
      }
      return res
    },

    loginPinCode2FA: async (params: LoginPinCodeData) => {
      const res = await idApi.pinCodeLoginWith2FA(params)
      if (res.kind === "ok") {
        if (res.data.token) {
          const pmRes = await userApi.getPMToken(
            res.data.token,
            {
              SERVICE_URL: "/",
              SERVICE_SCOPE: "pwdmanager",
              CLIENT: "mobile",
            },
            self.deviceId
          )
          if (pmRes.kind === "ok") {
            self.setApiToken(pmRes.data.access_token)
            self.setLoggedIn(true)
          }
          return pmRes
        }
      }
      return res
    },

    loginMethod: async (username: string) => {
      const res = await idApi.loginMethod(username)
      return res
    },

    login: async (payload: LoginData, isOtp?: boolean) => {
      const res = await idApi.login(payload, self.deviceId, isOtp)
      if (res.kind === "ok") {
        if (res.data.token) {
          const pmRes = await userApi.getPMToken(
            res.data.token,
            {
              SERVICE_URL: "/",
              SERVICE_SCOPE: "pwdmanager",
              CLIENT: "mobile",
            },
            self.deviceId
          )
          if (pmRes.kind === "ok") {
            self.setApiToken(pmRes.data.access_token)
            self.setLoggedIn(true)
          }
          return pmRes
        }
      }
      return res
    },

    activate: async (token: string) => {
      const pmRes = await userApi.getPMToken(
        token,
        {
          SERVICE_URL: "/",
          SERVICE_SCOPE: "pwdmanager",
          CLIENT: "mobile",
        },
        self.deviceId
      )
      if (pmRes.kind === "ok") {
        self.setApiToken(pmRes.data.access_token)
        self.setLoggedIn(true)
      }
      return pmRes
    },

    authPasskey: async (payload: AuthPasskeyRequest) => {
      const res = await idApi.authPasskey(payload, self.deviceId)
      if (res.kind === "ok") {
        if (res.data.token) {
          const pmRes = await userApi.getPMToken(
            res.data.token,
            {
              SERVICE_URL: "/",
              SERVICE_SCOPE: "pwdmanager",
              CLIENT: "mobile",
            },
            self.deviceId
          )
          if (pmRes.kind === "ok") {
            self.setApiToken(pmRes.data.access_token)
            self.setLoggedIn(true)
          }
          return pmRes
        }
      }
      return res
    },
    authPasskeyOptions: async (username: string) => {
      const res = await idApi.authPasskeyOptions(username)
      return res
    },

    socialLogin: async (payload: SocialLoginRequest) => {
      const res = await idApi.socialLogin(payload, self.deviceId)
      return res
    },

    agreeTerms: async (ssoToken: string, payload: AgreeTermsRequest) => {
      const res = await idApi.agreeTerms(ssoToken, payload)
      return res
    },

    getPMToken: async (token: string) => {
      const pmRes = await userApi.getPMToken(
        token,
        {
          SERVICE_URL: "/",
          SERVICE_SCOPE: "pwdmanager",
          CLIENT: "mobile",
        },
        self.deviceId
      )

      if (pmRes.kind === "ok") {
        self.setApiToken(pmRes.data.access_token)
        self.setLoggedIn(true)
      }
      return pmRes
    },

    register: async (payload: RegisterRequest) => {
      const res = await idApi.register(payload)
      return res
    },

    registerPasskeyOptions: async (payload: RegisterPasskeyOptionRequest) => {
      const res = await idApi.registerPasskeyOptions(payload)
      return res
    },

    registerPasskey: async (payload: RegisterPasskeyRequest) => {
      const res = await idApi.registerPasskey(payload)
      return res
    },

    logout: async () => {
      const res = await idApi.logout(self.apiToken, self.vaultToken)
      self.clearUser()
      self.clearSettings()
      return res
    },

    deauthorizeSessions: async (hashedPassword: string) => {
      const res = await userApi.deauthorizeSessions(self.apiToken, self.vaultToken, hashedPassword)
      return res
    },

    purgeAccount: async (hashedPassword: string) => {
      const res = await userApi.purgeAccount(self.apiToken, self.vaultToken, hashedPassword)
      return res
    },

    deleteAccount: async (hashedPassword: string) => {
      const res = await userApi.deleteAccount(self.apiToken, self.vaultToken, hashedPassword)
      return res
    },

    // -------------------- LOCKER ------------------------
    sendPasswordHint: async (email: string) => {
      const res = await userApi.sendMasterPasswordHint(self.apiToken, { email })
      return res
    },

    getUserPw: async () => {
      const res = await userApi.getUserPw(self.apiToken)
      if (res.kind === "ok") {
        self.saveUserPw(res.user)
        if (res.user.pwd_user_type === AccountType.ENTERPRISE && !self.onPremiseUser) {
          const _res = await userApi.getEnterprise(self.apiToken)
          if (_res.kind === "ok") {
            self.saveEnterprise(_res.data)
          }
        }
      }
      return res
    },
    getEnterprise: async () => {
      const _res = await userApi.getEnterprise(self.apiToken)
      if (_res.kind === "ok") {
        self.saveEnterprise(_res.data)
      }
    },

    hideUserMassterPassword: async (hide: boolean) => {
      const res = await userApi.hideUserMassterPassword(self.apiToken, self.vaultToken, hide)
      if (res.kind === "ok") {
        self.setHideMasterPassword(hide)
      }
    },

    sessionLogin: async (payload: SessionLoginRequest) => {
      const res = await userApi.sessionLogin(self.apiToken, payload)
      if (res.kind === "ok") {
        self.setLoggedInPw(true)
      }
      return res
    },
    registerLocker: async (payload: RegisterLockerRequest) => {
      const res = await userApi.registerLocker(self.apiToken, payload)
      return res
    },

    changeMasterPassword: async (payload: ChangePasswordRequest) => {
      const res = await userApi.changeMasterPassword(self.apiToken, self.vaultToken, payload)
      return res
    },
    uploadPqKeys: async (payload: UploadPqKeysRequest) => {
      const res = await userApi.uploadPqKeys(self.apiToken, self.vaultToken, payload)
      return res
    },
    lock: () => {
      self.setLoggedInPw(false)
    },
    loadPlan: async () => {
      if (self.pwd_user_type === "enterprise") {
        self.setPlan({
          name: "Premium",
          is_family: false,
          alias: PlanType.PREMIUM,
          cancel_at_period_end: false,
          duration: PlanTypeDuration.MONTHLY,
          next_billing_time: 0,
          payment_method: "mobile",
          max_number: 0,
        })
        return null
      }
      const res = await userApi.getPlan(self.apiToken, self.vaultToken)
      if (res.kind === "ok") {
        self.setPlan(res.data)
      }
      return res
    },
    getTeamPolicies: async (organizationId: string) => {
      const res = await userApi.getTeamPolicies(self.apiToken, self.vaultToken, organizationId)
      return res
    },
    getTeamPolicy: async (organizationId: string, policyType: PolicyType) => {
      const res = await userApi.getTeamPolicy(
        self.apiToken,
        self.vaultToken,
        organizationId,
        policyType
      )
      return res
    },
    updateFCM: async (token: string | null) => {
      const res = await userApi.updateFCM(self.apiToken, self.vaultToken, {
        fcm_id: token ?? null,
        device_identifier: await DeviceInfo.getUniqueId(),
      })
      return res
    },
    getBillingDocuments: async (page: number) => {
      const res = await userApi.getBillingDocuments(self.apiToken, self.vaultToken, page)
      return res
    },
    getFamilyMember: async () => {
      const res = await userApi.getFamilyMember(self.apiToken, self.vaultToken)
      return res
    },
    addFamilyMember: async (memberEmails: string[]) => {
      const res = await userApi.addFamilyMember(self.apiToken, self.vaultToken, memberEmails)
      return res
    },
    removeFamilyMember: async (memberID: string) => {
      const res = await userApi.removeFamilyMember(self.apiToken, self.vaultToken, memberID)
      return res
    },
    getReferLink: async () => {
      const res = await userApi.getReferLink(self.apiToken, self.vaultToken)
      return res
    },
    getTrialEligible: async () => {
      const res = await userApi.getTrialEligible(self.apiToken, self.vaultToken)
      return res
    },
    // NOTIFICATION SETTING
    getNotificationSettings: async () => {
      const res = await userApi.getNotificationSettings(self.apiToken, self.vaultToken)
      return res
    },
    updateNotiSettings: async (categoryId: string, mail: boolean, notification: boolean) => {
      const res = await userApi.updateNotiSettings(
        self.apiToken,
        self.vaultToken,
        categoryId,
        mail,
        notification
      )
      return res
    },
    fetchInAppNoti: async () => {
      const res = await toolApi.fetchInAppNoti(self.apiToken, self.vaultToken)
      return res
    },
    markReadInAppNoti: async (id: string) => {
      const res = await toolApi.markReadInappNoti(self.apiToken, self.vaultToken, id)
      return res
    },
    // EMERGENCY ACCESS
    inviteEA: async (email: string, key: string, type: EmergencyAccessType, waitTime: number) => {
      const res = await userApi.EAInvite(self.apiToken, self.vaultToken, email, key, type, waitTime)
      return res
    },
    trustedEA: async () => {
      const res = await userApi.EATrusted(self.apiToken, self.vaultToken)
      return res
    },
    grantedEA: async () => {
      const res = await userApi.EAGranted(self.apiToken, self.vaultToken)
      return res
    },
    yourTrustedActionEA: async (id: string, action: "reject" | "approve" | "reinvite") => {
      const res = await userApi.EAyourTrustedAction(self.apiToken, self.vaultToken, id, action)
      if (res.kind === "ok") {
        return true
      }
      return false
    },
    trustedYouActionEA: async (id: string, action: "accept" | "initiate") => {
      const res = await userApi.EATrustedYouAction(self.apiToken, self.vaultToken, id, action)
      if (res.kind === "ok") {
        return true
      }
      return false
    },
    takeoverEA: async (id: string) => {
      const res = await userApi.EATakeover(self.apiToken, self.vaultToken, id)
      return res
    },
    passwordEA: async (id: string, payload: any) => {
      const res = await userApi.EAPassword(self.apiToken, self.vaultToken, id, payload)
      return res
    },
    lockerPasswordEA: async (id: string, newPass: string) => {
      const res = await userApi.EALockerPassword(self.apiToken, self.vaultToken, id, newPass)
      return res
    },
    viewEA: async (id: string) => {
      const res = await userApi.EAView(self.apiToken, self.vaultToken, id)
      return res
    },
    removeEA: async (id: string) => {
      const res = await userApi.EARemove(self.apiToken, self.vaultToken, id)
      if (res.kind === "ok") {
        return true
      }
      return false
    },
    // business
    businessLoginMethod: async () => {
      const res = await idApi.businessLoginMethod()
      return res
    },
    preLogin: async () => {
      const res = await userApi.preLogin(self.apiToken)
      return res
    },
    // Passwordless (passkey PRF)
    getPasswordlessCredentials: async () => {
      const res = await passwordlessApi.getPasswordlessCredentials(self.apiToken, self.email)
      return res
    },
    createBackupCredential: async (payload: CreateBackupCredentialRequest) => {
      const res = await passwordlessApi.createBackupCredential(
        self.apiToken,
        self.vaultToken,
        payload
      )
      return res
    },
    deleteBackupCredential: async (id: string) => {
      const res = await passwordlessApi.deleteBackupCredential(self.apiToken, self.vaultToken, id)
      return res
    },
    deletePrimaryPasswordlessCredential: async () => {
      const res = await passwordlessApi.deletePrimaryPasswordlessCredential(
        self.apiToken,
        self.vaultToken
      )
      return res
    },
    // Marketing
    fetchMarketingContent: async (language: string) => {
      const res = await userApi.fetchMarketingContent(self.apiToken, self.vaultToken, language)
      return res
    },
    getChatWootIdHash: async () => {
      const res = await userApi.getChatWootIdHash(self.apiToken, self.vaultToken)
      return res
    },
  })) // eslint-disable-line @typescript-eslint/no-unused-vars
  .postProcessSnapshot((snapShot) => {
    return {
      ...snapShot,
      isLoggedInPw: false,
      saveIosAutofillInfor: false,
      isPasswordlessLogin: false,
    }
  })

export const createUserStoreDefaultModel = () =>
  types.optional(UserModel, {
    // Data
    apiToken: "",
    vaultToken: "",
    deviceId: "",

    // ID
    isLoggedIn: false,
    email: "",
    username: "",
    full_name: "",
    avatar: "",

    // PM
    isLoggedInPw: false,
    pwd_user_id: "",
    pwd_user_type: "",
    is_pwd_manager: false,
    fingerprint: "",
    hide_master_password: false,

    // Others data
    plan: null,
    enterprise: null,
    biometricIntroShown: false,

    // On premise user
    onPremiseUser: false,
    onPremiseLastBaseUrl: "",
    isPasswordlessLogin: false,

    // User settings
    isBiometricUnlockList: [], // store user email
    appTimeout: AppTimeoutType.APP_CLOSE,
    appTimeoutAction: TimeoutActionType.LOCK,
    disablePushNotifications: false,
    saveIosAutofillInfor: false,

    haveRequestedPushPermission: false,
  })
