"""materials/ 의 원고에서 연습 문장을 뽑아 build/sentences.json 으로 저장한다.

- Badiyan 문장집 PART 3 (통째 쉐도잉): "N. English — 한국어" 형식
- Timmerman 면담 원고: "## N. 질문" 아래 "> " 인용 문단을 문장 단위로 분리
- 진로 대화 handoff: "## N. 카테고리" 아래 "- " 한 줄이 한 문장

출력 파일은 개인정보가 들어 있으므로 git에 올리지 않는다 (.gitignore).
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAT = ROOT / "materials"
OUT = ROOT / "build" / "sentences.json"

HANGUL = re.compile(r"[가-힣]")


def split_en_ko(line):
    """'English — 한국어' 를 나눈다. 영어 안에도 ' — '가 있을 수 있어서,
    오른쪽이 한글로 시작하는 첫 구분자를 고른다."""
    parts = [m.start() for m in re.finditer(r" — ", line)]
    for p in parts:
        left, right = line[:p], line[p + 3:]
        if not HANGUL.search(left) and HANGUL.search(right[:12]):
            return left.strip(), right.strip()
    return line.strip(), ""


def badiyan():
    text = (MAT / "Badiyan_Speaking_Phrasebook_FINAL.md").read_text(encoding="utf-8")
    start = text.index("## PART 3.")
    end = text.index("## PART 4.")
    sections, cur = [], None
    for line in text[start:end].splitlines():
        m = re.match(r"^### (3-\d+)\.\s*(.+)$", line)
        if m:
            title = re.sub(r"\s*—\s*v\d[\d.]*\s*$", "", m.group(2).strip())
            cur = {"id": "b" + m.group(1), "title": f"{m.group(1)}. {title}", "items": []}
            sections.append(cur)
            continue
        m = re.match(r"^(\d+)\.\s+(.+)$", line)
        if m and cur is not None:
            en, ko = split_en_ko(m.group(2))
            en = en.replace("**", "").strip()
            ko = re.sub(r"\s*\((v\d[\d.]*)\)\s*$", "", ko)
            cur["items"].append({"en": en, "ko": ko})
    for s in sections:
        for i, it in enumerate(s["items"], 1):
            it["id"] = f"{s['id']}-{i}"
    return {"id": "badiyan", "title": "Badiyan 쉐도잉", "sections": [s for s in sections if s["items"]]}


def split_sentences(par):
    # 약어 뒤 마침표는 문장 끝이 아님
    protected = re.sub(r"\b(Dr|Mr|Mrs|Ms|U\.S)\.", lambda m: m.group(0).replace(".", "§"), par)
    sents = re.split(r"(?<=[.!?])\s+(?=[A-Z\"“])", protected)
    return [s.replace("§", ".").strip() for s in sents if s.strip()]


def timmerman():
    text = (MAT / "timmerman-meeting-prep.md").read_text(encoding="utf-8")
    sections, cur = [], None
    for line in text.splitlines():
        m = re.match(r"^## (\d+)\.\s*(.+)$", line)
        if m:
            title = re.sub(r"\s*←.*$", "", m.group(2)).strip()
            title = re.sub(r"^\S+님이 물어볼 질문$", "내가 할 질문", title)
            cur = {"id": f"t{m.group(1)}", "title": f"{m.group(1)}. {title}", "items": [], "_q": title}
            sections.append(cur)
            continue
        if line.startswith("## "):
            cur = None
            continue
        if cur is None:
            continue
        if line.startswith("> ") and line[2:].strip():
            for s in split_sentences(line[2:].strip()):
                cur["items"].append({"en": s, "ko": ""})
        m = re.match(r'^- "(.+)"$', line.strip())
        if m:
            cur["items"].append({"en": m.group(1), "ko": ""})
    for s in sections:
        q = s.pop("_q")
        s["context"] = q.strip('"“”') if q.startswith(("\"", "“")) else ""
        for i, it in enumerate(s["items"], 1):
            it["id"] = f"{s['id']}-{i}"
    return {"id": "timmerman", "title": "Timmerman 면담", "sections": [s for s in sections if s["items"]]}


def team():
    """의료진 소통 문장: '### N. 제목' / '> Q: 상대 말' / 'N. English — 한국어'"""
    text = (MAT / "team_communication_CNS.md").read_text(encoding="utf-8")
    sections, cur = [], None
    for line in text.splitlines():
        m = re.match(r"^### (\d+)\.\s*(.+)$", line)
        if m:
            cur = {"id": f"c{m.group(1)}", "title": f"{m.group(1)}. {m.group(2).strip()}", "context": "", "items": []}
            sections.append(cur)
            continue
        if cur is None:
            continue
        m = re.match(r"^>\s*Q:\s*(.+)$", line)
        if m:
            cur["context"] = m.group(1).strip()
            continue
        m = re.match(r"^(\d+)\.\s+(.+)$", line)
        if m:
            # 한국어 쪽이 영어 용어로 시작할 수 있어서 마지막 ' — '로 나눈다
            en, _, ko = m.group(2).rpartition(" — ")
            if not en or not HANGUL.search(ko):
                en, ko = m.group(2), ""
            cur["items"].append({"en": en.strip(), "ko": ko.strip()})
    for s in sections:
        for i, it in enumerate(s["items"], 1):
            it["id"] = f"{s['id']}-{i}"
    return {"id": "team", "title": "의료진 소통 (CNS 턴)", "sections": [s for s in sections if s["items"]]}


def handoff():
    """진로 대화 문장: '## N. 카테고리' 아래 '- 문장'. [대괄호] 자리표시는 그대로 둔다."""
    text = (MAT / "english-practice-handoff.md").read_text(encoding="utf-8")
    sections, cur = [], None
    for line in text.splitlines():
        m = re.match(r"^## (\d+)\.\s*(.+)$", line)
        if m:
            cur = {"id": f"h{m.group(1)}", "title": f"{m.group(1)}. {m.group(2).strip()}", "context": "", "items": []}
            sections.append(cur)
            continue
        if line.startswith("## "):
            cur = None
            continue
        m = re.match(r"^- (.+)$", line)
        if m and cur is not None:
            cur["items"].append({"en": m.group(1).strip(), "ko": ""})
    for s in sections:
        for i, it in enumerate(s["items"], 1):
            it["id"] = f"{s['id']}-{i}"
    return {"id": "career", "title": "진로 대화 (면담·스몰토크)", "sections": [s for s in sections if s["items"]]}


if __name__ == "__main__":
    decks = [handoff(), team(), timmerman(), badiyan()]
    OUT.write_text(json.dumps({"decks": decks}, ensure_ascii=False, indent=1), encoding="utf-8")
    for d in decks:
        n = sum(len(s["items"]) for s in d["sections"])
        print(f"{d['title']}: {len(d['sections'])} sections, {n} sentences")
