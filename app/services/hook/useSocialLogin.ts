import { useCallback, useState } from "react"
import { Platform } from "react-native"
import { appleAuth } from "@invertase/react-native-apple-authentication"
import { GoogleSignin, statusCodes } from "@react-native-google-signin/google-signin"
import { LoginManager, AccessToken, AuthenticationToken } from "react-native-fbsdk-next"

import { useStores } from "app/models"

import Config from "@/config"
import { Logger } from "@/utils/logger"

import { useToast } from "../utils"
import { PendingSocialSession, pendingSocialSession } from "./pendingSocialSession"
import { useHelper } from "./useHelper"
import { getCookies, logRegisterSuccessEvent } from "../../utils/analytics"

export type SocialLoginCallbacks = {
  setIsLoading: (val: boolean) => void
  onLoggedIn: (newUser: boolean, token: string) => void
  /**
   * Called when the account has not agreed to the Terms of Service yet.
   * The SSO token is held in `pendingSocialSession`; the caller must show the
   * consent UI and finish with `useSocialLoginConsent`.
   */
  onRequireConsent?: () => void
}

export function useSocialLogin(payload: SocialLoginCallbacks) {
  const { setIsLoading, onLoggedIn, onRequireConsent } = payload
  const { user } = useStores()
  const { notifyTx, notifyApiError } = useToast()
  const { logoutAllServices } = useSocialLogout()
  const { finalizeSocialLogin } = useFinalizeSocialLogin(onLoggedIn)

  // Google
  const googleLogin = async () => {
    try {
      GoogleSignin.configure({
        webClientId: Config.GOOGLE_CLIENT_ID,
      })
      await GoogleSignin.signIn()
      const tokens = await GoogleSignin.getTokens()
      await handleSocialLogin({
        provider: "google",
        token: tokens.accessToken,
      })
    } catch (e: any) {
      setIsLoading(false)
      Logger.debug("googleLogin: " + e)
      switch (e.code) {
        case statusCodes.SIGN_IN_CANCELLED:
          break
        case statusCodes.PLAY_SERVICES_NOT_AVAILABLE:
          notifyTx("error", "error:social_login.google.play_service_not_available")
          break
        default:
          notifyTx("error", "error:could_not_complete")
      }
    }
  }

  const getFacebookToken = async () => {
    if (Platform.OS === "ios") {
      const res = await AuthenticationToken.getAuthenticationTokenIOS()
      return res?.authenticationToken || null
    }
    if (Platform.OS === "android") {
      const res = await AccessToken.getCurrentAccessToken()
      return res?.accessToken || null
    }

    return null
  }

  // Facebook
  const facebookLogin = async () => {
    setIsLoading(true)
    try {
      await LoginManager.logInWithPermissions(["email"])
      const token = await getFacebookToken()
      if (!token) {
        setIsLoading(false)
        return
      }
      await handleSocialLogin({
        provider: "facebook",
        token: token,
      })
    } catch (e) {
      setIsLoading(false)
      Logger.debug("facebookLogin: " + e)
      notifyTx("error", "error:could_not_complete")
    }
  }

  // Apple
  const appleLogin = async () => {
    setIsLoading(true)
    try {
      const appleAuthRequestResponse = await appleAuth.performRequest({
        requestedOperation: appleAuth.Operation.LOGIN,
        requestedScopes: [appleAuth.Scope.EMAIL],
      })
      await handleSocialLogin({
        provider: "apple",
        token: appleAuthRequestResponse.identityToken ?? "",
      })
    } catch (e: any) {
      setIsLoading(false)
      Logger.debug("appleLogin: " + e)
      switch (e.code) {
        case "1001":
          break
        case "1000":
          notifyTx("error", "error:social_login.apple.could_not_complete")
          break
        default:
          notifyTx("error", "error:could_not_complete")
      }
    }
  }

  // ------------------ PRIVATE METHODS ---------------------

  const handleSocialLogin = async (payload: {
    provider: string
    token?: string
    code?: string
    redirectUri?: string
  }) => {
    const { provider, token, code } = payload

    setIsLoading(true)
    try {
      const loginRes = await user.socialLogin({
        provider,
        access_token: token,
        code,
        redirect_uri: payload.redirectUri,
        scope: "pwdmanager",
        utm_source: await getCookies("utm_source"),
        // Terms are agreed explicitly via PUT /v3/sso/me/term
        agree_terms: false,
        keep_me_updated: false,
      })

      if (loginRes.kind !== "ok") {
        notifyApiError(loginRes)
        await logoutAllServices()
        return
      }

      const session: PendingSocialSession = {
        ssoToken: loginRes.data.token,
        exchangeToken: loginRes.data.tmp_token || loginRes.data.token,
        isFirst: loginRes.data.is_first ?? false,
      }

      // Missing `is_activated` => treat as activated
      if (loginRes.data.is_activated === false) {
        if (!onRequireConsent) {
          notifyTx("error", "error:could_not_complete")
          await logoutAllServices()
          return
        }
        // Do NOT exchange token / set logged in before the user agrees
        pendingSocialSession.set(session)
        onRequireConsent()
        return
      }

      await finalizeSocialLogin(session)
    } finally {
      setIsLoading(false)
    }
  }

  return {
    googleLogin,
    facebookLogin,
    appleLogin,
    handleSocialLogin,
  }
}

/**
 * Exchange the SSO token for the PM access token, store it and continue the
 * normal logged-in flow. Only call once the account is activated.
 */
const useFinalizeSocialLogin = (onLoggedIn: (newUser: boolean, token: string) => void) => {
  const { user } = useStores()
  const { setApiTokens } = useHelper()
  const { notifyTx, notifyApiError } = useToast()
  const { logoutAllServices } = useSocialLogout()

  const finalizeSocialLogin = async (session: PendingSocialSession) => {
    const res = await user.getPMToken(session.exchangeToken)

    if (res.kind !== "ok") {
      if (res.kind === "bad-data" && res.data?.code === "1011") {
        notifyTx("error", "error:social_login.cannot_get_email")
      } else {
        notifyApiError(res)
      }
      await logoutAllServices()
      return false
    }

    if (session.isFirst) {
      logRegisterSuccessEvent().catch((e) => Logger.error("logRegisterSuccessEvent", e))
    }
    setApiTokens(res.data?.access_token)
    onLoggedIn(session.isFirst, session.ssoToken)
    return true
  }

  return { finalizeSocialLogin }
}

export type SocialConsentResult =
  /** Terms accepted and login finished */
  | "done"
  /** /sso/me/term failed: keep the consent UI open so the user can retry */
  | "retry"
  /** Session is gone or the login could not be finished: close the consent UI */
  | "aborted"

/**
 * Finish (or cancel) a social login that is waiting for Terms of Service consent.
 */
export const useSocialLoginConsent = (onLoggedIn: (newUser: boolean, token: string) => void) => {
  const { user } = useStores()
  const { notifyTx, notifyApiError } = useToast()
  const { logoutAllServices } = useSocialLogout()
  const { finalizeSocialLogin } = useFinalizeSocialLogin(onLoggedIn)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const accept = async (params: {
    agreeTerms: boolean
    keepMeUpdated: boolean
  }): Promise<SocialConsentResult> => {
    if (!params.agreeTerms) {
      return "retry"
    }
    const session = pendingSocialSession.get()
    if (!session) {
      notifyTx("error", "error:could_not_complete")
      await logoutAllServices()
      return "aborted"
    }

    setIsSubmitting(true)
    try {
      const res = await user.agreeTerms(session.ssoToken, {
        agree_terms: params.agreeTerms,
        keep_me_updated: params.keepMeUpdated,
      })
      if (res.kind !== "ok") {
        notifyApiError(res)
        return "retry"
      }

      pendingSocialSession.clear()
      const ok = await finalizeSocialLogin(session)
      return ok ? "done" : "aborted"
    } finally {
      setIsSubmitting(false)
    }
  }

  /** Drop the pending token and sign out of the provider so the account picker shows next time */
  const cancel = useCallback(async () => {
    pendingSocialSession.clear()
    await logoutAllServices()
  }, [logoutAllServices])

  return {
    isSubmitting,
    accept,
    cancel,
  }
}

const logoutGoogle = async () => {
  try {
    GoogleSignin.configure({
      webClientId: Config.GOOGLE_CLIENT_ID,
    })
    const isSignedIn = GoogleSignin.hasPreviousSignIn()
    if (isSignedIn) {
      await GoogleSignin.signOut()
    }
  } catch (e) {
    Logger.error("Log out Google: " + e)
  }
}

const logoutFacebook = async () => {
  try {
    if (await AccessToken.getCurrentAccessToken()) {
      LoginManager.logOut()
    }
  } catch (e) {
    Logger.error("Log out Facebook: " + e)
  }
}

export const useSocialLogout = () => {
  // Log out all service
  const logoutAllServices = useCallback(async () => {
    await Promise.all([logoutGoogle(), logoutFacebook()])
  }, [])

  return { logoutAllServices }
}

/** Whether a social login is waiting for Terms of Service consent (token itself stays private) */
export const hasPendingSocialConsent = () => !!pendingSocialSession.get()
