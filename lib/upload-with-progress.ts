import { authFetch, bearer, getAccessToken, reissueOrLogout } from "./auth-fetch"

/**
 * FormData POST with XMLHttpRequest so upload progress can be tracked.
 * Do not set Content-Type — the browser sets multipart boundaries.
 */
export function uploadFormDataWithProgress(
  url: string,
  formData: FormData,
  headers: { Authorization?: string },
  onProgress: (percent: number) => void,
  /** 클라이언트에서 multipart 전송이 끝난 뒤, 서버 응답 전 (압축·S3 등) 구간 */
  onAwaitingServerResponse?: () => void
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("POST", url)
    if (headers.Authorization) {
      xhr.setRequestHeader("Authorization", headers.Authorization)
    }

    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && e.total > 0) {
        const pct = Math.min(100, Math.round((e.loaded / e.total) * 100))
        onProgress(pct)
      }
    })

    xhr.upload.addEventListener("load", () => {
      onAwaitingServerResponse?.()
    })

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(xhr.responseText ?? "")
      } else {
        let msg = `HTTP ${xhr.status}`
        try {
          const j = JSON.parse(xhr.responseText)
          msg = j.message || j.error || msg
        } catch {
          if (xhr.responseText) {
            msg = xhr.responseText.slice(0, 240)
          }
        }
        reject(Object.assign(new Error(msg), { status: xhr.status }))
      }
    }

    xhr.onerror = () => reject(new Error("네트워크 오류가 발생했습니다."))
    xhr.send(formData)
  })
}

/** PUT a file with XMLHttpRequest so upload progress can be tracked. */
function putFileWithProgress(
  url: string,
  file: File,
  headers: Record<string, string>,
  onProgress: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open("PUT", url)
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v))
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && e.total > 0) {
        onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)))
      }
    })
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`S3 업로드 실패 HTTP ${xhr.status}`))
    xhr.onerror = () => reject(new Error("S3 업로드 중 네트워크 오류가 발생했습니다."))
    xhr.send(file)
  })
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  // 토큰은 authFetch가 붙이고, 만료(401)면 재발급 후 다시 보낸다
  const res = await authFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json?.success) {
    throw new Error(json?.message || `HTTP ${res.status}`)
  }
  return json.data as T
}

type UploadUrlResponse = {
  uploadUrl: string
  key: string
  fileUrl: string
  headers: Record<string, string>
}

export type ProjectFileUpload = {
  backendUrl: string
  /** @deprecated 토큰은 저장된 값을 자동으로 쓴다(만료 시 재발급). 넘겨도 무시된다. */
  authorization?: string
  file: File
  /** 백엔드 업로드 API와 같은 값: "thumbnail", "ppt", "pdf" */
  type: string
  projectId: string | number
  onProgress: (percent: number) => void
  onAwaitingServerResponse?: () => void
}

/**
 * 브라우저 → S3 직접 업로드. 파일이 서버를 거치지 않아 빠르고, 큰 PDF 압축은 서버가 뒤에서 처리한다.
 * 1) upload-url로 서명된 주소 받기 2) S3에 PUT 3) upload-complete로 프로젝트에 연결
 */
async function uploadDirectToS3(o: ProjectFileUpload): Promise<string> {
  const contentType = o.file.type || "application/octet-stream"
  const issued = await postJson<UploadUrlResponse>(`${o.backendUrl}/api/project/upload-url`, {
    projectId: Number(o.projectId),
    type: o.type,
    fileName: o.file.name,
    contentType,
    size: o.file.size,
  })
  await putFileWithProgress(issued.uploadUrl, o.file, issued.headers, o.onProgress)
  o.onAwaitingServerResponse?.()
  return postJson<string>(`${o.backendUrl}/api/project/upload-complete`, {
    projectId: Number(o.projectId),
    type: o.type,
    key: issued.key,
  })
}

/**
 * 프로젝트 썸네일·발표 파일 업로드.
 * 직접 업로드가 실패하면(예: S3 CORS 미설정) 기존 서버 경유 업로드로 다시 시도한다.
 */
export async function uploadProjectFile(o: ProjectFileUpload): Promise<string> {
  try {
    return await uploadDirectToS3(o)
  } catch (directError) {
    console.warn("S3 직접 업로드 실패, 서버 경유 업로드로 재시도합니다.", directError)
    const formData = new FormData()
    formData.append("file", o.file)
    formData.append("type", o.type)
    formData.append("projectId", String(o.projectId))
    const send = (token: string | null) => {
      o.onProgress(0)
      return uploadFormDataWithProgress(
        `${o.backendUrl}/api/project/upload`,
        formData,
        { Authorization: bearer(token) },
        o.onProgress,
        o.onAwaitingServerResponse
      )
    }
    const token = getAccessToken()
    try {
      return await send(token)
    } catch (e) {
      if ((e as { status?: number }).status !== 401) throw e
      const newToken = await reissueOrLogout(token)
      if (!newToken) throw e
      return send(newToken)
    }
  }
}
