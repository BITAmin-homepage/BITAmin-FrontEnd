"use client"

import { API_ENDPOINTS } from "./api"

/**
 * 로그인이 필요한 요청용 fetch.
 * - access 토큰을 Authorization 헤더에 붙인다.
 * - 401(access 만료 등)이면 refresh 쿠키로 토큰을 재발급받아 1번만 다시 요청한다.
 * - 재발급은 동시에 여러 요청이 401을 받아도 1번만 호출한다(single-flight).
 *   여러 탭이 동시에 재발급하면 서버가 refresh 재사용으로 보고 로그아웃시키므로,
 *   다른 탭이 먼저 받은 새 토큰이 있으면 그것을 쓴다.
 */

export const TOKEN_KEY = "auth_token"
const USER_KEY = "user_data"
const CHANNEL = "bitamin-auth"

export function getAccessToken(): string | null {
  if (typeof window === "undefined") return null
  return localStorage.getItem(TOKEN_KEY)
}

export function bearer(token: string | null = getAccessToken()): string {
  return token ? `Bearer ${token}` : ""
}

let channel: BroadcastChannel | null = null
function getChannel(): BroadcastChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return null
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL)
  }
  return channel
}

function setAccessToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token)
  getChannel()?.postMessage({ type: "token", token })
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
  getChannel()?.postMessage({ type: "logout" })
}

function redirectToLogin() {
  clearSession()
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    alert("로그인이 만료되었습니다. 다시 로그인해 주세요.")
    window.location.href = "/login"
  }
}

/** 다른 탭이 재발급을 끝내면 새 토큰을 알려 준다(최대 waitMs). */
function waitForOtherTab(previous: string | null, waitMs = 1500): Promise<string | null> {
  return new Promise((resolve) => {
    const ch = getChannel()
    const finish = (token: string | null) => {
      clearTimeout(timer)
      ch?.removeEventListener("message", onMessage)
      resolve(token)
    }
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === "token" && e.data.token && e.data.token !== previous) finish(e.data.token)
    }
    const timer = setTimeout(() => {
      const current = getAccessToken()
      finish(current && current !== previous ? current : null)
    }, waitMs)
    ch?.addEventListener("message", onMessage)
  })
}

/** 재발급 서버 일시 장애(5xx). 로그아웃시키지 않고 그 응답을 그대로 돌려준다. */
class ReissueUnavailable extends Error {
  constructor(readonly response: Response) {
    super("reissue unavailable")
  }
}

let reissuing: Promise<string | null> | null = null

async function doReissue(failedToken: string | null): Promise<string | null> {
  // 다른 탭이 이미 새 토큰을 받아 두었으면 재발급하지 않는다.
  const current = getAccessToken()
  if (current && current !== failedToken) return current

  try {
    const res = await fetch(API_ENDPOINTS.AUTH.REISSUE, {
      method: "POST",
      credentials: "include",
    })
    if (res.status >= 500) throw new ReissueUnavailable(res)
    const json = await res.json().catch(() => null)
    const token: string | undefined = json?.data?.accessToken
    if (res.ok && json?.success && token) {
      setAccessToken(token)
      return token
    }
  } catch (e) {
    if (e instanceof ReissueUnavailable) throw e
    // 네트워크 오류는 아래에서 다른 탭 결과를 기다려 본다.
  }
  // 같은 순간 다른 탭이 재발급에 성공했을 수 있다(이 탭의 refresh는 이미 교체됨).
  return waitForOtherTab(failedToken)
}

/** 진행 중인 재발급이 있으면 그 결과를 같이 기다린다. 실패하면 null. */
export function reissueOnce(failedToken: string | null = getAccessToken()): Promise<string | null> {
  if (!reissuing) {
    reissuing = doReissue(failedToken).finally(() => {
      reissuing = null
    })
  }
  return reissuing
}

function withAuth(init: RequestInit, token: string | null): RequestInit {
  const headers = new Headers(init.headers)
  if (token) headers.set("Authorization", `Bearer ${token}`)
  else headers.delete("Authorization")
  return { ...init, headers }
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const token = getAccessToken()
  const res = await fetch(input, withAuth(init, token))
  if (res.status !== 401 || !token) return res

  let newToken: string | null
  try {
    newToken = await reissueOnce(token)
  } catch (e) {
    // 서버 일시 장애: 로그인은 유지하고 503 응답(메시지·오류번호 포함)을 화면에 넘긴다
    if (e instanceof ReissueUnavailable) return e.response
    throw e
  }
  if (!newToken) {
    redirectToLogin()
    return res
  }
  return fetch(input, withAuth(init, newToken))
}

/** 401을 받은 뒤 재발급할지 판단해야 하는 곳(XHR 등)에서 쓴다. 실패하면 로그인 화면으로 보낸다. */
export async function reissueOrLogout(failedToken: string | null): Promise<string | null> {
  let newToken: string | null
  try {
    newToken = await reissueOnce(failedToken)
  } catch (e) {
    if (e instanceof ReissueUnavailable) return null // 일시 장애: 로그아웃하지 않음
    throw e
  }
  if (!newToken) redirectToLogin()
  return newToken
}
