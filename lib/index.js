// dsh-word-complete — host half（会话单词自动完成的主机侧）。
// 端点：GET /api/word-complete/words?sessionId=<id>（本阶段仅词提取与词频核心）。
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

/** 本阶段：仅导出词提取与词频核心；路由与持久化在后续提交加入。 */
function apply() {}

export { apply, inject, name, collectWordFreq, extractWords, mergeWordCounts };
