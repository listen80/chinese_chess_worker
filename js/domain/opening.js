/**
 * opening.js —— 轻量开局偏好（纯逻辑，无 DOM、无 Worker）
 *
 * 仅在开局阶段（盘面上子力仍多）从候选合法着法里挑一个出动子力的走法：
 * 优先中炮（炮平中路），其次正马；候选表由调用方给出，不自行生成着法，
 * 因此不会产生非法着法。开局阶段过后或无匹配时返回 null，回退搜索引擎。
 */

import { ROWS, COLS } from "./board.js";

function countPieces(board) {
  let n = 0;
  for (let y = 0; y < ROWS; y++) {
    for (let x = 0; x < COLS; x++) {
      if (board[y][x]) n++;
    }
  }
  return n;
}

/**
 * @param {Array} board 棋盘二维数组
 * @param {1|-1} side 行动方
 * @param {Array<{from:[number,number],to:[number,number],piece:object}>} legalMoves 合法着法
 * @returns {{from:[number,number],to:[number,number]}|null}
 */
export function openingMove(board, side, legalMoves) {
  if (!legalMoves || legalMoves.length === 0) return null;
  // 中局以后不再套用开局偏好
  if (countPieces(board) < 24) return null;

  const central = legalMoves.filter((m) => m.to[0] === 4);
  const cannon = central.find((m) => {
    const p = board[m.from[1]][m.from[0]];
    return p && p.type === "p";
  });
  if (cannon) return { from: cannon.from, to: cannon.to };

  const horse = legalMoves.find((m) => {
    const p = board[m.from[1]][m.from[0]];
    return p && p.type === "m";
  });
  if (horse) return { from: horse.from, to: horse.to };

  return null;
}
