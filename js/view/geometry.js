/**
 * geometry.js —— 棋盘网格几何（view 与触摸共用，纯计算无副作用）
 *
 * 棋盘 9 列 × 10 行的线交叉点布局。容器为宽 W、高 H（H = W * 10/9），
 * 横向步距 sx = W/(COLS-1)，纵向步距 sy = H/(ROWS-1)，边点贴容器边缘。
 */

export const COLS = 9;
export const ROWS = 10;

/**
 * 由容器像素尺寸得到步距与内边距。
 * 四周留 padding，使边点棋子完整落在容器内；可用网格区域为 (pad, pad) ~ (W-pad, H-pad)。
 */
export function layout(width, height) {
  const w = width || 320;
  const h = height || (w * ROWS / (COLS - 1));
  const padX = w * 0.075;
  const padY = h * 0.075;
  return {
    spaceX: (w - padX * 2) / (COLS - 1),
    spaceY: (h - padY * 2) / (ROWS - 1),
    padX, padY,
    width: w,
    height: h,
  };
}

/**
 * 把指针像素坐标换算为最近的格子坐标。
 * @returns {{x:number,y:number}|null} 落在点附近容差内才返回，否则 null
 */
export function pointToCell(px, py, width, height) {
  const { spaceX, spaceY, padX, padY } = layout(width, height);
  const x = Math.round((px - padX) / spaceX);
  const y = Math.round((py - padY) / spaceY);
  if (x < 0 || x > COLS - 1 || y < 0 || y > ROWS - 1) return null;
  const dx = px - (padX + x * spaceX);
  const dy = py - (padY + y * spaceY);
  if (Math.abs(dx) > spaceX * 0.5 || Math.abs(dy) > spaceY * 0.5) return null;
  return { x, y };
}

/** 格子坐标 → 棋子圆心像素坐标。 */
export function cellToPixel(x, y, width, height) {
  const { spaceX, spaceY, padX, padY } = layout(width, height);
  return { px: padX + x * spaceX, py: padY + y * spaceY };
}
