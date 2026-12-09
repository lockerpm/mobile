import CookieManager from "@react-native-cookies/cookies"
import {
  getAnalytics,
  logEvent,
  logScreenView,
  setAnalyticsCollectionEnabled,
} from "@react-native-firebase/analytics"
import moment from "moment"
import DeviceInfo from "react-native-device-info"

import { Logger } from "../logger"
import { getUrlParameterByName } from "../utils"

const WHITELIST_HOSTS = ["https://locker.io", "https://id.locker.io", "https://staging.locker.io"]
const COOKIES_URL = "https://locker.io"
const TAGS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]

export enum AnalyticEvents {
  REGISTER_SUCCESS = "register_success",
  CREATE_MASTER_PW = "create_master_pw",
  ENTER_MASTER_PW = "enter_master_pw",
  COPY_OTP = "copy_otp",
  ADD_OTP = "add_otp",
  CREATE_PRIVATE_EMAIL = "create_private_email",
  BLOCK_PRIVATE_EMAIL = "block_private_email",
  CREATE_ITEMS = "create_items",
  SHARE_ITENS = "share_items",
  GENERATE_PASSWORD = "generate_password",
  PASSWORD_HEALTH = "password_health",
  DATA_BREACH_SCANNER = "data_breach_scanner",
  SCAM_REPORT = "scam_report",
  SCAM_LOOKUP = "scam_lookup",
  SCAM_DELETE_REPORT = "scam_delete_report",
  SCAM_ENABLE_CALLERID = "scam_enable_callerid",
}

/** Email domains (suffixes) of internal/test accounts excluded from GA. */
const EXCLUDED_EMAIL_SUFFIXES = ["@cystack.net"]

/**
 * True when the email belongs to an internal/test account whose activity
 * should not be sent to analytics. Comparison is case-insensitive.
 */
export const isAnalyticsExcludedEmail = (email: string | null | undefined): boolean => {
  const normalized = email?.trim().toLowerCase() ?? ""
  if (!normalized) {
    return false
  }
  return EXCLUDED_EMAIL_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
}

/** Email of the signed-in user (`user.email` in the root store), kept in sync by `syncAnalyticsCollection`. */
let currentUserEmail = ""

/**
 * Internal/test accounts never send data to GA. `email` covers flows where the
 * account is not in the store yet (e.g. right after registering).
 */
const isTrackingDisabled = (email?: string | null) =>
  isAnalyticsExcludedEmail(currentUserEmail) || isAnalyticsExcludedEmail(email)

/**
 * Turns all GA collection (custom and automatic events such as session_start,
 * user_engagement) off for internal/test accounts and back on for everyone else.
 * The SDK persists this flag across launches, so it must be re-synced whenever
 * the signed-in email changes, including logout.
 */
export const syncAnalyticsCollection = async (email: string | null | undefined) => {
  currentUserEmail = email ?? ""
  try {
    await setAnalyticsCollectionEnabled(getAnalytics(), !isAnalyticsExcludedEmail(email))
  } catch (e) {
    Logger.error(`analytics.setAnalyticsCollectionEnabled failed: ${e}`)
  }
}

export const setCookiesFromUrl = (url: string) => {
  if (!url || !WHITELIST_HOSTS.some((host) => url.startsWith(host))) {
    return
  }
  const values = new Array<string>(TAGS.length)
  let hasChange = false
  TAGS.forEach((t, index) => {
    const val = getUrlParameterByName(t, url)
    if (val && val.trim()) {
      hasChange = true
      values[index] = val
    }
  })
  if (hasChange) {
    Logger.debug(`Set cookies: ${JSON.stringify(values)}`)
    const now = moment()
    now.add(30, "days")
    TAGS.forEach((t, index) => {
      CookieManager.set(COOKIES_URL, {
        name: t,
        value: values[index],
        expires: now.toISOString(true),
      })
    })
  }
}

export const getUtmCookies = async () => {
  const cookies = await CookieManager.get(COOKIES_URL)
  const res = {}
  Object.keys(cookies).forEach((k) => {
    if (TAGS.includes(k)) {
      res[k] = cookies[k].value
    }
  })
  return res
}

export const getCookies = async (name: string) => {
  const cookies = await getUtmCookies()
  return cookies[name]
}

export const logRegisterSuccessEvent = async (email?: string) => {
  if (isTrackingDisabled(email)) {
    return
  }
  const cookies = await getUtmCookies()
  const device_identifier = await DeviceInfo.getUniqueId()
  const analytics = getAnalytics()
  await logEvent(analytics, AnalyticEvents.REGISTER_SUCCESS, {
    ...cookies,
    device_identifier,
  })
}

// Create master pw
export const logCreateMasterPwEvent = async () => {
  if (isTrackingDisabled()) {
    return
  }
  const cookies = await getUtmCookies()
  const device_identifier = await DeviceInfo.getUniqueId()
  const analytics = getAnalytics()
  await logEvent(analytics, AnalyticEvents.CREATE_MASTER_PW, {
    ...cookies,
    device_identifier,
  })
}

export const trackScreenView = (screenName: string) => {
  if (__DEV__ || isTrackingDisabled()) {
    return
  }
  const analytics = getAnalytics()
  logScreenView(analytics, {
    screen_name: screenName,
    screen_class: screenName,
  })
}

export const logFirebaseEvent = async (event: AnalyticEvents, email: string) => {
  if (isTrackingDisabled(email)) {
    return
  }
  const device_identifier = await DeviceInfo.getUniqueId()
  const analytics = getAnalytics()
  await logEvent(analytics, event, {
    device_identifier,
    email,
  })
}
