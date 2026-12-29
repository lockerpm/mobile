import { ApiResponse } from "apisauce"
import { PasskeyGetRequest, PasskeyCreateRequest } from "react-native-passkey"

import {
  AccountRecovery,
  LoginData,
  UseLoginMethod,
  LoginResult,
  SocialLogin,
  AgreeTermsRequest,
  WebauthCredential,
  OnPremisePreloginData,
  AuthPasskeyRequest,
  EmailOtpRequestRequest,
  RegisterPasskeyOptionRequest,
  RegisterPasskeyRequest,
  RegisterRequest,
  ResetIDPasswordRequest,
  ResetIDPasswordWithCode,
  SetNewPasswordSocialLoginRequest,
  SocialLoginRequest,
  OnPremiseIdentifierData,
  OnpremisePreloginPayload,
  LoginPinCodeData,
} from "app/static/types"
import { LoginMethod } from "app/static/types/enum"

import { Logger } from "@/utils/logger"

import { Api, api } from "./api"
import { GeneralApiProblem, getGeneralApiProblem } from "./apiProblem"

/**
 * Login to id.locker
 */

class IdApi {
  private api: Api = api

  async activateEmail(
    token: string
  ): Promise<{ kind: "ok"; data: { token: string } } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.get(
        `/v3/sso/users/activate_account/${token}?is_login=1&scope=pwdmanager`
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      const data = response.data

      return { kind: "ok", data }
    } catch (e) {
      Logger.error("loginMethod", e)
      return { kind: "bad-data" }
    }
  }

  // ID login
  async loginMethod(
    username: string
  ): Promise<{ kind: "ok"; data: UseLoginMethod } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(`/v3/sso/auth/method`, {
        username,
      })
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      const data = response.data

      return { kind: "ok", data }
    } catch (e) {
      Logger.error("loginMethod", e)
      return { kind: "bad-data" }
    }
  }

  // ID login
  async login(
    payload: LoginData,
    deviceId: string,
    isOtp?: boolean
  ): Promise<{ kind: "ok"; data: LoginResult } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")
      this.api.apisauce.setHeader("device-id", deviceId)

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        `/v3/sso/auth${isOtp ? "/otp" : ""}`,
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      const data = response.data

      return { kind: "ok", data }
    } catch (e) {
      Logger.error("login", e)
      return { kind: "bad-data" }
    }
  }

  // ID social login
  async socialLogin(
    payload: SocialLoginRequest,
    deviceId: string
  ): Promise<{ kind: "ok"; data: SocialLogin } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")
      this.api.apisauce.setHeader("device-id", deviceId)

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/auth/social",
        payload
      )

      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      const data = response.data

      return { kind: "ok", data }
    } catch (e) {
      Logger.error("socialLogin", e)
      return { kind: "bad-data" }
    }
  }

  // Agree to Terms of Service for an account that is not activated yet.
  // `ssoToken` is the token just returned by /v3/sso/auth/social; it is sent
  // per-request so it never lands in the shared apisauce headers.
  async agreeTerms(
    ssoToken: string,
    payload: AgreeTermsRequest
  ): Promise<{ kind: "ok" } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.put("/v3/sso/me/term", payload, {
        headers: { Authorization: `Bearer ${ssoToken}` },
      })

      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }

      return { kind: "ok" }
    } catch (e) {
      Logger.error("agreeTerms", e)
      return { kind: "bad-data" }
    }
  }

  // authentication PASSKEY
  async authPasskeyOptions(username: string): Promise<
    | {
        kind: "ok"
        data: PasskeyGetRequest
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/users/webauthn/auth/options",
        { username }
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }

      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("authPasskeyOptions", e)
      return { kind: "unknown", temporary: true }
    }
  }

  async authPasskey(
    payload: AuthPasskeyRequest,
    deviceId?: string
  ): Promise<
    | {
        kind: "ok"
        data: LoginResult
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")
      this.api.apisauce.setHeader("device-id", deviceId || "")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/users/webauthn/auth",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      const data = response.data

      return { kind: "ok", data }
    } catch (e) {
      Logger.error("authPasskey", e)
      return { kind: "unknown", temporary: true }
    }
  }

  // ID register
  async register(payload: RegisterRequest): Promise<{ kind: "ok" } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post("/v3/sso/users", payload)
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }

      return { kind: "ok" }
    } catch (e) {
      Logger.error("register", e)
      return { kind: "unknown", temporary: true }
    }
  }

  // register PASSKEY
  async registerPasskeyOptions(payload: RegisterPasskeyOptionRequest): Promise<
    | {
        kind: "ok"
        data: PasskeyCreateRequest
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/users/webauthn/register/options",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }

      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("registerPasskeyOptions", e)
      return { kind: "unknown", temporary: true }
    }
  }

  async registerPasskey(payload: RegisterPasskeyRequest): Promise<
    | {
        kind: "ok"
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/users/webauthn/register",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }

      return { kind: "ok" }
    } catch (e) {
      Logger.error("registerPasskey", e)
      return { kind: "unknown", temporary: true }
    }
  }

  // Resend login pin code via email
  async resendPinCode(
    email: string,
    lang: string,
    nonce: string
  ): Promise<{ kind: "ok" } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")
      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post("/v3/sso/auth/code/send", {
        username: email,
        lang,
        scope: "pwdmanager",
        nonce,
      })
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok" }
    } catch (e) {
      Logger.error("resendPinCode", e)
      return { kind: "bad-data" }
    }
  }

  // Resend login pin code via email
  async pinCodeLogin(
    otp: string,
    nonce: string,
    fromSignUp = false
  ): Promise<
    | {
        kind: "ok"
        data: LoginResult
      }
    | GeneralApiProblem
  > {
    try {
      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/auth/code",
        fromSignUp
          ? {
              code: otp,
              nonce,
              agree_terms: true,
            }
          : {
              code: otp,
              nonce,
            }
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("pinCodeLogin", e)
      return { kind: "bad-data" }
    }
  }

  // Resend login pin code via email
  async pinCodeLoginWith2FA(
    params: LoginPinCodeData
  ): Promise<{ kind: "ok"; data: LoginResult } | GeneralApiProblem> {
    try {
      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/auth/code/otp",
        params
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("pinCodeLoginWith2FA", e)
      return { kind: "bad-data" }
    }
  }

  // Get email OTP
  async sendOtpEmail(
    payload: EmailOtpRequestRequest
  ): Promise<{ kind: "ok"; success: boolean } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/auth/otp/mail",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", success: response.data.success }
    } catch (e) {
      Logger.error("sendOtpEmail", e)
      return { kind: "bad-data" }
    }
  }

  // Account recovery
  async recoverAccount(payload: { username: string }): Promise<
    | {
        kind: "ok"
        data: AccountRecovery[]
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/users/account_recovery",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("recoverAccount", e)
      return { kind: "bad-data" }
    }
  }

  // Reset ID password
  async resetPassword(
    payload: ResetIDPasswordRequest
  ): Promise<{ kind: "ok"; success: boolean } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/users/reset_password",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", success: response.data.success }
    } catch (e) {
      Logger.error("resetPassword", e)
      return { kind: "bad-data" }
    }
  }

  // Reset ID password with code
  async resetPasswordWithCode(payload: ResetIDPasswordWithCode): Promise<
    | {
        kind: "ok"
        data: {
          reset_password_url: string
        }
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/users/reset_password/token",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("resetPasswordWithCode", e)
      return { kind: "bad-data" }
    }
  }

  // Set new ID password
  async setNewPassword(payload: {
    new_password: string
    token: string
  }): Promise<{ kind: "ok" } | GeneralApiProblem> {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/users/new_password",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok" }
    } catch (e) {
      Logger.error("setNewPassword", e)
      return { kind: "bad-data" }
    }
  }

  // Set new ID password when signup by using social login
  async setPassword(payload: SetNewPasswordSocialLoginRequest): Promise<
    | {
        kind: "ok"
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post(
        "/v3/sso/new_password",
        payload
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok" }
    } catch (e) {
      Logger.error("setPassword", e)
      return { kind: "bad-data" }
    }
  }

  async webAuthListCredentials(
    apiToken: string,
    vaultToken: string,
    paging: number
  ): Promise<
    | {
        kind: "ok"
        data: WebauthCredential[]
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.setHeader("Authorization", `Bearer ${apiToken}`)
      this.api.apisauce.setHeader("Locker-Session-Token", `${vaultToken}`)

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.get(
        `/v3/sso/users/me/webauthn/list?paging=${paging}`
      )
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      const data = response.data

      return { kind: "ok", data }
    } catch (e) {
      Logger.error("webAuthListCredentials", e)
      return { kind: "bad-data" }
    }
  }

  // Logout
  async logout(
    apiToken: string,
    vaultToken?: string
  ): Promise<
    | {
        kind: "ok"
      }
    | GeneralApiProblem
  > {
    try {
      this.api.apisauce.setHeader("Authorization", `Bearer ${apiToken}`)
      if (vaultToken) {
        this.api.apisauce.setHeader("Locker-Session-Token", `${vaultToken}`)
      } else {
        this.api.apisauce.deleteHeader("Locker-Session-Token")
      }

      // make the api call
      const response: ApiResponse<any> = await this.api.apisauce.post("/v3/users/logout")
      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok" }
    } catch (e) {
      Logger.error("logout", e)
      return { kind: "rejected" }
    } finally {
      this.api.apisauce.deleteHeader("Authorization")
      this.api.apisauce.deleteHeader("Locker-Session-Token")
    }
  }

  async businessLoginMethod(): Promise<
    | {
        kind: "ok"
        data: {
          login_method: LoginMethod
        }
      }
    | GeneralApiProblem
  > {
    try {
      const response: ApiResponse<any> = await this.api.apisauce.get(
        `/v3/cystack_platform/pm/users/me/login_method`
      )

      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("businessLoginMethod", e)
      return { kind: "bad-data" }
    }
  }

  async onPremisePreLogin(preLoginPayload: OnpremisePreloginPayload): Promise<
    | {
        kind: "ok"
        data: OnPremisePreloginData[]
      }
    | GeneralApiProblem
  > {
    try {
      const response: ApiResponse<any> = await this.api.apisauce.post(
        `/v3/cystack_platform/pm/users/onpremise/prelogin`,
        preLoginPayload
      )

      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("onPremisePreLogin", e)
      return { kind: "bad-data" }
    }
  }

  async onPremiseIdentifier(identifier: string): Promise<
    | {
        kind: "ok"
        data: OnPremiseIdentifierData
      }
    | GeneralApiProblem
  > {
    try {
      const response: ApiResponse<any> = await this.api.apisauce.post(
        `/v3/cystack_platform/pm/users/onpremise/identifier`,
        { identifier }
      )

      // the typical ways to die when calling an api
      if (!response.ok) {
        const problem = getGeneralApiProblem(response)
        if (problem) return problem
      }
      return { kind: "ok", data: response.data }
    } catch (e) {
      Logger.error("onPremiseIdentifier", e)
      return { kind: "bad-data" }
    }
  }
}

export const idApi = new IdApi()
