"""AI-06. Pass the authenticated user's ID from the backend session."""
import argparse
import json
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path


def instant(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("timestamp requires timezone")
    return parsed


def recommend(user_id, candidates, history, settings, now=None):
    if not isinstance(user_id, str) or not user_id.strip():
        raise ValueError("user_id is required")
    now = now or datetime.now(timezone.utc)
    limit = settings.get("limit", 10)
    if type(limit) is not int or limit < 0:
        raise ValueError("limit must be a nonnegative integer")
    words = {}
    for word in candidates:
        if word["user_id"] == user_id:
            words.setdefault(word["word_id"], word)
    events = defaultdict(list)
    for event in history:
        key = event["word_id"]
        if event["user_id"] == user_id and key in words:
            when = instant(event["reviewed_at"])
            if when <= now:
                if type(event["correct"]) is not bool:
                    raise ValueError("correct must be boolean")
                events[key].append((when, event))
    results = []
    for key, word in words.items():
        attempts = events.get(key, [])
        score = 0
        reasons = []
        due = None
        if attempts:
            latest = max(attempts, key=lambda item: item[0])[1]
            due = latest.get("next_review_at")
            if due and instant(due) <= now:
                score += 50
                reasons.append("복습 기한 도래")
            mistakes = sum(not event["correct"] for _, event in attempts)
            if mistakes:
                score += round(20 * mistakes / len(attempts), 2)
                reasons.append(f"누적 {len(attempts)}회 중 {mistakes}회 오답")
            if not latest["correct"]:
                score += 25
                reasons.append("최근 오답")
        else:
            score += 30
            reasons.append("미학습 단어")
        if settings.get("level") and word.get("level") == settings["level"]:
            score += 10
            reasons.append("설정 수준과 일치")
        results.append(dict(word_id=key, lemma=word["lemma"], score=score,
                            reasons=reasons or ["학습한 단어 다시 보기"], next_review_at=due))
    results.sort(key=lambda row: (-row["score"], row["word_id"]))
    return {"recommendations": results[:limit], "default_recommendation": not bool(events)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("--user-id", required=True)
    args = parser.parse_args()
    data = json.loads(args.input.read_text(encoding="utf-8-sig"))
    print(json.dumps(recommend(args.user_id, data["candidates"], data["history"],
                               data["settings"]), ensure_ascii=False, indent=2))
