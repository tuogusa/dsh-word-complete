// dsh-word-complete — host half（会话单词自动完成的主机侧）。
// 本阶段：内存缓存 + 增量扫描 + 持久化索引（wordsFor 管线），HTTP 路由随后加入。
import { dirname, join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";

const name = "word-complete";
const inject = ["webServer", "sessions"];

/** 词频表上限（按词频降序）。 */
const WORD_LIMIT = 2000;
/** 单会话持久化索引上限（粗粒度清理）。 */
const SESSION_INDEX_MAX = 30;
/** 内存缓存容量。 */
const CACHE_MAX = 50;

/** 从 ContentBlock[] 提取纯文本。 */
function textOf(content) {
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const b of content) {
    if (b && typeof b === "object" && typeof b.text === "string") parts.push(b.text);
  }
  return parts.join(" ");
}

/**
 * 从一段文本提取候选词：英文/标识符、连续中文、日文假名、韩文段。
 * 过滤：长度 2–40、纯数字丢弃（自动完成提示意义小）。
 */
function extractWords(text) {
  if (typeof text !== "string" || text.length === 0) return [];
  const out = [];
  const re = /[A-Za-z0-9_$]+|[\u3040-\u30ff\uac00-\ud7af]+|[\u4e00-\u9fff]+/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const w = m[0];
    if (w.length < 2 || w.length > 40) continue;
    if (/^\d+$/.test(w)) continue;
    out.push(w);
  }
  return out;
}

/** 从一条会话事件提取候选词（user 与 assistant 消息文本）。 */
function eventWords(event) {
  if (event.type === "user/message") return extractWords(textOf(event.data?.content));
  if (event.type === "assistant/message") return extractWords(textOf(event.data?.message?.content));
  return [];
}

/** 从 startSeq 起增量扫描事件日志，统计新增词频。 */
function collectWordFreq(events, startSeq) {
  const freq = new Map();
  for (let i = startSeq; i < events.length; i++) {
    for (const w of eventWords(events[i])) {
      freq.set(w, (freq.get(w) ?? 0) + 1);
    }
  }
  return freq;
}

/** 合并基线词频与新增词频，重排并截断到 limit。 */
function mergeWordCounts(baseList, freqMap, limit) {
  const map = new Map();
  for (const item of baseList) map.set(item.w, item.c);
  for (const [w, c] of freqMap) map.set(w, (map.get(w) ?? 0) + c);
  const list = [...map.entries()].map(([w, c]) => ({ w, c }));
  list.sort((a, b) => b.c - a.c || (a.w < b.w ? -1 : a.w > b.w ? 1 : 0));
  return list.slice(0, limit);
}

/** 持久化索引文件：$DSH_HOME/word-complete.json。 */
function indexFile() {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), ".dsh");
  return join(home, "word-complete.json");
}

const memoryCache = new Map();
let persistedIndex = null;
let persistedDirty = false;

function loadPersisted() {
  if (persistedIndex !== null) return persistedIndex;
  try {
    const parsed = JSON.parse(readFileSync(indexFile(), "utf8"));
    persistedIndex = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    persistedIndex = {};
  }
  return persistedIndex;
}

function savePersisted() {
  if (!persistedDirty) return;
  try {
    const file = indexFile();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(persistedIndex)}\n`, "utf8");
    persistedDirty = false;
  } catch {
    /* 持久化失败不影响功能 */
  }
}

/** 同步索引并返回该会话的词频表（内存缓存 → 增量扫描 → 持久化基线）。 */
function wordsFor(session) {
  const cached = memoryCache.get(session.id);
  if (cached !== undefined && cached.lastSeq === session.seq) return cached.words;

  const persisted = loadPersisted();
  const base = cached ?? persisted[session.id] ?? null;
  const startSeq = base !== null ? base.lastSeq : 0;
  const baseWords = base !== null ? base.words : [];

  const added = collectWordFreq(session.events, startSeq);
  const words = added.size > 0 ? mergeWordCounts(baseWords, added, WORD_LIMIT) : baseWords;

  if (memoryCache.size >= CACHE_MAX && !memoryCache.has(session.id)) memoryCache.clear();
  memoryCache.set(session.id, { lastSeq: session.seq, words });

  if (session.seq !== (base?.lastSeq ?? 0)) {
    persisted[session.id] = { lastSeq: session.seq, words };
    const keys = Object.keys(persisted);
    if (keys.length > SESSION_INDEX_MAX) {
      // 粗粒度清理：删除最早写入的条目（对象键序 ≈ 插入序）
      for (const k of keys.slice(0, keys.length - SESSION_INDEX_MAX)) delete persisted[k];
    }
    persistedDirty = true;
    savePersisted();
  }
  return words;
}

/** 本阶段：缓存/持久化管线完成；HTTP 路由在下一提交加入。 */
function apply() {}

export { apply, inject, name, collectWordFreq, extractWords, mergeWordCounts, wordsFor };
