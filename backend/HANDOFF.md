# 백엔드 최종 연동 점검 · PR 검토용

검증일: 2026-10-21. 담당: 이상민. 이 문서는 로컬 통합 검증 기준입니다. feat/backend-final 브랜치에 백엔드 코드·테스트·문서만 분리해 PR로 제출합니다. 운영 배포 완료를 의미하지 않습니다. AI·프론트·DB 변경은 해당 커밋에 포함하지 않습니다. 특히 ai.vocabulary, ai.meaning_validation, ai.text_tools, ai.reading_pipeline, ai.ocr, ai.text_cleanup 및 관련 프롬프트는 AI 담당 코드 반영이 필요합니다. 백엔드 커밋만 새로 체크아웃하면 실행에 필요한 AI 모듈이 누락될 수 있습니다.

## 판정

백엔드 자동 검사와 실제 외부 서비스 저장 연동은 통과했습니다. 전체 앱 완료로 보지는 않습니다. 프론트 요약 표시와 빈 단어장＋요약 처리는 로컬에 반영하고 앱 실행을 확인했습니다(백엔드 커밋 제외). 번역 화면과 업데이트 후 실제 Android 분석·저장·재조회 전체 화면 검증은 남아 있습니다. 프론트 의존성 감사 경고도 별도 검토 대상입니다.

## 현재 구성 및 계약

- FastAPI + Uvicorn, Azure Read OCR, Claude Haiku `claude-haiku-5-5`, Supabase Auth/PostgreSQL.
- 최신 AI 자료: `Miri_AI_v11_Full.zip`, SHA-256 `933c73a2f392e9379550359b60aeb5a36c381f1a81ade0d4e85507973a82aee4`.
- 단어장 prompt `miri-vocab-1.1.1`, schema `miri-vocabulary-1.1`, pipeline `miri-reading-1.0.0`.
- 난이도는 beginner/intermediate/advanced. 기존 앱의 초급/중급/고급은 호출 전에 공통 값으로 변환합니다. N3 등 개별 등급을 저장 시 임의 변환하지 않습니다.
- DB 기준은 사용자 JWT와 계약 버전 2입니다. 원격 DB 스키마 변경은 하지 않았습니다.
- AI ZIP의 패키지 import를 보완하고 잘못된 stop_reason 타입의 예외 방어를 유지했습니다. 과거 Sonnet·v1.1.0 자료는 현재 모델의 검증 결과로 바꾸지 않았습니다.

## API 동작

- `POST /api/v1/scan`: 이미지 검사 → OCR 정렬·정제 → 단어장 → 요약. include_summary=true가 기본이며 false면 요약 호출을 생략합니다.
- 요약 실패·시간 초과는 summary_metadata.status=error로 전달하며 완성된 단어장은 보존합니다. 단어 후보가 없고 요약만 있는 결과도 가능합니다.
- `POST /api/v1/text/summary`: 기존 원문으로 요약만 생성합니다.
- `POST /api/v1/text/translation`: 기존 원문으로 번역합니다. 문단 누락·중복·순서·동일 언어 보존을 검사합니다.
- 본문은 최대 12,000자. Claude 호출별 최대 45초, 분석·본문 API는 전체 요청 제한을 적용합니다. 자동 유료 재시도는 없습니다.
- page_id가 전달된 요약·번역 요청은 사용자별 DB 캐시를 조회하고 성공 결과를 저장합니다. page_id 없는 요청은 기존 생성 전용 동작을 유지합니다. 현재 /scan 응답에 번역은 자동 포함되지 않습니다.
- JWT·공통 호출 제한·요청 크기 제한·추적 ID를 적용합니다. 키·JWT·본문·공급자 원시 오류를 로그에 기록하지 않습니다.

상세 입력·응답 예시는 [README](README.md)를 참고하세요.

## 단어장 저장 매핑

AI vocabulary의 lemma, surface_form, reading, context_meaning을 DB entries에 전달합니다. 일본어 외 reading은 null입니다. example_sentence는 source_context와 동일한 원문 문장이고, source_context 자체는 RPC 인수에서 제외합니다.

- metadata.model → p_llm_model
- metadata.prompt_version → p_prompt_version
- metadata.meaning_language → p_meaning_language
- metadata.level → p_level
- metadata.requested_word_count → p_requested_count

요청 개수를 실제 생성 개수로 바꾸지 않습니다. 요약 필드를 단어장 RPC에 보내지 않으며, 단어장 캐시를 통합 요약 응답 캐시로 사용하지 않습니다.

서버는 소유 본문과 실제 캐시 항목을 읽어 의미 검증합니다. fail/uncertain·검증 오류는 create_vocab_list 호출 전에 중단합니다. DB meaning_check는 unchecked 정책을 유지합니다. 사용자 JWT의 직접 RPC 호출과 기존 목록의 save API까지 의미 검증을 강제하는 계약은 아직 없습니다. 사용자 간 데이터 격리와 의미 검증 강제는 별개입니다.

## 이번 자동 검증

- Python: 306개 및 22개 subtest 통과. 실제 로컬 HTTP를 통한 프론트 전송 → 백엔드 → 모의 OCR/Claude → 응답 파싱·저장 매핑 포함.
- 프론트: 최신 로컬 통합 후 테스트 20개, TypeScript, ESLint 통과(별도 변경사항).
- 독립 PGlite DB: 스키마/RLS 23개, RPC 12개 통과. RPC 검사에는 SQL assertion 26개가 포함됩니다.
- pip check 및 git diff --check 통과.
- Git에 포함될 파일에서 로컬 Azure/Claude 비밀 키 값의 일치 항목 없음. 이 검사는 모든 종류의 비밀정보 부재를 보증하는 전체 보안 감사는 아닙니다.
- 비차단 경고: Starlette TestClient/httpx 폐기 예정 안내, Node 테스트의 모듈 형식 추론 안내.

## 이번 실제 연동 검증

실행 중인 localhost:8000 API를 대상으로 외부 응답을 모의 처리하지 않고 확인했습니다. 직접 만든 영어 본문 이미지, 새 테스트용 익명 계정 2개를 사용했습니다.

1. 두 계정 익명 로그인 HTTP 200.
2. 이미지 분석 HTTP 200: Azure OCR → Haiku 단어장 3개＋요약, prompt v1.1.1.
3. 페이지 등록 HTTP 200.
4. 서버 의미 검사 → create_vocab_list HTTP 200.
5. 저장 표시 HTTP 200.
6. 저장 목록 재조회 HTTP 200, 항목 3개 일치.
7. 동일 설정 캐시 조회 HTTP 200, cache_hit=true.
8. 다른 계정으로 해당 목록 조회 HTTP 404: 사용자 격리 확인.
9. 원문 번역·별도 요약 각각 HTTP 200.
10. 두 계정 로그아웃 각각 HTTP 204.

이번 실행의 유료 호출은 Azure 제출 1회, Claude 5회(단어장·통합 요약·의미 검사·번역·별도 요약)입니다. 테스트용 익명 계정/프로필과 `[Integration test] Final backend check` 목록·본문·캐시는 남아 있습니다. 기존 사용자 데이터와 원격 스키마는 변경하지 않았습니다. 키와 토큰은 결과에 기록하지 않았습니다. 상세 실행 기록과 테스트 데이터 식별자는 Git 제외 경로 `.venv/final-live-report.json`에 있습니다.

이는 HTTP API 연동 확인입니다. Android 화면에서 저장 버튼부터 재조회까지 직접 조작한 검증과는 구분합니다.

## PR에서 명시할 미완료 범위

1. 프론트: 요약 UI와 빈 vocabulary＋요약 처리는 로컬에 반영했으며 별도 커밋이 필요합니다. 번역 화면/API 연결 및 최신 앱에서 분석·저장·재조회 전체 검증은 남아 있습니다.
2. DB: 서버 의미 검사 결과를 신뢰 가능한 상태로 기록하고 직접 RPC에도 강제할지 담당자와 계약 필요. 현재 unchecked를 pass로 표시하면 안 됩니다.
3. 운영: 단일 프로세스 메모리 호출 제한, HTTPS·프록시 제한·실기기 환경 확인은 배포 전 작업입니다.
4. 프론트 의존성: npm audit --omit=dev 결과 29개(높음 18, 보통 11). 출력의 fixAvailable에는 Expo/React Native 주요 버전 하향 변경이 포함되므로 force 자동 수정을 하지 않았습니다. 도달 가능성과 호환 수정 버전을 프론트 담당자가 검토해야 하며, 이 숫자가 실제 앱에서의 악용 가능성을 입증하지는 않습니다.
5. 사용자 작업으로 삭제된 frontend/.env.example은 복원하지 않았습니다. 팀원 설치용 설정 예시를 PR에 포함할지는 별도 정리가 필요합니다.

## OCR 재촬영 후속 변경

후속 요청으로 ocr.zip의 어두움·과도한 밝기·양면 의심·글자 미검출·낮은 OCR 신뢰도 검사를 백엔드에 추가했습니다. 상세 응답과 임계값·오탐 한계는 README의 OCR 재촬영 응답 항목을 참고하세요. AI·프론트 파일 변경 없이 HTTP 422에 detail, reason, retake_required를 반환합니다. 국소 빛 반사나 이미지 흐림을 직접 측정하는 구현은 아닙니다. 아래 범위 제외 기록 중 밝기 재촬영 제외는 이번 후속 요청으로 변경되었습니다. 일본어 세로쓰기 OCR 품질 개선은 계속 제외합니다.

## 기존 합의 기록

사용자 요청에 따라 일본어 세로쓰기 사진의 OCR 품질 개선과 밝기·어두움 기반 재촬영 안내는 이번 PR의 필수 작업에서 제외합니다. 기존 이미지 형식·용량·손상 검사, OCR 실패 처리 및 원문 검토 경고는 유지합니다. 실제 일본어 사진에서 관찰한 문장 혼합·끊김은 검증 이력으로 남기며, 범위 제외를 품질 문제가 해결됐다는 의미로 해석하지 않습니다.

## PR 설명 초안

제목: feat: AI v1.1.1 기반 분석·요약·번역 및 사용자 JWT DB 연동

본문:

책 사진 분석을 Azure OCR과 Claude Haiku의 v1.1.1 단어장 생성에 연결하고, 원문 요약·번역 API를 제공합니다. 생성 설정과 원문 예문을 보존해 사용자 JWT 기반 DB RPC로 저장하며, 생성 전 의미 검사 실패 시 쓰기를 중단합니다. 요약 실패는 완료된 단어장 결과를 보존합니다. Expo 57 이미지 업로드 수정은 프론트 변경으로 별도 관리합니다.

검증: Python 306개 및 subtest 22개, 프론트 20개·타입·린트, PGlite 스키마 23개·RPC 12개 통과. 실제 Azure/Haiku/Supabase로 분석·저장·재조회·캐시·다른 사용자 접근 차단·요약·번역을 확인했습니다.

범위: 백엔드 기능 PR입니다. 프론트 변경의 별도 반영과 번역 UI, DB 의미 검증 증명 및 의존성 감사 후속 조치는 위 미완료 범위를 따릅니다. 일본어 세로쓰기 OCR 품질 개선은 제외하며, 후속 요청으로 OCR 재촬영 검사를 포함합니다. 전체 앱 또는 운영 배포 최종 완료로 표시하지 않습니다.


## 요약·번역 캐시 후속 PR

PR #6은 main에 병합되어 이번에는 후속 변경만 제출합니다. get_cached_text_result → 생성 → save_text_result를 연결했고 통합 요약 상태는 summary_metadata.status를 사용합니다. 의미 검사 결과 기록은 팀 결정대로 추가하지 않습니다. 프론트가 확인 본문을 페이지로 등록한 뒤 page_id를 전달해야 활성화됩니다. 상세 계약·오류 정책은 README의 요약·번역 결과 캐시 RPC 항목을 참고하세요.

검증: 전체 로컬 통합 319 tests + 22 subtests, 실제 DB 사용자 JWT로 두 작업의 miss/save/hit 확인. 테스트 페이지와 결과는 삭제하고 세션 로그아웃 완료(익명 계정/프로필은 남음). 새 유료 AI 호출 없이 확인했습니다.

## 백엔드 재시도 기능 인계 (2026-10-22)

1. `/api/v1/scan` 재요청: 기존 요청 그대로 전송합니다. 같은 사용자·이미지 바이트이면 최근 성공 OCR을 5분 이내에 재사용합니다. 제한은 사용자당 2개, 프로세스당 32개이며 서버 재시작/다른 워커에서는 다시 OCR할 수 있습니다. 실패한 OCR과 AI 생성 결과는 캐시하지 않습니다.
2. 요약만 재요청: 기존 `POST /api/v1/text/summary`를 사용합니다. `text=extracted_text`, `source_language=metadata.source_language`, `target_language=metadata.meaning_language`. 스캔 통합 요약의 실패 여부는 `summary_metadata.status`, 별도 요약 API 결과는 `data.metadata.status`로 확인합니다. 이 호출은 사진 업로드와 단어장 생성을 하지 않습니다.
3. 확인·등록된 페이지가 있을 때만 `page_id`를 추가합니다. 페이지 ID가 없는 요약 요청은 DB에 자동 저장하지 않습니다.
4. 저장 재요청: 성공한 단계의 page_id/list_id를 유지하고 실패한 단계부터 같은 입력으로 요청합니다. 응답이 유실되어 ID를 받지 못했으면 같은 입력으로 해당 생성 API를 다시 호출합니다. 원격 DB의 동일 페이지/생성 결과 중복 방지와 saved_at 유지 동작을 확인했습니다. 연속 클릭 방지·화면 이탈 시 취소는 프론트에서 처리할 사항이며 이번에는 프론트 파일을 변경하지 않았습니다.

검증: OCR 재사용·사용자 분리·만료·실패 미저장·취소 후 재시도, 스캔 요약 실패 후 요약 API만 재호출, DB 응답 유실 후 단계별 재시도 테스트를 추가했습니다. 실제 DB 반복 저장 테스트에서는 테스트 페이지와 단어장을 삭제했으며, 테스트용 `backend-retry-smoke-test` 생성 캐시 1건은 삭제 권한이 없어 남았습니다. 실제 사용자 사진/본문을 사용하지 않았습니다.

PR 제출 검증: 제출 대상 백엔드 모듈을 로컬 AI·프론트 의존성과 함께 검사하여 329 tests + 22 subtests 통과. 상세 오류 로그 보완 2개 테스트는 해당 코드가 이번 커밋에 포함되지 않아 제외했습니다. 백엔드 단독 체크아웃은 AI 담당 모듈·예제와 프론트 통합 테스트 의존성을 별도로 준비해야 합니다.

## AI 오류 사유 로그 보완 (2026-10-23)

단어장 AI 응답 검증 실패 시 서버 로그에 요청 ID, `stage=llm_validation`, 허용 목록의 사유 코드(`reason`)를 기록합니다. 알 수 없는 코드는 `AI_VALIDATION_FAILED`로 치환하며 본문·키·JWT·AI 원시 응답은 기록하지 않습니다. 사용자에게 반환하는 502 안내 문구는 유지합니다. 이는 서버 로그 보완이며 DB `error_logs`/`log_error` RPC 연결이나 프론트 사진 전처리 로그 추가는 포함하지 않습니다.


## DB 오류 로그 연결 후속 반영

log_error RPC를 사용자 JWT로 연결했습니다. 기존 AI 상세 로그 보완에 추가하여 인증 후 백엔드 오류를 DB에 기록합니다. 오류 기록 계약·제한·실제 RPC 확인 결과는 README의 오류 기록 RPC 연결 항목을 참고하세요. 프론트 오류 전송과 error_logs 조회 권한 변경은 포함하지 않습니다.

## 스캔 요약을 페이지와 함께 저장 (2026-10-23)

`POST /api/v1/pages`의 기존 body에 선택 항목 `scan_summary`를 추가합니다.

```js
{
  language: scan.metadata.source_language,
  ocr_text: scan.extracted_text,
  confirmed_text: confirmedText,
  scan_summary: {
    summary_points: scan.summary_points,
    summary_source_segments: scan.summary_source_segments,
    summary_warnings: scan.summary_warnings,
    summary_metadata: scan.summary_metadata
  }
}
```

- `scan`은 스캔 응답의 `data`입니다. 원본 네 필드를 그대로 보관해서 보냅니다. 화면 표시용 문자열 배열로 변환한 요약은 원문 참조가 없어 사용할 수 없습니다.
- `summary_metadata.status`가 `ok` 또는 `needs_review`이고 summary_points가 하나 이상일 때만 포함합니다. 실패/비활성/빈 요약은 scan_summary를 생략합니다.
- confirmed_text를 수정한 경우에도 scan_summary를 생략합니다. 기존 요약은 수정 전 원문에 대한 결과이므로 함께 보내면 422입니다.
- 서버는 원문 세그먼트 일치, 참조 ID, 언어, 상태, 버전 및 길이를 검사하고 summary 문자열을 재구성합니다. AI를 다시 호출하지 않습니다. 클라이언트 반환 자료의 구조 검사이며 서버 발급 원본임을 암호학적으로 인증하는 기능은 아닙니다.
- 사용자 JWT로 기존 save_text_result RPC를 호출합니다. 응답 형식은 기존 page_id/content_hash/is_new 그대로이며, 요약까지 저장·재조회 확인 후 200을 반환합니다. 기존 요청은 변경 없이 호환됩니다.
- 이후 vocabulary 생성과 save 요청은 기존과 동일합니다. 저장된 단어장을 열면 page_text_results에서 같은 언어의 요약을 읽습니다. 앱 언어를 바꾸면 다른 언어의 요약은 별도 결과입니다.
- 본문/요약 형식 오류 422, 다른 요약이 동일 캐시 키로 이미 저장된 경우 409, DB 연결 실패 503입니다. 409 시 기존 요약을 읽어서 안내해야 하며 조용히 새 요약을 덮어쓰지 않습니다.
- 페이지와 요약은 별도 RPC이므로 하나의 트랜잭션이 아닙니다. 요약 저장 실패 시 페이지가 남을 수 있지만 동일 /pages 요청을 다시 보내면 기존 페이지를 재사용합니다. /pages 성공 전 다음 저장 단계로 넘어가지 않습니다.
- 프론트 최신 기준: origin/feat/frontend-setup 4ec974d. 단어 뜻/요약 언어 선택은 이미 연결되어 있지만 이 scan_summary 전달은 프론트 담당자가 추가해야 합니다.
- 검증: backend tests 281개, AI 포함 전체 355개 및 subtests 22개 통과. 실제 Supabase에서 합성 문장의 요약 저장, 중복 요청, 캐시 재조회 동일 결과 확인; 테스트 페이지 삭제 204 및 세션 로그아웃 204. 익명 테스트 계정은 관리자 삭제 권한이 없어 남습니다. 실제 앱 버튼을 통한 연결은 아직 미검증입니다.
