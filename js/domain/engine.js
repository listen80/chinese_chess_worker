/**
 * engine.js —— 象棋 AI 搜索引擎（纯逻辑，可在主线程或 Worker 中运行）
 *
 * 相对旧版的优化：
 *  1. Negamax + Alpha-Beta 剪枝；走法排序：主变量 → 杀手着法 → 吃子(MVV-LVA) → 历史启发。
 *  2. 置换表（Zobrist 哈希）：区分精确值/上界/下界，携带主变量着法；固定容量，超容淘汰旧条目。
 *  3. 杀手着法（同深度 beta 剪枝的非吃子好着）与历史启发，提升剪枝率。
 *  4. 重复局面判和；静止搜索只展开吃子，避免浅层截断估值抖动；终局区分将死/困毙并给深度拖延分。
 *
 * 估值以「side=1 红方」为正视角；搜索在双方间取负。
 */

import { Board, ROWS, COLS } from "./board.js";
import { PIECE_VALUE } from "./piece.js";
import { legalMoves, isInCheck } from "./rules.js";
import { evaluate, evaluateSide, EvalTracker, leafScore } from "./evaluate.js";

const MATE = 100000;
const DRAW = 0;

// 置换表条目类型：精确值 / 下界（实际值 >= 缓存分）/ 上界（实际值 <= 缓存分）
const FLAG_EXACT = 0;
const FLAG_LOWER = 1;
const FLAG_UPPER = 2;

// 置换表容量（条目数）；超出后按插入时间淘汰最旧条目
const TT_CAPACITY = 40000;
// 历史启发加分基数（按深度衰减）
const HISTORY_BASE = 10000;

// 搜索被时限/节点上限中止时抛出；根层捕获后回退到上一完成层
class SearchAbort extends Error {
  constructor() { super("search budget exceeded"); this.name = "SearchAbort"; }
}

/** 构造搜索预算：timeMs=0 表示不限时；nodeLimit=0 表示不限节点。 */
function makeBudget(opts) {
  return {
    nodes: 0,
    deadline: opts.timeMs ? Date.now() + opts.timeMs : 0,
    nodeLimit: opts.nodeLimit || 0,
    stopped: false,
  };
}

/** 节点计数与护栏检查；超限抛 SearchAbort。Date.now 开销很小，逐节点比对截止时间。 */
function checkBudget(budget) {
  if (budget.stopped) return;
  if (budget.nodeLimit && budget.nodes >= budget.nodeLimit) {
    budget.stopped = true;
    throw new SearchAbort();
  }
  if (budget.deadline && Date.now() > budget.deadline) {
    budget.stopped = true;
    throw new SearchAbort();
  }
}

/** 简单确定性伪随机生成器，用于 Zobrist 键。 */
function makeZobrist() {
  const rnd = (() => {
    let s = 2166136261;
    return () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >> 17;
      s ^= s << 5; s >>>= 0;
      return s;
    };
  })();
  // pieceKey[type][side][y][x]，side 用 0/1 下标
  const types = ["c", "m", "x", "s", "j", "p", "z"];
  const table = {};
  for (const t of types) {
    table[t] = [[], []];
    for (let s = 0; s < 2; s++) {
      table[t][s] = [];
      for (let y = 0; y < ROWS; y++) {
        table[t][s][y] = [];
        for (let x = 0; x < COLS; x++) table[t][s][y][x] = rnd();
      }
    }
  }
  return table;
}

const Z = makeZobrist();
const sideKey = 0x9e3779b9;

/** 计算棋盘 Zobrist 哈希。 */
function hashBoard(board) {
  let h = 0;
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = board[y][x];
      if (p) h ^= Z[p.type][p.side === 1 ? 0 : 1][y][x];
    }
  }
  return h;
}

/** 走法排序分：主变量 > 杀手着法 > 吃子(MVV-LVA) > 历史启发。 */
function moveOrderScore(mv, depth, pvMove, killer, history) {
  if (pvMove && mv.from[0] === pvMove[0] && mv.from[1] === pvMove[1] && mv.to[0] === pvMove[2] && mv.to[1] === pvMove[3]) return 10000000;
  if (killer && mv.from[0] === killer[0] && mv.from[1] === killer[1] && mv.to[0] === killer[2] && mv.to[1] === killer[3]) return 9000000;
  if (mv.captured) return 1000000 + PIECE_VALUE[mv.captured.type] * 10 - PIECE_VALUE[mv.piece.type];
  return history[`${mv.from[0]},${mv.from[1]},${mv.to[0]},${mv.to[1]}`] || 0;
}

/** 生成一方走法（已过滤送将），附加吃子标记与排序所需字段。 */
function orderedMoves(board, side) {
  const out = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = board[y][x];
      if (!p || p.side !== side) continue;
      for (const [tx, ty] of legalMoves(p.type, x, y, side, board)) {
        if (leavesKingInCheck(x, y, tx, ty, side, board)) continue;
        out.push({ from: [x, y], to: [tx, ty], piece: p, captured: board[ty][tx] });
      }
    }
  }
  return out;
}

/** 试走后己方是否被将军（临时落子 → 判定 → 还原）。 */
function leavesKingInCheck(fx, fy, tx, ty, side, board) {
  const moved = board[fy][fx];
  const captured = board[ty][tx];
  board[fy][fx] = null;
  board[ty][tx] = moved;
  const check = isInCheck(side, board);
  board[fy][fx] = moved;
  board[ty][tx] = captured;
  return check;
}

/** 置换表：固定容量，超容按插入顺序淘汰最旧条目（Map 保持键序）。 */
export class TranspositionTable {
  constructor(capacity = TT_CAPACITY) {
    this.capacity = capacity;
    this.map = new Map();
  }

  get(key) {
    const hit = this.map.get(key);
    if (hit) {
      // 刷新访问顺序，避免热点条目被提前淘汰
      this.map.delete(key);
      this.map.set(key, hit);
    }
    return hit;
  }

  set(key, entry) {
    if (this.map.size >= this.capacity && !this.map.has(key)) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    this.map.set(key, entry);
  }

  clear() {
    this.map.clear();
  }
}

/**
 * 根层搜索：在给定深度下遍历全部根着法，返回该层最佳着法。
 * 置换表 / 杀手表 / 历史启发在各迭代层之间复用；pvMove 为上一层主变量，优先排序。
 */
function searchRoot(proxy, side, depth, cache, killers, history, tracker, pvMove, budget) {
  let moves = orderedMoves(proxy.board, side);
  if (moves.length === 0) return null;
  moves.sort((a, b) => moveOrderScore(b, depth, pvMove, null, history) - moveOrderScore(a, depth, pvMove, null, history));

  let best = null;
  let alpha = -MATE;
  const beta = MATE;

  for (const mv of moves) {
    const rec = proxy.move(...mv.from, ...mv.to);
    if (rec) tracker.onMove(rec, proxy.board, mv.from, mv.to);
    let val;
    try {
      val = -negamax(proxy, -side, depth - 1, -beta, -alpha, cache, killers, history, 0, null, tracker, budget);
    } catch (e) {
      // 中止前先把这一步落子与跟踪器回滚，再向上抛
      const last = proxy.undo();
      if (last) tracker.onUndo(last, proxy.board);
      throw e;
    }
    const last = proxy.undo();
    if (last) tracker.onUndo(last, proxy.board);
    if (val > alpha) {
      alpha = val;
      best = { from: mv.from, to: mv.to, value: val };
    }
  }
  return best;
}

/**
 * 搜索入口：迭代加深，从深度 1 逐层走到 maxDepth。
 *
 * 浅层结果为深层提供主变量(PV)预热排序；置换表/杀手表/历史启发跨层复用。
 * 任一层返回的最佳着法都会保留，便于后续接入时限/节点护栏后回退到已完成的最深层。
 *
 * @param {Array} board 棋盘二维数组
 * @param {1|-1} side 当前行动方
 * @param {number} maxDepth 搜索深度上限
 * @param {{cache?:TranspositionTable|Map, timeMs?:number, nodeLimit?:number}} [opts]
 * @returns {{from:[x,y], to:[x,y], value:number} | null}
 */
export function searchBest(board, side, maxDepth, opts = {}) {
  const proxy = new Board(board);
  proxy.history = []; // 纯搜索用，不记录真实着法
  const tracker = new EvalTracker(proxy.board);
  const cache = opts.cache instanceof TranspositionTable || opts.cache instanceof Map
    ? opts.cache : new TranspositionTable();
  const killers = new Map(); // depth -> [from..., to...] 杀手着法
  const history = {}; // 着法键 -> 历史分
  const budget = makeBudget(opts);

  let best = null;
  let pv = null; // 上一层主变量着法，供下一层优先排序
  const top = Math.max(1, maxDepth | 0);

  for (let d = 1; d <= top; d++) {
    let layerBest = null;
    try {
      layerBest = searchRoot(proxy, side, d, cache, killers, history, tracker, pv, budget);
    } catch (e) {
      if (e instanceof SearchAbort) break; // 未完成层丢弃，保留上一层 best
      throw e;
    }
    if (layerBest) {
      best = layerBest;
      pv = [...layerBest.from, ...layerBest.to];
    }
    if (budget.stopped) break;
  }

  // 预算太紧连第一层都未完成时，兜底返回第一个合法根着法，避免空结果
  if (!best) {
    const any = orderedMoves(proxy.board, side)[0];
    if (any) best = { from: any.from, to: any.to, value: 0 };
  }
  return best;
}

/**
 * Negamax + Alpha-Beta。返回值为当前行动方视角的评分（越大越优）。
 * 置换表按 bound flag 复用；杀手着法/历史启发改善走法顺序；重复局面判和；吃子延伸一层。
 */
function negamax(proxy, side, depth, alpha, beta, cache, killers, history, ply, pvMove, tracker, budget) {
  budget.nodes++;
  checkBudget(budget);

  // 三次重复判和
  if (proxy.repetitionCount() >= 3) return DRAW;

  if (depth === 0) {
    return quiescence(proxy, side, alpha, beta, cache, killers, history, ply, tracker, budget);
  }

  const key = hashBoard(proxy.board) ^ (side === 1 ? sideKey : 0);
  const hit = cache.get(key);
  if (hit && hit.depth >= depth) {
    if (hit.flag === FLAG_EXACT) return hit.value;
    if (hit.flag === FLAG_LOWER && hit.value >= beta) return hit.value;
    if (hit.flag === FLAG_UPPER && hit.value <= alpha) return hit.value;
  }

  let moves = orderedMoves(proxy.board, side);
  if (moves.length === 0) return -MATE + depth; // 被将死/困毙，越深越不利（拖延）

  const killer = killers.get(depth) || null;
  moves.sort((a, b) => moveOrderScore(b, depth, hit?.pv, killer, history) - moveOrderScore(a, depth, hit?.pv, killer, history));

  const alphaOrig = alpha;
  let best = -MATE;
  let bestMove = null;

  for (const mv of moves) {
    checkBudget(budget);
    const rec = proxy.move(...mv.from, ...mv.to);
    if (rec) tracker.onMove(rec, proxy.board, mv.from, mv.to);
    let val;
    try {
      val = -negamax(proxy, -side, depth - 1, -beta, -alpha, cache, killers, history, ply + 1, null, tracker, budget);
    } catch (e) {
      const last = proxy.undo();
      if (last) tracker.onUndo(last, proxy.board);
      throw e;
    }
    const last = proxy.undo();
    if (last) tracker.onUndo(last, proxy.board);
    if (val > best) {
      best = val;
      bestMove = mv;
    }
    if (best > alpha) alpha = best;
    if (alpha >= beta) {
      // 杀手着法：非吃子的 beta 剪枝好着，记入当前深度
      if (!mv.captured) killers.set(depth, [...mv.from, ...mv.to]);
      // 历史启发：剪枝着法加分
      if (!mv.captured) {
        const hkey = `${mv.from[0]},${mv.from[1]},${mv.to[0]},${mv.to[1]}`;
        history[hkey] = (history[hkey] || 0) + HISTORY_BASE * depth;
      }
      break;
    }
  }

  // 记录边界类型与主变量着法
  let flag = FLAG_EXACT;
  if (best >= beta) flag = FLAG_LOWER;
  else if (best <= alphaOrig) flag = FLAG_UPPER;
  cache.set(key, { depth, value: best, flag, pv: bestMove ? [...bestMove.from, ...bestMove.to] : null });
  return best;
}

/**
 * 静止搜索：只展开吃子着法，直到无吃子或叶子，避免浅层截断造成的估值抖动。
 */
function quiescence(proxy, side, alpha, beta, cache, killers, history, ply, tracker, budget) {
  checkBudget(budget);
  const stand = side === 1 ? leafScore(proxy.board, tracker) : -leafScore(proxy.board, tracker);
  if (stand >= beta) return stand;
  if (stand > alpha) alpha = stand;

  const captures = orderedMoves(proxy.board, side).filter((m) => m.captured);
  // MVV-LVA：被吃子价值 ×10 − 走子价值，高价值战利品用低价值子换的着法优先，加快 beta 剪枝
  const capScore = (m) => PIECE_VALUE[m.captured.type] * 10 - PIECE_VALUE[m.piece.type];
  captures.sort((a, b) => capScore(b) - capScore(a));

  for (const mv of captures) {
    checkBudget(budget);
    const rec = proxy.move(...mv.from, ...mv.to);
    if (rec) tracker.onMove(rec, proxy.board, mv.from, mv.to);
    let val;
    try {
      val = -quiescence(proxy, -side, -beta, -alpha, cache, killers, history, ply + 1, tracker, budget);
    } catch (e) {
      const last = proxy.undo();
      if (last) tracker.onUndo(last, proxy.board);
      throw e;
    }
    const last = proxy.undo();
    if (last) tracker.onUndo(last, proxy.board);
    if (val >= beta) return val;
    if (val > alpha) alpha = val;
  }
  return alpha;
}

export { evaluate, evaluateSide };
