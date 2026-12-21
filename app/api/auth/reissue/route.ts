import { NextRequest, NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/** 로컬 개발용 재발급 프록시. 운영에서는 브라우저가 api.bitamin.ai.kr로 직접 호출한다. */
export async function POST(request: NextRequest) {
  try {
    const response = await fetch(`${process.env.BACKEND_URL || "https://api.bitamin.ai.kr"}/api/auth/reissue`, {
      method: 'POST',
      headers: { cookie: request.headers.get('cookie') || '' },
      cache: 'no-store',
    })
    const data = await response.json().catch(() => ({ success: false, message: '재발급 응답을 읽지 못했습니다.' }))
    const res = NextResponse.json(data, { status: response.status })
    const setCookie = response.headers.get('set-cookie')
    if (setCookie) res.headers.set('set-cookie', setCookie)
    return res
  } catch (error) {
    return NextResponse.json({ success: false, message: '서버 오류가 발생했습니다.' }, { status: 502 })
  }
}
