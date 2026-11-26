# 발음 코치

Azure Pronunciation Assessment로 영어 문장 발음을 채점하는 개인용 PWA.
문장 데이터(`docs/data.enc.json`)는 AES-GCM으로 암호화되어 있다.

## 문장 업데이트
```
~/.venvs/science/bin/python build/make_sentences.py   # materials/practice_set.md (+interview_zoom.md) → build/sentences.json
node build/encrypt.mjs                                 # → docs/data.enc.json
git add docs && git commit -m "문장 업데이트" && git push
```
