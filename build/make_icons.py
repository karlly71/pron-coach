"""앱 아이콘 생성: 청록 바탕에 마이크 + 음파."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "docs" / "icons"
OUT.mkdir(parents=True, exist_ok=True)

def icon(size, pad_frac):
    S = 1024
    im = Image.new("RGBA", (S, S), "#0f766e")
    d = ImageDraw.Draw(im)
    k = 1 - 2 * pad_frac  # 내용 크기 비율
    c = S / 2
    def sx(v): return c + (v - 512) * k
    w = 34 * k
    # 마이크 몸통
    d.rounded_rectangle([sx(422), sx(220), sx(602), sx(560)], radius=90 * k, fill="white")
    # 받침 호와 기둥
    d.arc([sx(332), sx(330), sx(692), sx(690)], 0, 180, fill="white", width=int(w * 1.2))
    d.line([sx(512), sx(690), sx(512), sx(800)], fill="white", width=int(w * 1.2))
    d.line([sx(412), sx(800), sx(612), sx(800)], fill="white", width=int(w * 1.2))
    # 음파
    for i, h in enumerate([90, 160]):
        x0 = 252 - i * 90
        d.line([sx(x0), sx(512 - h), sx(x0), sx(512 + h - 60)], fill="#99f6e4", width=int(w))
        x1 = 772 + i * 90
        d.line([sx(x1), sx(512 - h), sx(x1), sx(512 + h - 60)], fill="#99f6e4", width=int(w))
    return im

for size in (180, 192, 512):
    icon(size, 0.06).resize((size, size), Image.LANCZOS).save(OUT / f"icon-{size}.png")
icon(512, 0.16).resize((512, 512), Image.LANCZOS).save(OUT / "icon-512-maskable.png")
print("ok")
