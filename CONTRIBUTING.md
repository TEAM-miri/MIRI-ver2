# MIRI 협업 안내

## FIN-2에서 작업 시작

새로 받는 경우 다운로드 방법을 참고합니다. 기존 저장소에서는 아래처럼 최신 원격 브랜치에서 작업 브랜치를 만듭니다. 작업 브랜치 이름은 맡은 기능에 맞춥니다. [README](README.md)

```bash
git fetch origin FIN-2
git switch -c fix/rag-source-display origin/FIN-2
```

작업 중인 폴더를 따로 두고 최신 통합본을 확인하려면 worktree 절차를 사용합니다. 검토 결과를 공유할 때 기준 커밋을 함께 남깁니다. [GitHub 작업 절차](docs/GITHUB_SETUP.md)

## 변경 검증

- 프론트엔드 변경은 `frontend/`에서 `npm test`, `npm run typecheck`, `npm run lint`로 확인합니다. 화면 변경은 Mock과 실제 서버 중 확인한 모드를 PR에 적습니다.
- 백엔드·AI 변경은 저장소 루트에서 개발 의존성을 설치하고 `python -m pytest -q`를 실행합니다. AI 변경 시 확인한 언어, 모델, 프롬프트 버전과 정상·보류 사례를 함께 기록합니다.
- DB 변경은 적용된 마이그레이션을 보존하고 새 마이그레이션을 추가합니다. 영향받는 RPC의 인수·응답과 사용자별 접근 범위를 검증합니다.
- 공개 API 필드나 모델 설정을 변경하면 해당 계약과 영향을 받는 화면·저장 경로를 함께 점검합니다. [테스트 안내](tests/README.md) · [통합 실행](docs/INTEGRATION.md) · [DB 작업 안내](database/README.md)

## PR 제출과 업데이트

1. `git status --short`와 `git diff --check`를 확인한 뒤 커밋하고 작업 브랜치를 푸시합니다.
2. 통합 PR은 base를 `FIN-2`, compare를 작업 브랜치로 선택합니다. 변경 이유, 실행 명령, 실제 검증 결과, 확인이 필요한 항목을 본문에 적습니다.
3. 다른 PR이 먼저 병합되면 작업 브랜치에 최신 `origin/FIN-2`를 반영하고 충돌을 해결합니다. 충돌을 풀면서 변경한 공유 API와 파일을 다시 확인한 뒤 푸시합니다.
4. 오류를 공유할 때 사용한 커밋, 상태 코드, `X-Request-ID`와 개인정보를 제거한 최소 재현 입력을 포함합니다.

실제 키가 있는 `.env`, 사용자 토큰, 원본 촬영 이미지·원서 자료는 Git에서 제외합니다.
