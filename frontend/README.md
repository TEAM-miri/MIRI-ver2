# 프론트엔드

담당: **나모위츠 일라이아스**

사용자 화면과 프론트엔드 구현을 담당합니다. 책 페이지를 촬영하면 단어장과 요약을 만들고,
책별로 모아 질문·추천·복습·퀴즈로 이어지는 흐름을 제공합니다.
화면 구성, 입력·응답 형식, 진행 중 표시와 오류 안내는 백엔드 담당자와 합의합니다.

React Native + Expo (Expo SDK 58, Expo Router, TypeScript)를 사용합니다.
결정 배경은 [기술 결정 기록](../docs/DECISIONS.md)을 참고합니다.

## 설치와 실행

필요한 것: Node.js 22(22.13 이상) 또는 24(24.3 이상) (연동 테스트는 Node.js 24 사용), 휴대폰의 **Expo Go** 앱(최신 버전, SDK 58 지원).

```bash
cd frontend
npm ci                  # 코드를 새로 받은 뒤에도 다시 실행
cp .env.example .env    # 처음 한 번만. 값은 아래 '환경변수' 참고
npx expo start
```

터미널에 QR 코드가 나타나면

- **Android**: Expo Go 앱에서 QR 코드를 스캔합니다.
- **iPhone**: 기본 카메라 앱으로 QR 코드를 스캔합니다.

컴퓨터와 휴대폰이 **같은 Wi-Fi**에 연결되어 있어야 합니다.
연결이 안 되면 `npx expo start --tunnel`을 사용합니다. 브라우저에서는 `npx expo start --web`으로 확인할 수 있습니다.

## 기능

| 기능 | 화면 | 실제 서버에서 |
| --- | --- | --- |
| 학습 설정 (FE-01) | `preferences.tsx` | `profiles`에 저장 |
| 촬영 → 자르기 → 책·쪽 선택 → 분석 (FE-02) | `crop`, `capture`, `settings`, `analyzing` | v1을 끄면 책 선택 없이 진행 |
| 결과, 원문 확인·수정 (FE-03) | `results`, `review`, `pages/[pageId]` | 고친 본문으로 단어 다시 만들기는 백엔드 API 없음 |
| 책에 질문하기 (FE-04) | `books/[bookId]/ask` | 근거가 있는 답은 서버에 저장, 최근 50개 표시 |
| 학습: 추천 단어·오늘의 복습 (FE-05) | `study/` | `EXPO_PUBLIC_LEARNING` 필요 |
| 퀴즈, 지난 퀴즈 (FE-06) | `quiz/` | `EXPO_PUBLIC_QUIZ` 필요 |
| 내 책: 책·쪽 관리와 삭제 (FE-07) | `books/` | v1 필요 |
| 내 단어장 | `saved/` | v1 없이도 사용 |

모든 기능은 Mock 모드에서 동작합니다. **v1 기능은 아직 실제 백엔드·DB와 함께 시험하지 않았습니다.**

### 주요 동작

- **자르기**: 앱에서 잘라낸 최종 JPEG만 업로드합니다. 손대지 않으면 사진 전체를 사용합니다.
- **책·쪽**은 업로드 전에 선택합니다. 책에 넣은 페이지는 저장할 때 본문 확인 단계가 없고, 원문 확인·수정은 선택 사항입니다. 고친 본문은 새 페이지 버전으로 저장됩니다.
- **질문**: 출처가 있는 답만 표시합니다. 출처를 누르면 원문 페이지에서 해당 문단을 강조합니다.
- **추천·퀴즈**는 책 한 권을 기준으로 합니다. 백엔드가 요구하는 단어장의 생성 설정(모델·프롬프트 버전·난이도·개수·뜻 언어)은 그 책의 **최신 본문으로 저장한 가장 최근 단어장**에서 읽습니다(`get_vocab_list_settings`). 본문을 고친 뒤 단어장을 다시 저장하지 않은 쪽은 제외됩니다.
- **퀴즈 제출**: 전체를 한 번에 제출하고, 재전송할 때 같은 `submission_id`를 사용합니다. 응답을 받지 못하면 저장됐는지 먼저 확인하며, 서버가 확인하기 전에는 완료로 표시하지 않습니다.
- **홈 버튼**: 뒤로 가기가 있는 화면의 오른쪽 위에 있습니다. 분석 취소, 저장하지 않은 단어장, 저장하지 않은 본문 수정이 사라질 때는 먼저 묻습니다.

### 분석 작업 (`EXPO_PUBLIC_JOBS`)

- 책에 넣는 스캔을 `POST /api/v1/jobs`로 보내고 3초마다 상태를 확인합니다. 화면을 나가거나 앱을 다시 시작해도 이어지고, 홈에서 진행 상황과 결과로 갈 수 있습니다. 업로드가 끝나기 전에 앱을 닫으면 다시 보내야 합니다.
- `request_id`를 보내기 전에 저장합니다. 응답을 받지 못하면 `analysis_jobs`에서 같은 ID를 찾고, 없을 때만 같은 ID로 다시 보낼 수 있습니다.
- 한 번에 하나의 작업만 따라갑니다. 저장하지 않은 결과가 있으면 새 분석을 시작하기 전에 묻습니다.
- 결과는 작업이 저장한 단어장·페이지·요약을 읽어 만들고, **단어장 저장**은 만들어진 단어장의 저장만 확정합니다.
- 사진 검사에 실패하면 `error_code`의 재촬영 사유(`IMAGE_TOO_DARK` 등)를 앱 언어로 안내하고 **다시 촬영**을 표시합니다.
- 꺼져 있으면 동기 `POST /api/v1/scan`을 사용하며, 화면을 나가면 분석이 취소됩니다.

## 환경변수 (`.env`)

`.env`는 Git에 올리지 않습니다. 값을 바꾼 뒤에는 `npx expo start --clear`로 다시 실행합니다.

| 변수 | 예시 | 설명 |
| --- | --- | --- |
| `EXPO_PUBLIC_API_URL` | `http://192.168.0.12:8000` | 백엔드 주소 |
| `EXPO_PUBLIC_USE_MOCK` | `true` | `true`면 서버 없이 가짜 데이터 사용 |
| `EXPO_PUBLIC_SUPABASE_URL` | | 백엔드와 같은 Supabase 프로젝트 주소 |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | | 같은 프로젝트의 publishable key |
| `EXPO_PUBLIC_API_V1` | `true` | `true`면 v1 기능(책, 질문 등) 사용, `false`면 Mock 모드에서도 끔. 비워 두면 Mock 모드에서만 사용 |
| `EXPO_PUBLIC_JOBS` | `true` | 분석 작업 사용. `false`면 Mock 모드에서도 끔 |
| `EXPO_PUBLIC_LEARNING` | `true` | 학습 화면(추천·오늘의 복습) 표시 |
| `EXPO_PUBLIC_QUIZ` | `true` | 퀴즈 표시. 학습 화면에서 열리므로 `EXPO_PUBLIC_LEARNING`도 켭니다. |
| `EXPO_PUBLIC_REANALYZE` | `true` | 고친 본문으로 단어 다시 만들기 표시 (백엔드 API 없음) |

위 네 개(`JOBS`, `LEARNING`, `QUIZ`, `REANALYZE`)는 **실제 서버에서는 기본값이 꺼짐**이고 `EXPO_PUBLIC_API_V1=true`가 필요합니다.
Mock 모드에서는 v1이 켜져 있으면 모두 보입니다. 스위치는 `src/config.ts`에 있습니다.

Azure·Claude 비밀키와 Supabase service_role·secret 키는 앱에 넣지 않습니다.

**`localhost`는 실제 휴대폰에서 동작하지 않습니다.** 휴대폰에서 `localhost`는 휴대폰 자신을 뜻하기 때문입니다.
백엔드를 실행하는 컴퓨터의 내부 IP 주소를 사용합니다
(Windows: `ipconfig`의 IPv4 주소, macOS: `ipconfig getifaddr en0`).
Android 에뮬레이터에서는 `http://10.0.2.2:8000`을 사용합니다.

## 실제 백엔드에 연결하기

1. 백엔드 `BE-FIN`을 실행하고, 같은 Supabase 프로젝트에 DB 마이그레이션(`DB-FIN`)이 적용되어 있는지 확인합니다. 백엔드 쪽 설정과 API 계약은 그 브랜치의 `backend/V2_API_HANDOFF.md`를 따릅니다.
2. Supabase에서 **익명 로그인**을 켭니다.
3. `.env`를 설정합니다. 시험할 기능만 켜면 됩니다.

   ```bash
   EXPO_PUBLIC_API_URL=http://192.168.0.12:8000
   EXPO_PUBLIC_USE_MOCK=false
   EXPO_PUBLIC_API_V1=true
   EXPO_PUBLIC_JOBS=true
   EXPO_PUBLIC_LEARNING=true
   EXPO_PUBLIC_QUIZ=true
   EXPO_PUBLIC_REANALYZE=
   EXPO_PUBLIC_SUPABASE_URL=...
   EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=...
   ```

4. `npx expo start --clear`로 실행합니다. 브라우저에서 실행하면 백엔드의 `CORS_ORIGINS`에 앱 주소(보통 `http://localhost:8081`)를 추가합니다. 휴대폰에서는 필요 없습니다.
5. 퀴즈와 추천을 시험하려면 먼저 앱에서 책에 단어장을 하나 저장합니다.

앱이 익명 세션을 저장하고 사용자 JWT를 전송하며, 401에서 한 번만 갱신·재전송합니다. 갱신에 실패해도 다른 익명 계정으로 바꾸지 않습니다.
이전 실연동 절차는 [통합 안내](../docs/INTEGRATION.md)를 참고하세요.

### 사용하는 API

| 기능 | 백엔드 API (`/api/v1`) | Supabase 직접 조회 (사용자 JWT, RLS) |
| --- | --- | --- |
| 스캔 | `POST /scan` | |
| 분석 작업 | `POST /jobs`, `GET /jobs/{job_id}` | `analysis_jobs`, `vocab_entries`, `page_text_results`, `source_pages` |
| 책·페이지 | `POST /books`, `GET`·`POST /books/{id}/pages` | `books`, `source_pages` (목록·읽기·삭제) |
| 질문 | `POST /books/{id}/pages/{pid}/index`, `POST`·`GET /books/{id}/questions` | `page_chunks` |
| 추천·복습 | `GET /recommendations`, `GET /reviews/due`, `GET /study/streak` | `vocab_entries`, `vocab_lists`, RPC `get_book_pages`·`get_vocab_list_settings` |
| 퀴즈 | `POST /quiz`, `GET /quiz/{attempt_id}`, `POST /quiz/{attempt_id}/submissions`, `GET /quiz-attempts` | `user_words` (다음 복습 날짜) |
| 단어장 저장 | `POST /pages`, `POST /pages/{id}/vocabulary`, `POST /vocabulary/{id}/save` | |
| 내 단어장·요약 | `POST /text/summary` | `vocab_lists`, `vocab_entries`, `page_text_results`, `source_pages`, RPC `get_vocab_list_settings` |
| 학습 설정 | | `profiles` |

- 응답은 `{status, data}`와 `{ok, data}`, 오류는 `{detail}`과 `{ok: false, error: {code, message}}`를 모두 받습니다. `detail`이 `JOB_CONFLICT`처럼 코드만 있으면 앱의 번역 문구를 표시합니다.
- 서버 시간에 맞춘 앱의 최대 대기 시간: 스캔·요약 200초, 단어장 저장(뜻 확인) 140초, 질문 240초, 그 외 20~30초(작업 업로드는 60초).
- 책에 넣는 스캔은 난이도를 `beginner` / `intermediate` / `advanced`로, 책 없는 스캔(v1 꺼짐)은 `초급` / `중급` / `고급`으로 보냅니다.

## Mock 모드 (서버 없이 개발하기)

`.env`에 `EXPO_PUBLIC_USE_MOCK=true`를 설정하면 서버를 호출하지 않고 가짜 응답을 사용합니다. 실제 서버와 같은 형식의 응답을 만들어 앱의 파서를 그대로 거칩니다.

홈 화면의 **MOCK · 시나리오 ▼**를 누르면 기능별로 다음 응답을 고를 수 있습니다(Mock 모드에서만 보임).

- **다음 스캔 결과**: `EN` / `JA` / `KO`, 단어 없음, 재촬영, 각 서버 오류, 네트워크, 응답 유실, 타임아웃(Mock 모드에서는 5초)
- **분석 작업**: 느림, 사진 문제, 어두운 사진, 단어 거절, 서버 중단, 응답 유실, 대기열 가득, 색인 실패 등. 켜져 있으면 책에 넣는 스캔은 이 줄을 따릅니다(본문의 언어는 **다음 스캔 결과**에서 고름).
- **단어장 상태**, **요약 결과**, **저장 결과**, **책과 쪽**, **질문 준비**, **질문**, **학습**, **퀴즈**, **학습 설정**: 성공, 빈 결과, 실패, 세션 만료 등

가짜 데이터와 시나리오는 `src/api/mock/`에 기능별 파일로 있습니다. 책과 단어장 예시가 들어 있으며, 대부분 앱을 다시 열면 처음 상태로 돌아갑니다.

## 폴더 구조

```text
frontend/
├── src/
│   ├── app/              # 화면 (Expo Router: 파일 하나 = 화면 하나)
│   │   ├── index.tsx     # 홈
│   │   ├── crop · capture · settings · analyzing · results · review
│   │   ├── books/ · pages/ · study/ · quiz/ · saved/
│   │   └── preferences.tsx
│   ├── api/              # 서버 통신. 화면에서 직접 호출하지 않음
│   │   ├── *-data.ts     # 응답 검사와 변환 (Expo 없이 Node로 테스트)
│   │   ├── *-store.ts    # 화면 밖에서 이어지는 상태 (작업·퀴즈·질문)
│   │   ├── json-api.ts · transport.ts · envelope.ts · db-call.ts  # 공통 요청·오류
│   │   ├── cache.ts      # 화면 간 캐시
│   │   └── mock/         # Mock 모드
│   ├── components/       # 버튼, 배너, 상태 화면, 자르기, 홈 버튼 등
│   ├── config.ts         # 환경변수와 기능 스위치
│   ├── constants.ts      # 난이도·단어 수 기본값 (팀 확정 전 임시값), 앱 언어 목록
│   ├── scan-context.tsx  # 화면 간에 사진·설정·결과 공유
│   ├── settings-context.tsx  # 학습 설정
│   ├── language.tsx · strings.ts  # 앱 언어와 모든 문구 (한국어·English·日本語)
│   └── theme.ts          # 색상(라이트/다크)·간격·글자 스타일
├── tests/                # Node 테스트
└── .env.example
```

## 확인 명령

```bash
npm test             # 응답 검사·상태 테스트 (Node.js 24)
npm run typecheck    # 타입 검사
npm run lint         # 코드 스타일 검사
npx expo-doctor      # Expo 설정·의존성 검사
```

- `tests/strings.test.mjs`는 세 언어에 같은 항목이 모두 있는지 확인합니다.
- `tests/backend.integration.mjs`는 백엔드의 `tests/test_cross_branch_http.py`가 실행합니다.

## 세부 동작

### 단어와 요약

- 단어는 `lemma`를 표제어로 표시하고 예문에서 `surface_form`을 강조합니다. 이전 형식(`word` / `meaning` / `example`)도 받습니다.
- 서버가 보내면 품사(`pos`), 원문 위치(`source_offset`, 유니코드 문자 단위), 검증 경고(`metadata.validation_warnings`)를 표시합니다. 품사와 위치는 저장할 때 함께 보내고, 다시 연 단어장과 작업 결과에서도 사용합니다.
- 단어장과 요약의 상태를 따로 표시합니다. 하나만 성공하면 성공한 쪽을 보여 주고, 단어가 0개인 분석(`no_candidates`)은 실패로 표시하지 않습니다.
- OCR 정제로 본문이 바뀌었거나 검토가 필요하면 원문 확인 안내를 표시합니다.
- 백엔드의 사진 검사가 `retake_required`(422)를 보내면 **다시 촬영**을 표시합니다. 휴대폰에서는 홈으로 돌아가 카메라를 바로 엽니다.

### 저장

- 책 없이 저장할 때는 먼저 사진과 OCR 본문을 보여 주고 확인을 받습니다(확인만 가능, 수정 불가). 이 본문이 `confirmed_text`로 저장됩니다.
- 스캔 요약을 `scan_summary`로 함께 저장합니다. 서버가 요약을 거부(422)하거나 다른 요약이 이미 있으면(409) 요약 없이 다시 저장해, 요약 때문에 단어장 저장이 실패하지 않습니다.
- 저장 전 서버의 뜻 확인에서 거절되면 페이지를 다시 분석하라고 안내합니다.
- 저장에 실패하면 이미 성공한 단계 다음부터 다시 시도합니다.

### 내 단어장

- 목록(최신순), 다시 열기, 삭제를 Supabase에서 사용자 JWT로 직접 처리합니다. 목록에는 제목 없이 저장한 날짜와 시각만 표시합니다.
- 저장된 요약이 없으면 **요약 보기**를 열 때 `POST /text/summary`로 만들고, 백엔드가 저장하므로 다음부터는 바로 표시됩니다. `page_id`를 지원하지 않는 백엔드(404/422)에서는 만들 수 없다고 안내합니다.
- 단어장의 뜻 언어는 `get_vocab_list_settings`에서 읽고, 실패하면 저장할 때 휴대폰에 기억한 값을 씁니다. 둘 다 없으면 그 페이지에 가장 먼저 저장된 요약을 표시합니다.

### 앱 언어

- 홈 화면 위쪽의 **한국어 / English / 日本語**로 앱 전체 언어를 바꿉니다. 단어 뜻과 요약도 같은 언어로 요청합니다. 앱 이름은 항상 Miri로 표시합니다.
- 처음 실행하면 휴대폰 언어를 사용하고, 세 언어가 아니면 English로 시작합니다. 선택은 휴대폰에 저장하고 `profiles.meaning_language`에도 저장을 시도합니다(실패해도 앱은 계속 동작).
- 백엔드의 한국어 오류 문구(`detail`)는 앱이 한국어일 때만 표시하고, 다른 언어에서는 앱의 번역 문구를 사용합니다.

### 질문과 기록

- 질문마다 `request_id`를 보냅니다. 응답을 받지 못했거나 기다리기를 그만둔 뒤 **같은 질문**을 다시 보내면 같은 ID를 써서, 서버가 이미 만든 답을 돌려줍니다. 질문·언어가 바뀌거나 서버가 거절하면 새 ID를 씁니다.
- 근거가 있는 답은 서버(`qa_logs`)에 저장됩니다. 저장하지 못한 답(`history.saved=false`)은 화면에 표시하고 저장되지 않았다고 알립니다. 근거가 없는 질문은 기록하지 않습니다.
- 책을 지우면 기록도 지워집니다. 쪽만 지우면 기록은 남고, 삭제된 문단은 볼 수 없다고 표시합니다. 본문이 바뀐 답은 예전 본문 기준이라고 표시합니다.

### 휴대폰에 저장하는 것

익명 로그인 세션, 앱 언어, 마지막으로 촬영한 책, 진행 중인 분석 작업, 풀던 퀴즈, 단어장별 뜻 언어를 저장합니다.
앱을 지우면 함께 사라지며, 익명 로그인이 사라지면 저장한 단어장과 질문 기록에도 다시 접근할 수 없습니다.

## 백엔드·DB에 필요한 것

- 퀴즈 결과에 `next_review_at` 포함 (지금은 `user_words`를 따로 조회)
- 고친 본문으로 단어장을 다시 만드는 API (앱의 제안: `src/api/reanalyze.ts`)
- 분당 요청 제한(`SCAN_REQUESTS_PER_MINUTE`) 상향: 작업을 쓰지 않으면 한 페이지의 스캔·색인·단어장 저장에 분당 5회 중 3회를 사용
