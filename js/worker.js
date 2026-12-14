/**
 * worker.js —— 后台搜索 Worker 入口（ES Module）
 *
 * 主线程 postMessage：
 *   { type: "search", board, side, depth, timeMs? }  发起搜索
 *   { type: "reset" }                                清空跨回合缓存（重开/悔棋/终局）
 * 回传：{ from, to, value } | null
 *
 * 置换表在同一盘棋内跨回合常驻复用（与主线程调度一致）；
 * 杀手着法/历史启发只在单次搜索内有效，每步重置，避免旧分膨胀误导排序。
 * 棋盘为可结构化克隆的普通二维数组，无需序列化第三方对象。
 */

import { searchBest, TranspositionTable } from "./domain/engine.js";

const cache = new TranspositionTable();

self.onmessage = (e) => {
  const data = e.data || {};

  if (data.type === "reset") {
    cache.clear();
    return;
  }

  const { board, side, depth, timeMs } = data;
  const best = searchBest(board, side, depth, { cache, timeMs });
  self.postMessage(best);
};
