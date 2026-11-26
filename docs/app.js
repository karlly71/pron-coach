/* 발음 코치 — Azure Pronunciation Assessment 기반 개인 발음 연습 PWA */
(() => {
"use strict";
const SDK = window.SpeechSDK;
const TIPS = window.PHONE_TIPS;

// ---------- 저장소 ----------
const LS = {
  get(k, d) { try { const v = localStorage.getItem("pc." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("pc." + k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem("pc." + k); } catch {} },
};
const settings = Object.assign({ key: "", region: "southcentralus", voice: "en-US-AndrewNeural", showKo: true }, LS.get("settings", {}));
const saveSettings = () => LS.set("settings", settings);
let scores = LS.get("scores", {});      // id -> {best,last,n,t,hist:[]}
let phon = LS.get("phon", {});          // phoneme -> {n,bad,heard:{}}

// ---------- 유틸 ----------
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lvl = (n) => (n == null ? "none" : n >= 80 ? "good" : n >= 60 ? "mid" : "bad");
const r0 = (n) => Math.round(n);
let toastT;
function toast(msg, ms = 2600) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("show"), ms);
}
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// ---------- 문장 데이터 (암호화) ----------
let DATA = null;            // {decks:[...]}
const INDEX = {};           // sentenceId -> {deck, section, item, flat index}

async function decrypt(pass) {
  const res = await fetch("data.enc.json", { cache: "no-cache" });
  const enc = await res.json();
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64d(enc.salt), iterations: enc.iter, hash: "SHA-256" },
    base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64d(enc.iv) }, key, b64d(enc.ct));
  const data = JSON.parse(new TextDecoder().decode(plain));
  data.updated = enc.updated;
  return data;
}
function buildIndex() {
  for (const deck of DATA.decks) {
    deck.flat = [];
    for (const sec of deck.sections) for (const item of sec.items) {
      INDEX[item.id] = { deck, sec, item, i: deck.flat.length };
      deck.flat.push(item.id);
    }
  }
  migrateIds();
}
// 예전 위치 기반 id(c1-3 등) → 문장 해시 id로 연습 기록을 한 번 옮긴다
function migrateIds() {
  const map = DATA.legacy; if (!map) return;
  let moved = 0;
  for (const [o, n] of Object.entries(map)) {
    if (scores[o] && !scores[n]) { scores[n] = scores[o]; moved++; }
    if (scores[o]) delete scores[o];
  }
  if (moved) LS.set("scores", scores);
  const last = LS.get("lastId");
  if (last && map[last]) LS.set("lastId", map[last]);
}

// ---------- 오디오 재생 ----------
let actx = null, playing = null;
function ctx() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === "suspended") actx.resume();
  return actx;
}
function stopPlay() { if (playing) { try { playing.stop(); } catch {} playing = null; } }
function playBuffer(buf, from = 0, dur) {
  stopPlay();
  const c = ctx(); const s = c.createBufferSource();
  s.buffer = buf; s.connect(c.destination);
  s.start(0, Math.max(0, from), dur);
  playing = s; s.onended = () => { if (playing === s) playing = null; };
}
function setAudioSession(type) { try { if (navigator.audioSession) navigator.audioSession.type = type; } catch {} }

// ---------- TTS (Azure, Cache API에 저장) ----------
const xml = (s) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" }[c]));
async function sha(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
function azureTts(text, rate) {
  return new Promise((resolve, reject) => {
    const cfg = SDK.SpeechConfig.fromSubscription(settings.key, settings.region);
    cfg.speechSynthesisOutputFormat = SDK.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3;
    const syn = new SDK.SpeechSynthesizer(cfg, null);
    const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US"><voice name="${settings.voice}"><prosody rate="${rate}">${xml(text)}</prosody></voice></speak>`;
    syn.speakSsmlAsync(ssml, (r) => {
      syn.close();
      if (r.reason === SDK.ResultReason.SynthesizingAudioCompleted) resolve(r.audioData);
      else reject(new Error(r.errorDetails || "음성 합성 실패"));
    }, (e) => { syn.close(); reject(new Error(String(e))); });
  });
}
async function ttsAudio(text, rate) {
  const id = await sha(`${settings.voice}|${rate}|${text}`);
  const url = new URL(`__tts/${id}.mp3`, location.href).href;
  let cache = null;
  try { cache = await caches.open("tts-v1"); const hit = await cache.match(url); if (hit) return await hit.arrayBuffer(); } catch {}
  const audio = await azureTts(text, rate);
  try { if (cache) await cache.put(url, new Response(audio.slice(0), { headers: { "Content-Type": "audio/mpeg" } })); } catch {}
  return audio;
}
async function speak(text, slow = false) {
  ctx(); // 탭하는 순간 오디오 잠금 해제 (iOS)
  if (!settings.key) {
    if ("speechSynthesis" in window) {  // 키가 없으면 기기 음성으로 대신
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text); u.lang = "en-US"; u.rate = slow ? 0.75 : 1;
      speechSynthesis.speak(u);
      toast("기기 기본 음성이에요. 설정에서 Azure 키를 넣으면 더 자연스러운 음성으로 바뀌어요.");
    }
    return;
  }
  try {
    const mp3 = await ttsAudio(text, slow ? "-25%" : "0%");
    const buf = await ctx().decodeAudioData(mp3.slice(0));
    playBuffer(buf);
  } catch (e) { toast("음성 재생 실패: " + e.message, 4000); }
}

// ---------- 녹음 + 채점 ----------
const rec = { on: false, busy: false, stream: null, src: null, proc: null, push: null, recog: null, pcm: [], segs: [], err: null, stopped: null, t0: 0 };

async function startRecording(refText, ui) {
  if (!settings.key) { toast("설정에서 Azure 키를 먼저 넣어주세요."); location.hash = "#/settings"; return; }
  const c = ctx(); await c.resume();
  stopPlay();
  setAudioSession("play-and-record");
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  } catch (e) {
    setAudioSession("playback");
    toast("마이크를 쓸 수 없어요. 브라우저 설정에서 마이크 권한을 허용해주세요.", 4500); return;
  }
  Object.assign(rec, { on: true, stream, pcm: [], segs: [], err: null, t0: Date.now() });

  // Azure 인식기: 직접 캡처한 16kHz PCM을 push stream으로 넣는다 (내 녹음도 다시 들을 수 있게)
  const fmt = SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
  rec.push = SDK.AudioInputStream.createPushStream(fmt);
  const sc = SDK.SpeechConfig.fromSubscription(settings.key, settings.region);
  sc.speechRecognitionLanguage = "en-US";
  sc.setProperty(SDK.PropertyId.Speech_SegmentationSilenceTimeoutMs, "1200");
  const recog = new SDK.SpeechRecognizer(sc, SDK.AudioConfig.fromStreamInput(rec.push));
  const pa = new SDK.PronunciationAssessmentConfig(refText, SDK.PronunciationAssessmentGradingSystem.HundredMark,
    SDK.PronunciationAssessmentGranularity.Phoneme, true);
  pa.phonemeAlphabet = "IPA";
  pa.nbestPhonemeCount = 5;
  pa.enableProsodyAssessment = true;
  pa.applyTo(recog);
  recog.recognized = (s, e) => {
    if (e.result.reason === SDK.ResultReason.RecognizedSpeech) {
      try { rec.segs.push(JSON.parse(e.result.properties.getProperty(SDK.PropertyId.SpeechServiceResponse_JsonResult))); } catch {}
    }
  };
  recog.canceled = (s, e) => {
    if (e.reason === SDK.CancellationReason.Error) rec.err = e.errorDetails || "연결 오류";
    if (rec.stopped) rec.stopped();
  };
  recog.sessionStopped = () => { if (rec.stopped) rec.stopped(); };
  recog.startContinuousRecognitionAsync(() => {}, (err) => { rec.err = String(err); });
  rec.recog = recog;

  // 캡처 → 16kHz 다운샘플
  rec.src = c.createMediaStreamSource(stream);
  rec.proc = c.createScriptProcessor(4096, 1, 1);
  const ratio = c.sampleRate / 16000;
  let pos = 0;
  rec.proc.onaudioprocess = (ev) => {
    if (!rec.on) return;
    const x = ev.inputBuffer.getChannelData(0);
    const out = [];
    let peak = 0;
    while (pos + ratio <= x.length) {
      let s = 0, n = 0;
      for (let i = Math.floor(pos), e = Math.floor(pos + ratio); i < e; i++) { s += x[i]; n++; }
      const v = n ? s / n : 0;
      out.push(v); if (Math.abs(v) > peak) peak = Math.abs(v);
      pos += ratio;
    }
    pos = Math.max(0, pos - x.length);
    const i16 = new Int16Array(out.length);
    for (let i = 0; i < out.length; i++) i16[i] = Math.max(-1, Math.min(1, out[i])) * 0x7fff;
    rec.pcm.push(i16);
    rec.push.write(i16.buffer.slice(0));
    ui.level(Math.min(1, peak * 3));
    const sec = (Date.now() - rec.t0) / 1000;
    ui.time(sec);
    if (sec > 60) ui.autoStop();
  };
  rec.src.connect(rec.proc); rec.proc.connect(c.destination);
}

async function stopRecording() {
  rec.on = false; rec.busy = true;
  try { rec.proc && rec.proc.disconnect(); rec.src && rec.src.disconnect(); } catch {}
  rec.stream && rec.stream.getTracks().forEach((t) => t.stop());
  setAudioSession("playback");
  await new Promise((res) => { rec.stopped = res; rec.push.close(); setTimeout(res, 12000); });
  rec.stopped = null;
  await new Promise((res) => rec.recog.stopContinuousRecognitionAsync(res, res));
  try { rec.recog.close(); } catch {}
  rec.busy = false;
  // 내 녹음 AudioBuffer
  const len = rec.pcm.reduce((a, b) => a + b.length, 0);
  let buf = null;
  if (len > 1600) {
    buf = ctx().createBuffer(1, len, 16000);
    const ch = buf.getChannelData(0); let o = 0;
    for (const p of rec.pcm) { for (let i = 0; i < p.length; i++) ch[o + i] = p[i] / 0x7fff; o += p.length; }
  }
  return { segs: rec.segs, err: rec.err, audio: buf };
}

// ---------- 정렬 + 점수 합산 ----------
const norm = (w) => w.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9'\-]/g, "").replace(/^'+|'+$/g, "");
const pieces = (w) => norm(w).split("-").filter(Boolean);

function lev(a, b) {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]; d[0] = i;
    for (let j = 1; j <= b.length; j++) { const t = d[j]; d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = t; }
  }
  return d[b.length];
}
const sim = (a, b) => 1 - lev(a, b) / Math.max(a.length, b.length, 1);
// 순서를 지키면서 철자 유사도 합이 최대가 되게 짝짓기 (유사도 0.34 미만은 짝 안 지음)
function pairBySpelling(rg, wg) {
  const n = rg.length, m = wg.length;
  const S = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let k = m - 1; k >= 0; k--) {
    const s = sim(rg[i].p, wg[k].p);
    S[i][k] = Math.max(S[i + 1][k], S[i][k + 1], s >= 0.34 ? S[i + 1][k + 1] + s : -1);
  }
  const out = []; let i = 0, k = 0;
  while (i < n && k < m) {
    const s = sim(rg[i].p, wg[k].p);
    if (s >= 0.34 && S[i][k] === S[i + 1][k + 1] + s) { out.push([rg[i], wg[k]]); i++; k++; }
    else if (S[i][k] === S[i + 1][k]) i++; else k++;
  }
  return out;
}

function analyze(refText, segs) {
  // 기준 문장: 화면용 토큰 → 비교용 조각
  const tokens = refText.split(/\s+/).filter(Boolean).map((t) => ({ text: t, parts: pieces(t), hits: [] }));
  const ref = []; tokens.forEach((t, ti) => t.parts.forEach((p) => ref.push({ p, ti })));
  // 인식된 단어 (Azure가 붙인 Omission 항목은 버리고 직접 정렬)
  const recw = [];
  let durSum = 0, fluSum = 0, prosSum = 0, prosN = 0;
  for (const j of segs) {
    const nb = j.NBest && j.NBest[0]; if (!nb) continue;
    const pa = nb.PronunciationAssessment || {};
    const d = j.Duration || 1;
    durSum += d; fluSum += (pa.FluencyScore || 0) * d;
    if (pa.ProsodyScore != null) { prosSum += pa.ProsodyScore * d; prosN += d; }
    for (const w of nb.Words || []) {
      const e = (w.PronunciationAssessment || {}).ErrorType;
      if (e === "Omission") continue;
      for (const p of pieces(w.Word)) recw.push({ p, w });
    }
  }
  // LCS
  const n = ref.length, m = recw.length;
  const L = Array.from({ length: n + 1 }, () => new Int16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let k = m - 1; k >= 0; k--)
    L[i][k] = ref[i].p === recw[k].p ? L[i + 1][k + 1] + 1 : Math.max(L[i + 1][k], L[i][k + 1]);
  const pairs = []; let i = 0, k = 0;
  while (i < n && k < m) {
    if (ref[i].p === recw[k].p) { pairs.push([i, k]); i++; k++; }
    else if (L[i + 1][k] >= L[i][k + 1]) i++; else k++;
  }
  pairs.push([n, m]);
  const inserted = [];
  let pi = 0, pk = 0;
  for (const [mi, mk] of pairs) {
    const rg = ref.slice(pi, mi), wg = recw.slice(pk, mk);
    if (rg.length && wg.length && rg.map((x) => x.p).join("") === wg.map((x) => x.p).join("")) {
      rg.forEach((x) => wg.forEach((y) => tokens[x.ti].hits.push({ w: y.w })));      // 약어 등 붙여 읽기
    } else {
      // Azure가 Insertion으로 표시한 말은 따로 빼고, 나머지는 철자가 비슷한 기준 단어와 짝짓기 (다른 단어로 들림)
      const cand = wg.filter((y) => (y.w.PronunciationAssessment || {}).ErrorType !== "Insertion");
      wg.filter((y) => !cand.includes(y)).forEach((y) => inserted.push(y.w.Word));
      const used = new Set();
      for (const [x, y] of pairBySpelling(rg, cand)) { tokens[x.ti].hits.push({ w: y.w, heard: y.w.Word }); used.add(y); }
      cand.filter((y) => !used.has(y)).forEach((y) => inserted.push(y.w.Word));
    }
    if (mi < n) tokens[ref[mi].ti].hits.push({ w: recw[mk].w });
    pi = mi + 1; pk = mk + 1;
  }
  // 토큰별 점수
  let accSum = 0, accN = 0, matched = 0, monotone = 0;
  for (const t of tokens) {
    const uniq = [...new Set(t.hits.map((h) => h.w))];
    t.heard = (t.hits.find((h) => h.heard) || {}).heard || null;
    if (!uniq.length) { t.omit = true; continue; }
    matched += t.parts.length || 1;
    t.words = uniq;
    t.acc = uniq.reduce((a, w) => a + ((w.PronunciationAssessment || {}).AccuracyScore || 0), 0) / uniq.length;
    if (t.heard) t.acc = Math.min(t.acc, 45);
    t.err = uniq.map((w) => (w.PronunciationAssessment || {}).ErrorType).find((e) => e && e !== "None") || null;
    const pros = ((uniq[0].PronunciationAssessment || {}).Feedback || {}).Prosody || {};
    t.brk = ((pros.Break || {}).ErrorTypes || []).filter((e) => e !== "None");
    if (((pros.Intonation || {}).ErrorTypes || []).includes("Monotone")) monotone++;
    accSum += t.acc; accN++;
  }
  const s = {
    acc: accN ? accSum / accN : 0,
    comp: ref.length ? (Math.min(matched, ref.length) / ref.length) * 100 : 0,
    flu: durSum ? fluSum / durSum : 0,
    pros: prosN ? prosSum / prosN : null,
  };
  const parts = [s.acc, s.comp, s.flu].concat(s.pros != null ? [s.pros] : []).sort((a, b) => a - b);
  s.total = parts.length === 4 ? parts[0] * 0.4 + (parts[1] + parts[2] + parts[3]) * 0.2
                               : parts[0] * 0.6 + (parts[1] + parts[2]) * 0.2;
  if (!accN) s.total = 0;
  return { tokens, inserted, s, monotone: accN && monotone / accN > 0.4 };
}

function phonesOf(word) {
  const out = [];
  for (const ph of word.Phonemes || []) {
    const pa = ph.PronunciationAssessment || {};
    const best = (pa.NBestPhonemes || [])[0];
    out.push({ p: ph.Phoneme, score: pa.AccuracyScore ?? 0, heard: best && best.Phoneme !== ph.Phoneme ? best.Phoneme : null });
  }
  return out;
}

function record(id, a) {
  const cur = scores[id] || { best: 0, n: 0, hist: [] };
  const tot = r0(a.s.total);
  cur.last = tot; cur.best = Math.max(cur.best || 0, tot); cur.n++; cur.t = Date.now();
  cur.hist = (cur.hist || []).concat(tot).slice(-10);
  scores[id] = cur; LS.set("scores", scores);
  for (const t of a.tokens) for (const w of t.words || []) for (const ph of phonesOf(w)) {
    const st = phon[ph.p] || (phon[ph.p] = { n: 0, bad: 0, heard: {} });
    st.n++;
    if (ph.score < 60) { st.bad++; if (ph.heard) st.heard[ph.heard] = (st.heard[ph.heard] || 0) + 1; }
  }
  LS.set("phon", phon);
  LS.set("lastId", id);
}

// ---------- 화면 ----------
const view = () => $("#view");
function chrome(title, back, tab) {
  $("#title").textContent = title;
  const b = $("#backBtn"); b.hidden = !back; b.onclick = back ? () => (location.hash = back) : null;
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("on", a.dataset.tab === tab));
  $("#tabbar").hidden = !DATA;
  window.scrollTo(0, 0);
}
const badge = (n) => `<span class="badge ${lvl(n)}">${n == null ? "–" : n}</span>`;

function viewUnlock(prefill = "") {
  chrome("발음 코치", null, null);
  view().innerHTML = `
    <div class="card form">
      <h2>문장 잠금 해제</h2>
      <p class="help">연습 문장은 암호화되어 있어요. 처음 한 번만 비밀번호를 입력하면 이 기기에 기억해요.</p>
      <label for="pass">비밀번호</label>
      <input id="pass" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(prefill)}">
      <div class="row"><button class="btn primary" id="go">열기</button></div>
      <div class="err" id="perr"></div>
    </div>`;
  const go = async () => {
    const p = $("#pass").value.trim(); if (!p) return;
    $("#go").disabled = true; $("#go").textContent = "여는 중…";
    try { DATA = await decrypt(p); LS.set("pass", p); buildIndex(); route(); }
    catch { $("#perr").textContent = "비밀번호가 맞지 않거나 데이터를 불러오지 못했어요."; $("#go").disabled = false; $("#go").textContent = "열기"; }
  };
  $("#go").onclick = go;
  $("#pass").onkeydown = (e) => { if (e.key === "Enter") go(); };
  if (prefill) go();
}

function deckStats(deck) {
  const done = deck.flat.filter((id) => scores[id]);
  const avg = done.length ? r0(done.reduce((a, id) => a + scores[id].best, 0) / done.length) : null;
  return { done: done.length, total: deck.flat.length, avg };
}

function viewHome() {
  chrome("발음 코치", null, "home");
  const last = LS.get("lastId"); const li = last && INDEX[last];
  let h = "";
  if (li) {
    const nextId = li.deck.flat[Math.min(li.i + 1, li.deck.flat.length - 1)];
    h += `<a class="card deck" href="#/p/${nextId}"><p>이어서 하기 · ${esc(li.deck.title)}</p><h2 style="font-size:16px;margin-top:4px">${esc(INDEX[nextId].item.en)}</h2></a>`;
  }
  for (const d of DATA.decks) {
    const st = deckStats(d);
    h += `<a class="card deck" href="#/d/${d.id}">
      <h2>${esc(d.title)}</h2>
      <p>${d.sections.length}개 묶음 · ${st.total}문장 · 연습 ${st.done}${st.avg != null ? ` · 평균 최고점 ${st.avg}` : ""}</p>
      <div class="progress"><i style="width:${(st.done / st.total) * 100}%"></i></div></a>`;
  }
  if (!settings.key) h += `<div class="card form"><h2>Azure 키가 아직 없어요</h2><p class="help">채점은 Azure 키가 있어야 돼요. <a href="#/settings">설정</a>에서 넣어주세요.</p></div>`;
  view().innerHTML = h;
}

function viewDeck(id) {
  const d = DATA.decks.find((x) => x.id === id); if (!d) return viewHome();
  chrome(d.title, "#/", "home");
  const last = LS.get("lastId");
  view().innerHTML = d.sections.map((s) => {
    const done = s.items.filter((it) => scores[it.id]).length;
    const open = s.items.some((it) => it.id === last);
    return `<details class="card section"${open ? " open" : ""}>
      <summary>${esc(s.title)}<span class="count">${done}/${s.items.length}</span></summary>
      ${s.items.map((it) => `<a class="sent" href="#/p/${it.id}">${badge(scores[it.id] && scores[it.id].best)}
        <span class="txt">${esc(it.en)}${settings.showKo && it.ko ? `<span class="ko">${esc(it.ko)}</span>` : ""}</span></a>`).join("")}
    </details>`;
  }).join("");
}

const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>',
  slow: '<svg viewBox="0 0 24 24"><path d="M3 16c0-4 3-7 7-7s7 3 7 6h2a2 2 0 0 1 0 4H5a2 2 0 0 1-2-2zM17 13l2-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
  me: '<svg viewBox="0 0 24 24"><path d="M4 10v4M8 7v10M12 4v16M16 8v8M20 11v2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
};

function viewPractice(id) {
  const ix = INDEX[id]; if (!ix) return viewHome();
  const { deck, sec, item, i } = ix;
  chrome(deck.title, `#/d/${deck.id}`, "home");
  LS.set("lastId", id);
  const prev = deck.flat[i - 1], next = deck.flat[i + 1];
  const sc = scores[id];
  const words = item.en.split(/\s+/).filter(Boolean);
  view().innerHTML = `
    <div class="p-meta"><span>${esc(sec.title)}</span><span>${i + 1} / ${deck.flat.length}</span></div>
    ${sec.context ? `<div class="context">Q. <b>${esc(sec.context)}</b></div>` : ""}
    <div class="card target">
      <div class="en" id="en">${words.map((w, k) => `<span class="w" data-k="${k}">${esc(w)}</span>`).join(" ")}</div>
      ${item.ko && settings.showKo ? `<div class="ko">${esc(item.ko)}</div>` : ""}
      ${item.tip ? `<div class="say-tip">발음 · ${esc(item.tip)}</div>` : ""}
      <div class="ins" id="ins"></div>
    </div>
    <div class="controls">
      <button class="ctl" id="bPlay"><span class="round">${ICON.play}</span>듣기</button>
      <button class="ctl" id="bSlow"><span class="round">${ICON.slow}</span>천천히</button>
      <button class="ctl mic" id="bMic"><span class="round">${ICON.mic}</span><span id="micL">말하기</span></button>
      <button class="ctl" id="bMe" disabled><span class="round">${ICON.me}</span>내 녹음</button>
    </div>
    <div class="rec-hint" id="hint">${sc ? `최고 ${sc.best} · 최근 ${sc.last} · ${sc.n}회` : "듣고 따라 말해보세요. 다 말하면 다시 눌러 끝내요."}</div>
    <div class="level" id="lvl" hidden><i></i></div>
    <div id="result"></div>
    <div class="navrow">
      ${prev ? `<a class="btn" href="#/p/${prev}">← 이전</a>` : `<span class="btn" style="visibility:hidden"></span>`}
      ${next ? `<a class="btn" href="#/p/${next}">다음 →</a>` : `<span class="btn" style="visibility:hidden"></span>`}
    </div>`;

  let lastAudio = null, lastA = null;
  $("#bPlay").onclick = () => speak(item.en);
  $("#bSlow").onclick = () => speak(item.en, true);
  $("#bMe").onclick = () => lastAudio && playBuffer(lastAudio);
  const mic = $("#bMic");
  const ui = {
    level: (v) => { const b = $("#lvl > i"); if (b) b.style.width = (v * 100) + "%"; },
    time: (s) => { const h = $("#hint"); if (h) h.textContent = `녹음 중 ${s.toFixed(1)}초 · 끝나면 ■`; },
    autoStop: () => mic.click(),
  };
  mic.onclick = async () => {
    if (rec.busy) return;
    if (!rec.on) {
      await startRecording(item.en, ui);
      if (!rec.on) return;
      mic.classList.add("on"); mic.querySelector(".round").innerHTML = ICON.stop; $("#micL").textContent = "끝내기";
      $("#lvl").hidden = false; $("#result").innerHTML = "";
      return;
    }
    mic.classList.remove("on"); mic.classList.add("busy"); $("#micL").textContent = "채점 중…";
    $("#lvl").hidden = true; $("#hint").textContent = "채점 중…";
    const out = await stopRecording();
    mic.classList.remove("busy"); mic.querySelector(".round").innerHTML = ICON.mic; $("#micL").textContent = "다시";
    if (!$("#en")) return; // 화면이 바뀜
    lastAudio = out.audio; $("#bMe").disabled = !out.audio;
    if (out.err) { $("#hint").textContent = ""; $("#result").innerHTML = `<div class="card form"><div class="err">채점 실패: ${esc(errMsg(out.err))}</div></div>`; return; }
    if (!out.segs.length) { $("#hint").textContent = "말소리가 인식되지 않았어요. 폰을 입 가까이 두고 다시 해보세요."; return; }
    const a = analyze(item.en, out.segs); lastA = a;
    record(id, a);
    const s = scores[id];
    $("#hint").textContent = `최고 ${s.best} · ${s.n}회째`;
    paintResult(a, out.audio);
  };

  function paintResult(a, audio) {
    a.tokens.forEach((t, k) => {
      const el = document.querySelector(`.w[data-k="${k}"]`); if (!el) return;
      el.className = "w " + (t.omit ? "omit" : lvl(t.err === "Mispronunciation" ? Math.min(t.acc, 79) : t.acc));
      el.onclick = () => showWord(k, a, audio);
    });
    $("#ins").textContent = a.inserted.length ? `추가로 들린 말: ${a.inserted.join(", ")}` : "";
    const S = a.s;
    const cell = (n, l, cls = "") => `<div class="card score ${cls}"><div class="n ${lvl(n)}">${n == null ? "–" : r0(n)}</div><div class="l">${l}</div></div>`;
    const worst = a.tokens.map((t, k) => ({ t, k })).filter((x) => !x.t.omit && x.t.acc < 60).sort((x, y) => x.t.acc - y.t.acc);
    const notes = [];
    if (S.comp < 90) notes.push("빠뜨린 단어가 있어요 (회색 취소선).");
    if (a.monotone) notes.push("억양이 단조로워요. 핵심 단어(숫자, 치료 이름, 결론)를 더 높고 길게 강조해보세요.");
    if (S.flu < 70) notes.push("중간에 끊김이 많아요. 의미 단위로 묶어서 한 호흡에 말해보세요.");
    $("#result").innerHTML = `
      <div class="scores">
        ${cell(S.total, "종합", "total")}${cell(S.acc, "정확도")}${cell(S.flu, "유창성")}${cell(S.comp, "완성도")}${cell(S.pros, "억양·리듬")}
      </div>
      <div class="card detail" id="wd">
        ${worst.length ? `<p class="note">빨간 단어를 눌러 어느 소리가 틀렸는지 보세요.</p>` : `<p class="note">전체적으로 좋아요. 단어를 누르면 소리별 점수를 볼 수 있어요.</p>`}
        ${notes.map((x) => `<div class="tip">${esc(x)}</div>`).join("")}
      </div>`;
    if (worst.length) showWord(worst[0].k, a, audio);
  }

  function showWord(k, a, audio) {
    document.querySelectorAll(".w.sel").forEach((e) => e.classList.remove("sel"));
    const el = document.querySelector(`.w[data-k="${k}"]`); el && el.classList.add("sel");
    const t = a.tokens[k]; const box = $("#wd"); if (!box) return;
    const clean = t.text.replace(/[^A-Za-z'’\-]/g, "");
    if (t.omit) {
      box.innerHTML = `<h3>${esc(clean)} <span class="badge none">빠짐</span></h3><p class="note">이 단어가 들리지 않았어요.</p>
        <div class="row"><button class="btn small" id="wPlay">▶ 원어민</button></div>`;
      $("#wPlay").onclick = () => speak(clean); return;
    }
    const phs = t.words.flatMap(phonesOf);
    const bad = phs.filter((p) => p.score < 60);
    const seen = new Set(); const tips = [];
    for (const p of bad) {
      if (seen.has(p.p)) continue; seen.add(p.p);
      const T = TIPS[p.p]; if (!T) continue;
      const c = p.heard && T.confuse && T.confuse[p.heard];
      tips.push(`<div class="tip"><b>/${esc(p.p)}/ ${esc(T.name)}</b>${p.heard ? ` → /${esc(p.heard)}/처럼 들림` : ""}<br>${esc(c || T.tip)}</div>`);
    }
    const brk = (t.brk || []).map((e) => e === "UnexpectedBreak" ? "이 단어 앞에서 불필요하게 끊겼어요." : e === "MissingBreak" ? "여기서 잠깐 쉬어주면 더 자연스러워요." : null).filter(Boolean);
    const w0 = t.words[0], wl = t.words[t.words.length - 1];
    const from = w0.Offset / 1e7, dur = (wl.Offset + wl.Duration - w0.Offset) / 1e7;
    box.innerHTML = `
      <h3>${esc(clean)} ${badge(r0(t.acc))}</h3>
      ${t.heard ? `<p class="note">"${esc(t.heard)}"(으)로 들렸어요.</p>` : ""}
      <div class="phones">${phs.map((p) => `<span class="ph ${lvl(p.score)}">${esc(p.p)}<small>${r0(p.score)}</small></span>`).join("")}</div>
      ${tips.join("")}${brk.map((x) => `<div class="tip">${esc(x)}</div>`).join("")}
      ${!tips.length && !brk.length ? `<p class="note">${t.acc >= 80 ? "잘 발음했어요." : "조금씩 아쉬운 소리가 있어요. 원어민 발음과 비교해보세요."}</p>` : ""}
      <div class="row">
        <button class="btn small" id="wPlay">▶ 원어민</button>
        <button class="btn small" id="wSlow">천천히</button>
        ${audio ? `<button class="btn small" id="wMe">▶ 내 발음</button>` : ""}
      </div>`;
    $("#wPlay").onclick = () => speak(clean);
    $("#wSlow").onclick = () => speak(clean, true);
    if (audio) $("#wMe").onclick = () => playBuffer(audio, from - 0.05, dur + 0.15);
  }
}

function errMsg(e) {
  if (/1006|401|403|Unauthorized|authentication/i.test(e)) return "Azure 키나 지역(region)이 맞지 않아요. 설정을 확인해주세요.";
  if (/quota|429/i.test(e)) return "Azure 사용량 한도에 걸렸어요. 잠시 뒤 다시 해보세요.";
  return e;
}

function viewWeak() {
  chrome("약점", null, "weak");
  const rows = Object.entries(phon).filter(([p, s]) => s.n >= 6 && TIPS[p])
    .map(([p, s]) => ({ p, s, rate: s.bad / s.n })).filter((x) => x.rate > 0.05)
    .sort((a, b) => b.rate - a.rate).slice(0, 10);
  const low = Object.entries(scores).filter(([id, s]) => INDEX[id] && s.last < 75).sort((a, b) => a[1].last - b[1].last).slice(0, 12);
  if (!rows.length && !low.length) { view().innerHTML = `<div class="empty">아직 기록이 적어요.<br>문장을 몇 개 연습하면 자주 틀리는 소리가 여기에 모여요.</div>`; return; }
  let h = "";
  if (rows.length) {
    h += `<h2 class="sub">자주 틀리는 소리</h2><div class="card">` + rows.map(({ p, s, rate }) => {
      const T = TIPS[p]; const heard = Object.entries(s.heard).sort((a, b) => b[1] - a[1])[0];
      const c = heard && T.confuse && T.confuse[heard[0]];
      return `<div class="weak-item"><div class="top"><span class="sym">/${esc(p)}/</span><span>${esc(T.name)}${heard ? ` <span class="note">→ 주로 /${esc(heard[0])}/</span>` : ""}</span>
        <span class="rate">${r0(rate * 100)}% 틀림 · ${s.n}회</span></div>
        <div class="bar"><i style="width:${rate * 100}%"></i></div>
        <div class="tip">${esc(c || T.tip)}<br><span class="note">연습: ${esc(T.ex)}</span></div></div>`;
    }).join("") + `</div>`;
  }
  if (low.length) {
    h += `<h2 class="sub">다시 연습할 문장</h2><div class="card">` + low.map(([id, s]) =>
      `<a class="sent" href="#/p/${id}">${badge(s.last)}<span class="txt">${esc(INDEX[id].item.en)}</span></a>`).join("") + `</div>`;
  }
  view().innerHTML = h;
}

const REGIONS = ["southcentralus", "eastus", "eastus2", "centralus", "northcentralus", "westus", "westus2", "westus3", "koreacentral", "japaneast", "southeastasia", "westeurope", "northeurope"];
const VOICES = [["en-US-AndrewNeural", "Andrew (남, 차분)"], ["en-US-BrianNeural", "Brian (남)"], ["en-US-GuyNeural", "Guy (남)"], ["en-US-AvaNeural", "Ava (여)"], ["en-US-EmmaNeural", "Emma (여)"], ["en-US-JennyNeural", "Jenny (여)"]];

function viewSettings() {
  chrome("설정", null, "settings");
  view().innerHTML = `
    <div class="card form">
      <h2>Azure Speech</h2>
      <label for="k">키 (Key 1)</label>
      <input id="k" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(settings.key)}">
      <label for="r">지역 (Location/Region)</label>
      <select id="r">${REGIONS.map((r) => `<option${r === settings.region ? " selected" : ""}>${r}</option>`).join("")}</select>
      <div class="row"><button class="btn primary" id="save">저장하고 테스트</button></div>
      <div class="note" id="kres" style="margin-top:8px"></div>
      <div class="help">키는 이 폰에만 저장되고, 음성은 Azure로만 전송돼요.
        <details style="margin-top:8px"><summary>키 받는 법</summary><ol>
          <li>portal.azure.com 가입 (무료 계정, 카드 인증 필요)</li>
          <li>상단 검색에서 <b>Speech service</b> → 만들기</li>
          <li>지역은 <b>South Central US</b> (Dallas에서 가장 가까움), 가격 책정 계층은 <b>Free F0</b></li>
          <li>만든 리소스 → <b>키 및 엔드포인트</b> → KEY 1 복사해서 위에 붙여넣기</li>
        </ol></details></div>
    </div>
    <div class="card form">
      <h2>연습</h2>
      <label for="v">원어민 음성</label>
      <select id="v">${VOICES.map(([v, l]) => `<option value="${v}"${v === settings.voice ? " selected" : ""}>${l}</option>`).join("")}</select>
      <label class="switch">한국어 뜻 보기 <input type="checkbox" id="ko"${settings.showKo ? " checked" : ""}></label>
    </div>
    <div class="card form">
      <h2>데이터</h2>
      <p class="help">문장 업데이트: ${DATA && DATA.updated ? esc(new Date(DATA.updated).toLocaleString("ko-KR")) : "-"} · 연습 기록 ${Object.keys(scores).length}문장</p>
      <div class="row"><button class="btn" id="reset">연습 기록 지우기</button><button class="btn" id="lock">잠그기</button></div>
    </div>`;
  $("#v").onchange = (e) => { settings.voice = e.target.value; saveSettings(); speak("Hello, I'm a radiation oncologist."); };
  $("#ko").onchange = (e) => { settings.showKo = e.target.checked; saveSettings(); };
  $("#save").onclick = async () => {
    settings.key = $("#k").value.trim(); settings.region = $("#r").value; saveSettings();
    if (!settings.key) { $("#kres").textContent = "키를 지웠어요."; return; }
    $("#kres").textContent = "확인 중…";
    ctx();
    try {
      const mp3 = await azureTts("Your key works.", "0%");
      playBuffer(await ctx().decodeAudioData(mp3.slice(0)));
      $("#kres").textContent = "연결됐어요. 'Your key works'가 들리면 성공이에요.";
    } catch (e) { $("#kres").textContent = "실패: " + errMsg(e.message); }
  };
  $("#reset").onclick = () => {
    if (!confirm("모든 점수와 약점 기록을 지울까요?")) return;
    scores = {}; phon = {}; LS.del("scores"); LS.del("phon"); LS.del("lastId"); toast("기록을 지웠어요."); viewSettings();
  };
  $("#lock").onclick = () => { if (!confirm("이 기기에서 비밀번호를 지우고 잠글까요?")) return; LS.del("pass"); DATA = null; location.hash = "#/"; viewUnlock(); };
}

// ---------- 라우터 ----------
function route() {
  if (rec.on) { rec.on = false; stopRecording(); }
  stopPlay();
  if (!DATA) return viewUnlock();
  const h = location.hash.replace(/^#\/?/, "");
  const [a, b] = h.split("/");
  if (a === "d") return viewDeck(b);
  if (a === "p") return viewPractice(b);
  if (a === "weak") return viewWeak();
  if (a === "settings") return viewSettings();
  viewHome();
}
window.addEventListener("hashchange", route);

async function boot() {
  // 잠금 해제 링크: ...#k=<비밀번호>  (fragment는 서버로 전송되지 않음)
  const m = location.hash.match(/^#k=(.+)$/);
  if (m) { const p = decodeURIComponent(m[1]); history.replaceState(null, "", location.pathname); return viewUnlock(p); }
  const p = LS.get("pass");
  if (p) { try { DATA = await decrypt(p); buildIndex(); } catch { DATA = null; } }
  route();
}
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
boot();
})();
