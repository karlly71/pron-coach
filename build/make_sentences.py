"""materials/practice_set.md (와 EXTRA 원고)에서 연습 문장을 읽어 build/sentences.json 으로 저장한다.

형식:
  # 덱id | 덱 제목
  ## 묶음 제목
  > Q: 상대가 하는 말 (선택)
  - English :: 한국어 :: 발음 팁 (뒤의 둘은 선택)

문장 id는 영어 문장의 해시다. 순서를 바꾸거나 묶음을 옮겨도 연습 기록이 유지된다.
build/legacy_ids.json 은 예전 위치 기반 id(c1-3 등)를 새 id로 옮기기 위한 표로,
앱이 처음 열릴 때 한 번 기록을 옮긴다.

출력 파일은 개인정보가 들어 있으므로 git에 올리지 않는다 (.gitignore).
"""
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "materials" / "practice_set.md"
# 따로 관리하는 원고: (파일, 덱id, 덱 제목, 넣을 위치). 첫 "## " 전 설명 부분은 건너뛴다.
EXTRA = [(ROOT / "materials" / "interview_zoom.md", "interview", "인터뷰 · Zoom 대비", 1)]
LEGACY = ROOT / "build" / "legacy_ids.json"
OUT = ROOT / "build" / "sentences.json"


def sid(en):
    return "s" + hashlib.sha1(en.encode("utf-8")).hexdigest()[:10]


def parse(text):
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    decks, deck, sec = [], None, None
    for n, line in enumerate(text.splitlines(), 1):
        line = line.rstrip()
        if m := re.match(r"^# (\S+) \| (.+)$", line):
            deck = {"id": m.group(1), "title": m.group(2).strip(), "sections": []}
            decks.append(deck)
            sec = None
        elif m := re.match(r"^## (.+)$", line):
            sec = {"id": f"{deck['id']}{len(deck['sections']) + 1}", "title": m.group(1).strip(), "context": "", "items": []}
            deck["sections"].append(sec)
        elif m := re.match(r"^>\s*Q:\s*(.+)$", line):
            sec["context"] = m.group(1).strip()
        elif m := re.match(r"^- (.+)$", line):
            parts = [p.strip() for p in m.group(1).split(" :: ")]
            en, ko, tip = (parts + ["", ""])[:3]
            item = {"id": sid(en), "en": en, "ko": ko}
            if tip:
                item["tip"] = tip
            sec["items"].append(item)
        elif line.strip():
            raise SystemExit(f"{SRC.name}:{n}: 형식을 알 수 없는 줄: {line[:60]}")
    seen = {}
    for d in decks:
        for s in d["sections"]:
            for it in s["items"]:
                if it["id"] in seen:
                    raise SystemExit(f"같은 문장이 두 번 있음: {it['en'][:60]}")
                seen[it["id"]] = True
    return decks


if __name__ == "__main__":
    decks = parse(SRC.read_text(encoding="utf-8"))
    for path, did, title, pos in EXTRA:
        if path.exists():
            body = path.read_text(encoding="utf-8")
            body = body[body.index("\n## ") + 1:]
            decks.insert(pos, parse(f"# {did} | {title}\n{body}")[0])
    ids = [it["id"] for d in decks for s in d["sections"] for it in s["items"]]
    if len(ids) != len(set(ids)):
        dup = {i for i in ids if ids.count(i) > 1}
        en = [it["en"] for d in decks for s in d["sections"] for it in s["items"] if it["id"] in dup]
        raise SystemExit("여러 덱에 같은 문장이 있음: " + " / ".join(sorted(set(en)))[:300])
    data = {"decks": decks}
    if LEGACY.exists():
        data["legacy"] = json.loads(LEGACY.read_text(encoding="utf-8"))
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    for d in decks:
        n = sum(len(s["items"]) for s in d["sections"])
        print(f"{d['title']}: {len(d['sections'])} sections, {n} sentences")
