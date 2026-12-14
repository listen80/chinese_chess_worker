/**
 * board.js —— 棋盘状态与落子/悔棋/胜负判定（纯逻辑，无 DOM、无 Worker）
 *
 * 棋盘为 10 行 × 9 列的二维数组，元素：
 *   null  空
 *   { key, type, side, name }  棋子
 *
 * 落子不修改原对象引用；走子/吃子/悔棋均通过栈记录可完整回退。
 */

import { parsePiece, PIECE_VALUE } from "./piece.js";
import { legalMoves, isInCheck, findKing } from "./rules.js";

export const ROWS = 10;
export const COLS = 9;

/** 局面指纹：逐子拼接坐标与类型，用于重复局面判定。 */
function boardKey(board) {
  const parts = [];
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      const p = board[y][x];
      if (p) parts.push(p.key, x, y);
    }
  }
  return parts.join(",");
}

/** 标准开局布局（红方在下 y=9，黑方在上 y=0）。 */
export function initialBoard() {
  const board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));

  const backRank = ["c", "m", "x", "s", "j", "s", "x", "m", "c"];
  const place = (y, side) => {
    for (let x = 0; x < COLS; x++) {
      const type = backRank[x];
      const key = side === 1 ? type.toUpperCase() + x : type + x;
      board[y][x] = makePiece(key);
    }
  };
  place(0, -1); // 黑方底线
  place(9, 1); // 红方底线

  // 炮：黑 (2,1)/(6,1)，红 (2,8)/(6,8)
  [[2, 1, -1, "p"], [6, 1, -1, "p"], [2, 8, 1, "p"], [6, 8, 1, "p"]].forEach(([x, y, side, type], i) => {
    board[y][x] = makePiece(side === 1 ? `P${i}` : `p${i}`);
    board[y][x].type = type;
  });

  // 兵/卒：列 0,2,4,6,8，黑 y=3，红 y=6
  for (const x of [0, 2, 4, 6, 8]) {
    board[3][x] = makePiece(`z${x}`);
    board[6][x] = makePiece(`Z${x}`);
  }
  return board;
}

/** 由 key 构造棋子对象。 */
export function makePiece(key) {
  const info = parsePiece(key);
  return { key, type: info.type, side: info.side, name: info.name };
}

/** 深拷贝棋盘（棋子对象共享只读字段，拷贝安全）。 */
export function cloneBoard(board) {
  return board.map((row) => row.slice());
}

/**
 * 棋盘类：管理当前局面、走子记录、悔棋、合法走法与胜负判定。
 */
export class Board {
  constructor(source) {
    this.reset(source);
  }

  reset(source) {
    this.board = source ? cloneBoard(source) : initialBoard();
    // 每步记录：{ from:[x,y], to:[x,y], moved, captured, turn }
    this.history = [];
    this.turn = 1; // 1 红先，-1 黑后
    // 局面计数：key -> 出现次数，用于三次重复判和
    this.repetitions = new Map();
    this._recordPosition();
  }

  /** 记录当前局面；返回该局面已出现的次数（含本次）。 */
  _recordPosition() {
    const key = boardKey(this.board);
    const count = (this.repetitions.get(key) || 0) + 1;
    this.repetitions.set(key, count);
    return count;
  }

  /** 当前局面已重复出现次数（1 = 首次出现）。 */
  repetitionCount() {
    const key = boardKey(this.board);
    return this.repetitions.get(key) || 0;
  }

  at(x, y) {
    return this.board[y][x];
  }

  /** 某方全部合法走法（已过滤送将：走完后己方不被将军）。 */
  legalMovesOf(side) {
    const moves = [];
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const p = this.board[y][x];
        if (!p || p.side !== side) continue;
        for (const [tx, ty] of legalMoves(p.type, x, y, side, this.board)) {
          if (!selfCheck(x, y, tx, ty, side, this.board)) {
            moves.push({ from: [x, y], to: [tx, ty], piece: p });
          }
        }
      }
    }
    return moves;
  }

  /** 单个棋子的合法落点（同样过滤送将）。 */
  movesFor(x, y) {
    const p = this.at(x, y);
    if (!p) return [];
    return legalMoves(p.type, x, y, p.side, this.board)
      .filter(([tx, ty]) => !selfCheck(x, y, tx, ty, p.side, this.board))
      .map(([tx, ty]) => [tx, ty]);
  }

  /**
   * 执行走子。
   * @returns {{moved, captured, turn} | null} 非法返回 null
   */
  move(fromX, fromY, toX, toY) {
    const moved = this.at(fromX, fromY);
    if (!moved || moved.side !== this.turn) return null;
    const ok = legalMoves(moved.type, fromX, fromY, moved.side, this.board)
      .some(([tx, ty]) => tx === toX && ty === toY);
    if (!ok || selfCheck(fromX, fromY, toX, toY, moved.side, this.board)) return null;

    const captured = this.board[toY][toX];
    this.history.push({ from: [fromX, fromY], to: [toX, toY], moved, captured, turn: this.turn });
    this.board[fromY][fromX] = null;
    this.board[toY][toX] = moved;
    this.turn = -this.turn;
    this._recordPosition();
    return { moved, captured, turn: this.turn };
  }

  /** 悔一步；返回被撤销的记录或 null。 */
  undo() {
    const last = this.history.pop();
    if (!last) return null;
    // 撤销当前局面计数
    const curKey = boardKey(this.board);
    const curCount = this.repetitions.get(curKey) || 0;
    if (curCount <= 1) this.repetitions.delete(curKey);
    else this.repetitions.set(curKey, curCount - 1);
    const [fx, fy] = last.from;
    const [tx, ty] = last.to;
    this.board[fy][fx] = last.moved;
    this.board[ty][tx] = last.captured;
    this.turn = last.turn;
    return last;
  }

  /** 当前是否终局：指定方无子可走（被将死或困毙）。 */
  isTerminal(side) {
    return this.legalMovesOf(side).length === 0;
  }

  /** 当前是否被将军。 */
  inCheck(side) {
    return isInCheck(side, this.board);
  }

  kingPos(side) {
    return findKing(side, this.board);
  }

  /** 子力价值合计（供调试/粗估）。 */
  material(side) {
    let sum = 0;
    for (let y = 0; y < ROWS; y++)
      for (let x = 0; x < COLS; x++) {
        const p = this.board[y][x];
        if (p && p.side === side) sum += PIECE_VALUE[p.type];
      }
    return sum;
  }
}

/**
 * 试走后检查己方是否被将军（过滤送将走法）。
 * 临时落子 → 判定 → 还原，不污染棋盘。
 */
function selfCheck(fx, fy, tx, ty, side, board) {
  const moved = board[fy][fx];
  const captured = board[ty][tx];
  board[fy][fx] = null;
  board[ty][tx] = moved;
  const check = isInCheck(side, board);
  board[fy][fx] = moved;
  board[ty][tx] = captured;
  return check;
}
