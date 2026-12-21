import { type NextRequest, NextResponse } from "next/server"

// PPT 슬라이드 미리보기 API
export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const projectId = params.id
    
    const backendUrl = process.env.BACKEND_URL || "https://api.bitamin.ai.kr"
    const apiUrl = `${backendUrl}/api/project/${projectId}/ppt/preview`
    
    const response = await fetch(apiUrl, {
      method: "GET",
      headers: {
        "Content-Type": "application/json",
        // 테스트 토큰 하드코딩 대신 요청한 사용자의 토큰을 그대로 전달
        "Authorization": request.headers.get("authorization") || "",
      },
    })

    const result = await response.json()

    if (response.ok && result.success) {
      return NextResponse.json({
        success: true,
        data: result.data,
        message: "PPT 미리보기 정보를 성공적으로 조회했습니다."
      })
    } else {
      return NextResponse.json(
        {
          success: false,
          error: result.message || "Failed to fetch PPT preview",
        },
        { status: response.status },
      )
    }
  } catch (error) {
    return NextResponse.json({ success: false, error: "서버 오류가 발생했습니다." }, { status: 500 })
  }
}
