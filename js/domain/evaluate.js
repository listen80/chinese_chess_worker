/**
 * evaluate.js —— 局面静态估值（纯逻辑，无 DOM、无 Worker）
 *
 * 估值以「side=1 红方」为正视角；双方特征分别统计后做差，对称开局估值为 0。
 * 特征构成：
 *  1. 子力 Material：PIECE_VALUE 基线（吃子排序沿用）。
 *  2. 位置分 PSQ：按兵种镜像取表。
 *  3. 机动性 Mobility：车/马/炮/兵的合法可走格数，奖励子力出动与开放位。
 *  4. 兵态：过河兵奖励、中路兵加成。
 *  5. 九宫防御：双仕齐全、双相齐全各给完整防御奖励。
 *  6. 中路控制：非兵棋子占据中路(x∈3..5)给小奖励。
 *  7. 被将军惩罚：叶子局面己方被将军扣分，避免静止搜索无视杀机。
 *
 * 所有权重集中在 WEIGHTS，便于按对局结果调参；机动只统计 c/m/p/z，控制叶子开销。
 */

import { PIECE_VALUE, psqValue } from "./piece.js";
import { legalMoves, isInCheck } from "./rules.js";
import { ROWS, COLS } from "./board.js";

/** 可调估值权重（相对兵=100 的分制）。 */
export const WEIGHTS = {
  mobility: 2,        // 每机动一格
  pawnCrossed: 14,    // 过河兵每枚
  pawnCenter: 6,      // 中路兵每枚
  defenseFull: 12,    // 双仕 / 双相 齐全每份
  centerPiece: 3,      // 非兵棋子占中路每枚
  checkPenalty: 18,   // 被将军叶子扣分
};

/** 参与机动性统计的兵种（仕/相/帅活动范围由规则限制，不计机动）。 */
const MOBILITY_TYPES = new Set(["c", "m", "p", "z"]);

const inCenter = (x) => x >= 3 && x <= 5;

/**
 * 统计单方累计估值（该方正视角，越大越优）。
 * @param {Array} board 棋盘二维数组
 * @param {1|-1} side 统计方
 */
function sideScore(board, side) {
  let material = 0;
  let psq = 0;
  let mobility = 0;
  let pawnCrossed = 0;
  let pawnCenter = 0;
  let centerPieces = 0;
  let advisors = 0;
  let elephants = 0;

  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = board[y][x];
      if (!p || p.side !== side) continue;

      material += PIECE_VALUE[p.type];
      psq += psqValue(p.type, side, x, y);

      if (MOBILITY_TYPES.has(p.type)) {
        mobility += legalMoves(p.type, x, y, side, board).length;
      }

      if (p.type === "z") {
        const crossed = side === 1 ? y <= 4 : y >= 5;
        if (crossed) pawnCrossed++;
        if (inCenter(x)) pawnCenter++;
      } else if (inCenter(x)) {
        centerPieces++;
      }

      if (p.type === "s") advisors++;
      else if (p.type === "x") elephants++;
    }
  }

  const defense = (advisors === 2 ? WEIGHTS.defenseFull : 0)
    + (elephants === 2 ? WEIGHTS.defenseFull : 0);
  const check = isInCheck(side, board) ? WEIGHTS.checkPenalty : 0;

  return material
    + psq
    + mobility * WEIGHTS.mobility
    + pawnCrossed * WEIGHTS.pawnCrossed
    + pawnCenter * WEIGHTS.pawnCenter
    + centerPieces * WEIGHTS.centerPiece
    + defense
    - check;
}

/**
 * 静态估值：红方为正、黑方为负。
 * @param {Array} board 棋盘二维数组
 * @returns {number}
 */
export function evaluate(board) {
  return sideScore(board, 1) - sideScore(board, -1);
}

/**
 * 局面评分（指定行动方视角）。
 * @param {Array} board
 * @param {1|-1} side
 */
export function evaluateSide(board, side) {
  return side === 1 ? evaluate(board) : -evaluate(board);
}

/* ------------------------------------------------------------------ */
/* 增量估值跟踪器                                                        */
/* ------------------------------------------------------------------ */

function freshCounters() {
  return { material: 0, psq: 0, pawnCrossed: 0, pawnCenter: 0, center: 0, adv: 0, ele: 0, mob: 0 };
}

const mobKey = (side, x, y) => `${side},${x},${y}`;

/**
 * 增量估值跟踪器：在走子/悔棋时只对发生变化的棋子做差分，避免每个叶子重扫全盘。
 *
 * 可增量的项：子力、PSQ、过河兵/中路兵、中路棋子、双仕双相计数、机动格数。
 * 走子后按兵种刷新线路/腿位/落点受影响的邻接车炮马兵机动；
 * 被将军惩罚依赖全局攻击关系，无法廉价增量，仍在叶子由 `leafScore` 全量判定。
 */
export class EvalTracker {
  constructor(board) {
    this.c = { 1: freshCounters(), [-1]: freshCounters() };
    this.mobMap = new Map(); // `${side},x,y` -> 该子当前机动格数
    this.init(board);
  }

  /** 全量初始化各计数器与机动表。 */
  init(board) {
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const p = board[y][x];
        if (p) this._addPiece(this.c[p.side], p, x, y, board);
      }
    }
  }

  /** 把一枚棋子的贡献按 sign(+1/-1) 计入计数器，并登记/移除机动格数。 */
  _addPiece(c, p, x, y, board, sign = 1) {
    c.material += sign * PIECE_VALUE[p.type];
    c.psq += sign * psqValue(p.type, p.side, x, y);

    if (p.type === "z") {
      const crossed = p.side === 1 ? y <= 4 : y >= 5;
      if (crossed) c.pawnCrossed += sign;
      if (inCenter(x)) c.pawnCenter += sign;
    } else if (inCenter(x)) {
      c.center += sign;
    }

    if (p.type === "s") c.adv += sign;
    else if (p.type === "x") c.ele += sign;

    if (MOBILITY_TYPES.has(p.type)) {
      const key = mobKey(p.side, x, y);
      let mob;
      if (sign > 0) {
        mob = legalMoves(p.type, x, y, p.side, board).length;
        this.mobMap.set(key, mob);
      } else {
        // 移除时取登记的旧值，避免在落子后棋盘上重算导致挡子错误
        mob = this.mobMap.get(key) || 0;
        this.mobMap.delete(key);
      }
      c.mob += sign * mob;
    }
  }

  /** 重算单枚棋子的机动格数并差分更新机动表。 */
  _refreshMob(p, x, y, board) {
    const key = mobKey(p.side, x, y);
    const old = this.mobMap.get(key) || 0;
    const now = legalMoves(p.type, x, y, p.side, board).length;
    this.c[p.side].mob += now - old;
    this.mobMap.set(key, now);
  }

  /**
   * 刷新挡子变化可能影响到的邻接棋子机动：
   * 车/炮取与起止格同行或同列者；马取腿位（相邻一格）与马步落点；
   * 兵取前方一格与过河后左右邻格。
   */
  _refreshNeighbors(board, squares) {
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const p = board[y][x];
        if (!p) continue;
        let affected = false;
        if (p.type === "c" || p.type === "p") {
          affected = squares.some(([sx, sy]) => sy === y || sx === x);
        } else if (p.type === "m") {
          affected = squares.some(([sx, sy]) => {
            const dx = Math.abs(sx - x);
            const dy = Math.abs(sy - y);
            const leg = dx + dy === 1;
            const dest = (dx === 2 && dy === 1) || (dx === 1 && dy === 2);
            return leg || dest;
          });
        } else if (p.type === "z") {
          const fwd = p.side === 1 ? -1 : 1;
          affected = squares.some(([sx, sy]) =>
            (sy === y + fwd && sx === x) || (sy === y && Math.abs(sx - x) === 1));
        } else {
          continue;
        }
        if (affected) this._refreshMob(p, x, y, board);
      }
    }
  }

  /** 走子后调用（board 已落子）。record 为 Board.move 返回值，from/to 由调用方传入。 */
  onMove(record, board, from, to) {
    const { moved, captured } = record;
    const c = this.c[moved.side];
    // 移动子：旧位移除
    this._addPiece(c, moved, from[0], from[1], board, -1);
    // 被吃子：从对方计数移除
    if (captured) this._addPiece(this.c[-moved.side], captured, to[0], to[1], board, -1);
    // 移动子：新位计入（board 已是落子后状态）
    this._addPiece(c, moved, to[0], to[1], board, +1);
    // 刷新挡子变化影响的邻接车炮马机动
    this._refreshNeighbors(board, [from, to]);
  }

  /** 悔棋后调用（board 已还原）。record 为被撤销的历史记录。 */
  onUndo(record, board) {
    const { moved, captured, from, to } = record;
    const c = this.c[moved.side];
    // 撤销移动子在新位的贡献
    this._addPiece(c, moved, to[0], to[1], board, -1);
    // 还原被吃子
    if (captured) this._addPiece(this.c[-moved.side], captured, to[0], to[1], board, +1);
    // 移动子回到旧位
    this._addPiece(c, moved, from[0], from[1], board, +1);
    // 还原后同样刷新邻接车炮马机动
    this._refreshNeighbors(board, [from, to]);
  }

  /** 单方派生分（不含将军惩罚）。 */
  _sideScore(c) {
    const defense = (c.adv === 2 ? WEIGHTS.defenseFull : 0)
      + (c.ele === 2 ? WEIGHTS.defenseFull : 0);
    return c.material
      + c.psq
      + c.mob * WEIGHTS.mobility
      + c.pawnCrossed * WEIGHTS.pawnCrossed
      + c.pawnCenter * WEIGHTS.pawnCenter
      + c.center * WEIGHTS.centerPiece
      + defense;
  }

  /** 增量基础分（红方正视角，不含将军惩罚）。 */
  baseScore() {
    return this._sideScore(this.c[1]) - this._sideScore(this.c[-1]);
  }
}

/**
 * 叶子估值：增量基础分 + 将军惩罚（将军判定仍全量，避免错误忽略杀机）。
 * @param {Array} board
 * @param {EvalTracker} tracker
 */
export function leafScore(board, tracker) {
  let score = tracker.baseScore();
  if (isInCheck(1, board)) score -= WEIGHTS.checkPenalty;
  if (isInCheck(-1, board)) score += WEIGHTS.checkPenalty;
  return score;
}
