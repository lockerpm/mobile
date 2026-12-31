import { ApiResponse } from "apisauce"

export type GeneralApiProblem =
  /**
   * Times up.
   */
  | { kind: "timeout"; temporary: true }
  /**
   * Cannot connect to the server for some reason.
   */
  | { kind: "cannot-connect"; temporary: true }
  /**
   * Cannot connect to the server due to network error.
   */
  | { kind: "network-error"; temporary: true }
  /**
   * The server experienced a problem. Any 5xx error.
   */
  | { kind: "server" }
  /**
   * We're not allowed because we haven't identified ourself. This is 401.
   */
  | { kind: "unauthorized"; data?: any }
  /**
   * We don't have access to perform that request. This is 403.
   */
  | { kind: "forbidden" }
  /**
   * Unable to find that resource.  This is a 404.
   */
  | { kind: "not-found" }
  /**
   * All other 4xx series errors. `code` is the server's error code, if it sent one.
   */
  | { kind: "rejected"; status?: number; code?: string }
  /**
   * Not sent by the server: someone else edited a shared item, so the user's edit was not saved.
   */
  | { kind: "item-changed" }
  /**
   * Something truly unexpected happened. Most likely can try again. This is a catch all.
   */
  | { kind: "unknown"; temporary: true }
  /**
   * The data we received is not in the expected format.
   */
  | { kind: "bad-data"; data?: any }
  /**
   * The request was throttled (HTTP 429).
   */
  | { kind: "too-many-requests" }

/**
 * Attempts to get a common cause of problems from an api response.
 *
 * @param response The api response.
 */
export function getGeneralApiProblem(response: ApiResponse<any>): GeneralApiProblem | null {
  switch (response.problem) {
    case "CONNECTION_ERROR":
      return { kind: "cannot-connect", temporary: true }
    case "NETWORK_ERROR":
      return { kind: "network-error", temporary: true }
    case "TIMEOUT_ERROR":
      return { kind: "timeout", temporary: true }
    case "SERVER_ERROR":
      return { kind: "server" }
    case "UNKNOWN_ERROR":
      return { kind: "unknown", temporary: true }
    case "CLIENT_ERROR":
      switch (response.status) {
        case 400:
          return { kind: "bad-data", data: response.data }
        case 401:
          return { kind: "unauthorized", data: response.data }
        case 403:
          return { kind: "forbidden" }
        case 404:
          return { kind: "not-found" }
        case 429:
          return { kind: "too-many-requests" }
        default:
          return {
            kind: "rejected",
            status: response.status ?? undefined,
            code: response.data?.code,
          }
      }
    case "CANCEL_ERROR":
      return null
  }

  return null
}
