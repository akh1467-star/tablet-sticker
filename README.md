# 태블릿 스티커 자동 입력

학생용 태블릿 뒷면 사진에서 이름, MDM번호(기기 번호 6자리), 기기관리번호를 읽어
반납 시트에 붙여넣을 값을 만들어 주는 작은 사이트예요.

## Render 환경 변수
- `OPENAI_API_KEY`: OpenAI(GPT) API 키. Claude를 쓰려면 대신 `ANTHROPIC_API_KEY` (둘 중 하나 필수)
- `ACCESS_CODE`: 선생님들이 입력할 비밀번호 (필수)
- `MODEL`: 판독에 쓸 모델 (선택, 기본값 OpenAI `gpt-6.1-terra` / Claude `claude-sonnet-5-5`)

사진은 판독 요청에만 쓰고 서버에 저장하지 않아요.
