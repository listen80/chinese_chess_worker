/**
 * boardView.js —— 棋盘线 / 九宫 / 炮位象位标记 / 楚河汉界（DOM/SVG 渲染）
 * 只负责静态盘面，不管理棋子。
 */

import { COLS, ROWS } from "./geometry.js";

const SVG_NS = "http://www.w3.org/2000/svg";

function el(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// SVG viewBox 用 0..100 横向、0..(100*10/8) 纵向，与容器宽高比一致。
const VW = 100;
const VH = 100 * ROWS / (COLS - 1);
const PAD = 7.5; // 与 geometry 内边距比例一致
const SX = (VW - PAD * 2) / (COLS - 1);
const SY = (VH - PAD * 2) / (ROWS - 1);
const OX = PAD;
const OY = PAD;

export class BoardView {
  /**
   * @param {HTMLElement} layer 棋盘线层容器（#lines）
   */
  constructor(layer) {
    this.layer = layer;
    this.svg = el("svg", { class: "board-svg", viewBox: `0 0 ${VW} ${VH}`, preserveAspectRatio: "none" });
    layer.appendChild(this.svg);
    this.draw();
  }

  /** 盘面用相对坐标绘制，实际像素由 CSS 拉伸。 */
  draw() {
    const svg = this.svg;
    svg.innerHTML = "";

    // 横线 10 条、竖线 9 条
    for (let y = 0; y < ROWS; y++) {
      svg.appendChild(el("line", { x1: OX, y1: OY + y * SY, x2: VW - OX, y2: OY + y * SY, class: "grid-line" }));
    }
    for (let x = 0; x < COLS; x++) {
      svg.appendChild(el("line", { x1: OX + x * SX, y1: OY, x2: OX + x * SX, y2: VH - OY, class: "grid-line" }));
    }

    // 九宫斜线（上黑 y0-2，下红 y7-9）
    const palace = [
      [3, 0, 5, 2], [5, 0, 3, 2],
      [3, 7, 5, 9], [5, 7, 3, 9],
    ];
    for (const [x1, y1, x2, y2] of palace) {
      svg.appendChild(el("line", {
        x1: OX + x1 * SX, y1: OY + y1 * SY, x2: OX + x2 * SX, y2: OY + y2 * SY, class: "grid-line",
      }));
    }

    // 炮位 / 兵卒位 角标
    for (const [x, y] of this.cornerMarks()) this.drawCorner(x, y);

    // 楚河汉界（位于上下半场之间，y=4.5）
    const river = el("text", { x: VW / 2, y: OY + 4.5 * SY, class: "river-text", "text-anchor": "middle", "dominant-baseline": "middle" });
    river.textContent = "楚 河        漢 界";
    svg.appendChild(river);
  }

  cornerMarks() {
    const pts = [];
    for (const [x, y] of [[2, 1], [6, 1], [2, 8], [6, 8]]) pts.push([x, y]);
    for (const x of [0, 2, 4, 6, 8]) pts.push([x, 3], [x, 6]);
    return pts;
  }

  drawCorner(x, y) {
    const g = this.svg;
    const len = SX * 0.16;
    const ox = OX + x * SX;
    const oy = OY + y * SY;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      if ((x === 0 && sx === -1) || (x === 8 && sx === 1)) continue;
      if ((y === 0 && sy === -1) || (y === 9 && sy === 1)) continue;
      g.appendChild(el("line", { x1: ox + sx * len, y1: oy, x2: ox, y2: oy + sy * len, class: "grid-mark" }));
    }
  }
}
