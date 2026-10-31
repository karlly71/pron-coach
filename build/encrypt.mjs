// build/sentences.json 을 암호화해서 docs/data.enc.json 으로 저장한다.
// 비밀번호는 build/passphrase.txt (git 제외). 없으면 새로 만든다.
// 사용: node build/encrypt.mjs
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { webcrypto as crypto } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const passFile = join(here, "passphrase.txt");
const ITER = 310000;

const WORDS = ["apple", "river", "tiger", "maple", "cloud", "piano", "lemon", "stone", "ocean", "pepper",
  "violet", "rocket", "garden", "silver", "panda", "candle", "harbor", "falcon", "cookie", "meadow"];
if (!existsSync(passFile)) {
  const r = crypto.getRandomValues(new Uint32Array(4));
  const p = [WORDS[r[0] % 20], WORDS[r[1] % 20], WORDS[r[2] % 20], String(r[3] % 100).padStart(2, "0")].join("-");
  writeFileSync(passFile, p + "\n");
  console.log("새 비밀번호를 만들었어요:", passFile);
}
const pass = readFileSync(passFile, "utf8").trim();
const plain = readFileSync(join(here, "sentences.json"));

const b64 = (u8) => Buffer.from(u8).toString("base64");
const salt = crypto.getRandomValues(new Uint8Array(16));
const iv = crypto.getRandomValues(new Uint8Array(12));
const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: ITER, hash: "SHA-256" },
  base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));

const out = { v: 1, iter: ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct), updated: new Date().toISOString() };
writeFileSync(join(here, "..", "docs", "data.enc.json"), JSON.stringify(out));
console.log(`암호화 완료: docs/data.enc.json (${ct.length} bytes)`);
