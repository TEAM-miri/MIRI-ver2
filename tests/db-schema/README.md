# DB 스키마 연동 준비 테스트

`origin/feat/db-schema`의 마이그레이션을 수정 없이 읽어 PostgreSQL 17 기반
PGlite(WASM) 메모리 DB에 적용합니다. 현재 체크아웃을 전환하거나 브랜치를 병합하지 않습니다.
운영/개발 Supabase 프로젝트에 접속하지 않으며 실제 데이터를 쓰지 않습니다.

## 실행

Node.js와 pnpm이 설치된 환경에서 저장소 루트 기준:

```powershell
git fetch origin
pnpm --dir tests/db-schema install --frozen-lockfile
pnpm --dir tests/db-schema test
```

기본 대상은 `origin/feat/db-schema`입니다. 다른 커밋을 검증하려면
`DB_SCHEMA_REF` 환경변수를 지정합니다. 결과의 커밋 SHA를 함께 확인하세요.
결과는 콘솔 및 Git 제외 파일 `report.json`에 기록합니다.

## 범위

- 스키마 적용, 7개 테이블 RLS, 가입 시 profile 생성 트리거
- 사용자별 조회/삭제 격리, 공유 캐시 접근 금지, 앱 역할의 직접 insert 금지
- 설정 컬럼 수정 권한, 소유권 외래키, 중복 및 언어·개수 제약
- 캐시 키 구분, 트랜잭션 롤백, 삭제 전파
- 쓰기 RPC 존재 여부 확인

Supabase가 제공하는 `auth.users`, `auth.uid()`, 역할은 최소 테스트 대역입니다.
테스트 데이터 준비에만 DB 관리자 권한을 사용하고 권한 검증은 역할을 전환해 수행합니다.
이는 앱에서 관리자 권한으로 직접 저장하자는 구현안이 아닙니다.

실제 Supabase Auth/JWT 검증, PostgREST의 테이블 노출·권한,
배포 DB의 기본 권한, 동시 요청, 백엔드 저장·조회 API 연동은 검증하지 않습니다.
따라서 이 테스트 통과를 서비스 전체 연동 완료로 해석하면 안 됩니다.

## 2026-10-16 확인한 연동 차이

대상: `bbb9e15` (schema v0.3). 쓰기 RPC 5개가 없어 현재 앱 저장 흐름은 연결할 수 없습니다.

| 항목 | 현재 백엔드 | DB/PR 계약 | 필요한 작업 |
| --- | --- | --- | --- |
| 사용자 | Supabase Auth access token 검증 구현 | Supabase 익명 로그인 사용자 UUID | 다음 RPC에 사용자 컨텍스트 전달 및 실연동 검증 |
| 난이도 | 초급/중급/고급 | beginner/intermediate/advanced | 경계에서 명시적 매핑 |
| 단어 수 | 1~20 | 1~50 | 최대값 합의; 현재 API 범위는 DB에서 허용 |
| 언어 | 요청 필드 없음, 뜻은 한국어 | language 및 meaning_language(en/ko/ja) | 요청/프롬프트/응답 계약 합의 |
| 단어 | word(본문 출현형) | lemma, reading, surface_form | AI 출력 확장; word를 임의로 표제어라고 저장하지 않기 |
| 뜻·예문 | meaning, example | context_meaning, example_sentence | 필드 변환 |
| 정규화 | NFKC, casefold, 공백 축약 | NFKC, 모든 공백 제거 | DB 해시/출현 검사 규칙과 AI 검증 규칙 구분·합의 |
| 저장 | 미구현 | RPC 전용 | 다음 PR의 함수 인자·반환값·권한·트랜잭션 확인 |

필요한 RPC: `find_page_by_image`, `upsert_source_page`, `get_cached_generation`,
`create_vocab_list`, `save_vocab_list`.

DB 담당자에게 추가 확인할 사항:

- `config.toml`의 `auto_expose_new_tables = true`가 주석 상태인 반면,
  마이그레이션은 자동 노출 OFF를 전제로 합니다. 로컬·원격의 실제 기본 권한을 확인해야 합니다.
- 스키마의 JSON entries 검사는 배열 여부까지만 확인합니다. 항목 필드, 빈 문자열,
  원문 근거, 페이지와 generation의 일치 검증은 RPC 구현에서 확인해야 합니다.
- 공유 캐시가 다른 사용자의 본문 또는 결과에 임의 접근하는 통로가 되지 않도록 RPC 권한을 검증해야 합니다.

다음 RPC PR 이후 실제 연동 검증 순서:

1. 익명 로그인으로 서로 다른 사용자 A/B 토큰 준비.
2. A의 이미지 분석 결과를 RPC로 저장하고 재조회하여 항목 일치 확인.
3. 동일 입력 재요청 시 OCR/LLM 재호출 및 중복 저장 여부 확인.
4. B의 A 데이터 조회·수정·삭제 차단 확인.
5. 저장 중간 실패 시 부분 데이터가 남지 않는지 확인.

## 2026-10-19 로컬 RPC 검증

기본 대상은 이제 **working-tree의 마이그레이션 전체**입니다. `DB_SCHEMA_REF`를 지정하면 기존 스키마 검사만 해당 Git ref를 사용합니다. `node rpc.mjs`는 항상 로컬 마이그레이션과 로컬 SQL 시나리오를 검증합니다. `npm test`는 스키마 검사와 RPC 검사를 모두 실행합니다.

`node rpc.mjs --upstream`은 보안 수정 마이그레이션을 제외한 원본 RPC에서 취약한 동작을 재현하는 용도이며 실패가 예상됩니다. 현재 5개 보안 회귀 검사가 실패하고, 수정 후 전체 검사가 통과합니다. 외부 Supabase에 연결하지 않습니다.
