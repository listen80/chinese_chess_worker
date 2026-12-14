/**
 * opening.js —— 轻量开局偏好（纯逻辑，无 DOM、无 Worker）
 *
 * 仅在开局阶段（盘面上子力仍多）从候选合法着法里挑一个出动子力的走法：
 * 优先中炮（炮平中路），其次靠中正马，再次挺兵活通马路；
 * 候选表由调用方给出，不自行生成着法，因此不会产生非法着法。
 * 开局阶段过后或无匹配时返回 null，回退搜索引擎。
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

  const at = (m) => board[m.from[1]][m.from[0]];

  // 1. 中炮：炮平到中路（列 4）
  const cannon = legalMoves.find((m) => {
    const p = at(m);
    return p && p.type === "p" && m.to[0] === 4;
  });
  if (cannon) return { from: cannon.from, to: cannon.to };

  // 2. 正马：优先跳到靠中路的一侧（列 2 / 6），其余正马次之
  const horses = legalMoves.filter((m) => at(m) && at(m).type === "m");
  const centerHorse = horses.find((m) => m.to[0] === 2 || m.to[0] === 6);
  const horse = centerHorse || horses[0];
  if (horse) return { from: horse.from, to: horse.to };

  // 3. 挺兵：向前活通马路
  const pawn = legalMoves.find((m) => at(m) && at(m).type === "z");
  if (pawn) return { from: pawn.from, to: pawn.to };

  return null;
}
