# 미리 (MIRI)

미리는 원서 한 페이지를 촬영해 본문을 추출하고, 사용자가 선택한 난이도와 개수에 맞춰 문맥 단어장을 만드는 앱입니다. 페이지 요약을 읽고, 선택한 책에 질문해 답변의 근거가 된 페이지와 문단을 확인할 수 있습니다.

## 주요 기능

- 촬영과 자르기, OCR 본문 확인, 문맥 단어장 생성·저장, 페이지 요약
- 영어·한국어·일본어 지원. 원문 언어와 뜻풀이 언어를 각각 설정
- 책별 페이지 관리와 본문 버전 관리, 선택한 책에 대한 근거 기반 질의응답
- 저장한 단어를 활용한 추천·복습·퀴즈와 퀴즈 이력 조회

## 구성과 담당

| 경로 | 기술과 역할 | 담당 |
| --- | --- | --- |
| `frontend/` | React Native, Expo, TypeScript. 촬영·결과·학습 화면 | 나모위츠 일라이아스 |
| `backend/` | FastAPI. 인증, 분석 작업, AI 연동, 저장 및 학습 API | 이상민 |
| `database/` | Supabase PostgreSQL, RLS, RPC, pgvector. 사용자 데이터와 책 검색 | 비에리 |
| `ai/` | Azure Vision OCR 정제, 단어장·의미 검증·요약·RAG 모듈 | 서용준 (팀장) |

로컬 통합에서는 Ollama의 `qwen3.5:4b`를 생성 모델로 설정하고, 책 검색에는 `qwen3-embedding:0.6b`의 1024차원 임베딩을 사용합니다. FastAPI의 생성 경로는 `LLM_PROVIDER`로 선택합니다. [기술 결정 기록](docs/DECISIONS.md)

## 빠르게 시작하기

팀 통합 브랜치는 `FIN-2`입니다. 저장소에 접근 권한이 있는 GitHub 계정으로 인증합니다.

```bash
git clone --branch FIN-2 https://github.com/TEAM-miri/miri.git
cd miri/frontend
npm ci
cp .env.example .env
npx expo start
```

위 명령은 새로 받은 저장소에서 시작하는 예시입니다. 이미 `.env`가 있다면 기존 설정을 사용합니다. PowerShell에서는 `Copy-Item .env.example .env`로 복사할 수 있습니다. 예제 설정의 `EXPO_PUBLIC_USE_MOCK=true`로 화면을 확인합니다. 지원 Node.js 버전과 기기 연결 방법은 프론트엔드 안내를 따릅니다. [프론트엔드 안내](frontend/README.md)

실제 연결은 Azure OCR·모델·Supabase 설정, DB 마이그레이션, 앱 기능 플래그가 필요합니다. AI 실행 파일을 다시 추가한 뒤, 외부 서비스 연결 없이 백엔드의 상태 확인 API와 영어·한국어·일본어 단어장 예제의 입력 검증을 확인했습니다. 실제 외부 서비스 연동은 해당 환경에서 별도로 확인합니다. [통합 실행 및 검증](docs/INTEGRATION.md) · [AI 실행 파일 반영 내역](https://github.com/TEAM-miri/miri/commit/ebb803d4216fcbccb5de152b842b7e43586a14a1)

## 문서

[기능 범위](docs/SCOPE.md) · [API 인터페이스](docs/INTERFACES.md) · [DB RPC](database/RPC.md) · [테스트 안내](tests/README.md) · [협업과 PR 제출](CONTRIBUTING.md)
