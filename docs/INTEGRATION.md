# FIN-2 실행과 통합 확인

`FIN-2`에는 Expo 앱, FastAPI, Supabase 마이그레이션과 `ai/` 실행 모듈이 있습니다. AI 실행 파일을 다시 추가한 뒤, 외부 서비스 호출 없이 `GET /health`가 HTTP 200을 반환하고 영어·한국어·일본어 단어장 예제가 입력 검증을 통과하는 것을 확인했습니다. 실제 Azure OCR·Ollama·Supabase 연동은 아래 환경에서 확인합니다.

## 프론트엔드 Mock 실행

```bash
cd frontend
npm ci
cp .env.example .env
npx expo start
```

`.env`는 처음에만 만들며, Mock 실행에는 `EXPO_PUBLIC_USE_MOCK=true`를 사용합니다. 설치 요건과 휴대폰 연결은 [프론트엔드 안내](../frontend/README.md)를 참고합니다.

## 실제 서버 연결

1. 저장소 루트에 Python 가상환경을 준비하고 `python -m pip install -r backend/requirements-dev.txt`를 실행합니다.
2. 루트 `.env`에 Azure OCR, Supabase URL·publishable 키와 사용할 LLM 설정을 입력합니다. 로컬 생성은 `LLM_PROVIDER=ollama`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`을 설정합니다. RAG는 임베딩 모델도 준비해야 합니다. 퀴즈 생성용 Supabase secret 또는 service_role 키는 서버에서만 설정합니다.
3. 테스트 Supabase 프로젝트에서 익명 로그인을 활성화하고 마이그레이션을 순서대로 적용합니다. 책·검색·작업·퀴즈·질문 이력은 2026-11-22와 11-24의 v2 마이그레이션을 사용합니다.
4. 루트에서 `python -m uvicorn backend.main:app --host 0.0.0.0 --port 8000`을 실행합니다. 작업 API를 검증할 때는 서버 프로세스 한 개를 사용합니다.
5. 프론트엔드 `.env`에서 `EXPO_PUBLIC_USE_MOCK=false`, 서버 주소, 같은 Supabase 프로젝트의 URL과 publishable 키를 설정합니다. 실기기의 서버 주소에는 개발 PC의 LAN IP를 씁니다. 책 기능은 `EXPO_PUBLIC_API_V1=true`, 작업·학습·퀴즈는 필요한 플래그를 추가로 켭니다. 환경변수를 변경한 뒤 Expo를 재시작합니다.

[백엔드 환경 설정](../backend/README.md) · [로컬 LLM](../backend/LOCAL_LLM.md) · [DB 마이그레이션과 테스트](../database/README.md) · [프론트 환경변수](../frontend/.env.example)

## 확인할 시나리오

| 흐름 | 확인할 결과 |
| --- | --- |
| 촬영 → OCR → 단어장·요약 | 영어·한국어·일본어 사진으로 각각 확인. 자른 영역의 본문만 사용하고, 단어 수 상한과 검토 안내가 표시됨 |
| 책·페이지 → 본문 수정 | 수정 본문이 새 버전으로 저장되고, 책 질문의 검색에 최신 버전만 사용됨 |
| 책에 질문 | 근거가 있는 질문에는 출처와 답변이 표시되고, 근거가 부족한 질문은 그 상태가 표시됨 |
| 비동기 분석 | 제출 후 진행 상태를 조회하고, 같은 요청 ID로 중복 작업을 만들지 않음 |
| 퀴즈·복습 | 제출 결과와 복습 이력 조회. 같은 제출 ID의 재전송이 이력을 두 번 반영하지 않음 |

자동 검증은 루트에서 `python -m pytest -q`, `frontend/`에서 `npm test`, `npm run typecheck`, `npm run lint`를 사용합니다. DB 검증 및 이전 테스트 기록은 [테스트 안내](../tests/README.md)와 [DB 테스트 기록](../database/tests/rpc_test_result.md)을 참고합니다. 이 문서 갱신에서는 실제 연결이나 테스트를 재실행하지 않았습니다.
