/**
 * rules.js —— 各兵种走法生成（纯逻辑，无 DOM）
 *
 * 坐标约定：0<=x<=8（列），0<=y<=9（行）。
 * 红方 side=1 在上半场（y 越小越靠前），黑方 side=-1 在下半场；
 * 各规则内部按 side 处理过河/九宫/边界。
 *
 * board[y][x] 为棋子对象 {key,type,side,...} 或 null；仅依赖这些只读字段。
 * 返回合法落点数组 [[dx,dy], ...]，含可吃对方子的落点。
 */

const inBoard = (x, y) => x >= 0 && x <= 8 && y >= 0 && y <= 9;

// 九宫横向范围按阵营：红仕/帅 x∈[3,5]，黑仕/帅同；纵向按阵营半场。
function inPalace(side, x, y) {
  if (x < 3 || x > 5) return false;
  return side === 1 ? y >= 7 : y <= 2;
}

/** 车：直线任意格，遇子即止，可吃首个对方子。 */
function rook(x, y, side, board) {
  const out = [];
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (const [dx, dy] of dirs) {
    let nx = x + dx, ny = y + dy;
    while (inBoard(nx, ny)) {
      const target = board[ny][nx];
      if (!target) {
        out.push([nx, ny]);
      } else {
        if (target.side !== side) out.push([nx, ny]);
        break;
      }
      nx += dx; ny += dy;
    }
  }
  return out;
}

/** 马：八方向跳，蹩马腿（贴近的腿位有子则不能跳）。 */
function horse(x, y, side, board) {
  const out = [];
  // [落点dx,落点dy, 腿位dx,腿位dy]
  const legs = [
    [1, -2, 0, -1], [2, -1, 1, 0], [2, 1, 1, 0], [1, 2, 0, 1],
    [-1, 2, 0, 1], [-2, 1, -1, 0], [-2, -1, -1, 0], [-1, -2, 0, -1],
  ];
  for (const [tx, ty, lx, ly] of legs) {
    const nx = x + tx, ny = y + ty;
    if (!inBoard(nx, ny)) continue;
    if (board[y + ly][x + lx]) continue; // 蹩马腿
    const target = board[ny][nx];
    if (!target || target.side !== side) out.push([nx, ny]);
  }
  return out;
}

/** 相/象：田字，塞象眼，不能过河。 */
function elephant(x, y, side, board) {
  const out = [];
  const diag = [[2, 2], [2, -2], [-2, 2], [-2, -2]];
  for (const [dx, dy] of diag) {
    const nx = x + dx, ny = y + dy;
    if (!inBoard(nx, ny)) continue;
    if (side === 1 && ny < 5) continue; // 红相不过河
    if (side === -1 && ny > 4) continue; // 黑象不过河
    if (board[y + dy / 2][x + dx / 2]) continue; // 塞象眼
    const target = board[ny][nx];
    if (!target || target.side !== side) out.push([nx, ny]);
  }
  return out;
}

/** 仕/士：九宫内斜走一格。 */
function advisor(x, y, side, board) {
  const out = [];
  for (const [dx, dy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const nx = x + dx, ny = y + dy;
    if (!inBoard(nx, ny)) continue;
    if (!inPalace(side, nx, ny)) continue;
    const target = board[ny][nx];
    if (!target || target.side !== side) out.push([nx, ny]);
  }
  return out;
}

/** 帅/将：九宫内直走一格；并可沿直线飞将（照面）吃对方老将。 */
function king(x, y, side, board) {
  const out = [];
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const nx = x + dx, ny = y + dy;
    if (!inBoard(nx, ny)) continue;
    if (!inPalace(side, nx, ny)) continue;
    const target = board[ny][nx];
    if (!target || target.side !== side) out.push([nx, ny]);
  }
  // 飞将：同列两王之间无子阻隔时可直接吃对方王
  let step = side === 1 ? -1 : 1;
  let ny = y + step;
  while (inBoard(x, ny)) {
    const target = board[ny][x];
    if (target) {
      if (target.type === "j" && target.side !== side) out.push([x, ny]);
      break;
    }
    ny += step;
  }
  return out;
}

/** 炮：空线平移；吃子需隔恰好一个炮架。 */
function cannon(x, y, side, board) {
  const out = [];
  const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (const [dx, dy] of dirs) {
    let nx = x + dx, ny = y + dy;
    let jumped = false;
    while (inBoard(nx, ny)) {
      const target = board[ny][nx];
      if (!jumped) {
        if (!target) {
          out.push([nx, ny]); // 平移落点
        } else {
          jumped = true; // 遇到炮架
        }
      } else if (target) {
        if (target.side !== side) out.push([nx, ny]); // 隔一子吃
        break;
      }
      nx += dx; ny += dy;
    }
  }
  return out;
}

/** 兵/卒：未过河只向前，过河可横移；不能后退。 */
function pawn(x, y, side, board) {
  const out = [];
  const forward = side === 1 ? -1 : 1;
  // 向前
  const fy = y + forward;
  if (inBoard(x, fy)) {
    const target = board[fy][x];
    if (!target || target.side !== side) out.push([x, fy]);
  }
  // 过河后可左右
  const crossed = side === 1 ? y <= 4 : y >= 5;
  if (crossed) {
    for (const nx of [x - 1, x + 1]) {
      if (!inBoard(nx, y)) continue;
      const target = board[y][nx];
      if (!target || target.side !== side) out.push([nx, y]);
    }
  }
  return out;
}

const GENERATORS = { c: rook, m: horse, x: elephant, s: advisor, j: king, p: cannon, z: pawn };

/**
 * 生成某棋子在 (x,y) 的全部合法落点。
 * @returns {Array<[number,number]>}
 */
export function legalMoves(type, x, y, side, board) {
  const gen = GENERATORS[type];
  return gen ? gen(x, y, side, board) : [];
}

/** 找出某方老将坐标（未找到返回 null）。 */
export function findKing(side, board) {
  for (let y = 0; y <= 9; y++) {
    for (let x = 0; x <= 8; x++) {
      const p = board[y][x];
      if (p && p.type === "j" && p.side === side) return [x, y];
    }
  }
  return null;
}

/** 判断某方是否处于被将军状态。 */
export function isInCheck(side, board) {
  const king = findKing(side, board);
  if (!king) return true; // 王不在视为已输
  const [kx, ky] = king;
  const enemy = -side;
  for (let y = 0; y <= 9; y++) {
    for (let x = 0; x <= 8; x++) {
      const p = board[y][x];
      if (p && p.side === enemy) {
        const moves = legalMoves(p.type, x, y, enemy, board);
        if (moves.some(([mx, my]) => mx === kx && my === ky)) return true;
      }
    }
  }
  return false;
}
