# GitHub 저장소 사용 및 변경 제출

팀 저장소는 `TEAM-miri/miri`이며, 아래 예시는 통합 브랜치 `FIN-2`를 기준으로 합니다. 이 조직 저장소에 접근할 수 있는 GitHub 계정으로 인증합니다.

## 처음 받는 경우

```bash
git clone --branch FIN-2 https://github.com/TEAM-miri/miri.git
cd miri
git log -1 --oneline
git switch -c docs/update-integration-guide
```

마지막 브랜치 이름은 담당 기능에 맞게 바꿉니다.

## 기존 작업과 별도로 확인하는 경우

```bash
git fetch origin FIN-2
git worktree add --detach ../miri-fin2-review FETCH_HEAD
cd ../miri-fin2-review
git log -1 --oneline
```

검토 폴더에서 수정까지 진행할 경우 `git switch -c <작업-브랜치>`로 브랜치를 먼저 만듭니다.

## PR 제출과 충돌 처리

1. 변경이 끝나면 `git status --short`와 `git diff --check`로 커밋 대상을 확인합니다.
2. 작업 브랜치를 푸시하고 GitHub에서 base를 `FIN-2`, compare를 본인 브랜치로 선택합니다. PR 본문에는 변경 내용, 확인한 테스트와 아직 확인하지 못한 부분을 기록합니다.
3. 다른 PR이 먼저 병합됐다면 작업 브랜치에서 `git fetch origin FIN-2`, `git merge origin/FIN-2`로 최신 기준을 반영합니다. 충돌 파일에서 양쪽 변경과 변경 목적을 확인한 뒤 수정해 커밋하고 다시 푸시합니다.
4. GitHub PR 화면에서 최신 커밋과 병합 가능 상태를 확인합니다.

실제 비밀 값이 있는 `.env`, 서비스 키, 사용자 토큰, 촬영 원본 및 개인정보가 담긴 테스트 출력은 커밋에서 제외합니다.

[팀 협업 안내](../CONTRIBUTING.md) · [통합 검증 절차](INTEGRATION.md)
