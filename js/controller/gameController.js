/**
 * gameController.js —— 装配 domain 状态、view 渲染与输入
 *
 * 职责：回合管理、选中/落点高亮、走子提交、AI 应招、悔棋、重开、提示、胜负与消息。
 * 不直接操作引擎（Engine/），完全独立。
 */

import { Board } from "../domain/board.js";
import { moveText } from "../domain/notation.js";
import { BoardView } from "../view/boardView.js";
import { PieceView, MoveHintLayer, LastMoveLayer } from "../view/pieceView.js";
import { PointerInput } from "../view/touch.js";
import { pointToCell } from "../view/geometry.js";
import { AIService } from "./aiService.js";

// 玩家执红（1），AI 执黑（-1）
const HUMAN = 1;
const AI = -1;

export class GameController {
  /**
   * @param {object} els DOM 引用 {board, pieceLayer, hintLayer, moves, msg, hintBtn, undoBtn, restartBtn, trainBtn}
   * @param {{depth?:number}} [opts]
   */
  constructor(els, opts = {}) {
    this.els = els;
    this.board = new Board();
    this.ai = new AIService({ depth: opts.depth ?? 3, workerFactory: opts.workerFactory ?? null, timeMs: opts.timeMs ?? 0 });

    this.pieceViews = new Map(); // key = `${x},${y}` -> PieceView
    this.selected = null; // {x,y,view,moves}
    this.busy = false; // AI 思考中锁定输入
    this.over = false;

    this.boardView = new BoardView(els.lineLayer);
    this.hints = new MoveHintLayer(els.hintLayer);
    this.lastMove = new LastMoveLayer(els.lastMoveLayer);
    this.input = new PointerInput(els.board, (px, py) => this.handlePress(px, py));

    this._bindButtons();
    this._resize();
    window.addEventListener("resize", () => this._resize());

    this.renderAll();
    this.say("红方先行");
  }

  /* ---------- 渲染 ---------- */

  _readSize() {
    const w = this.els.board.clientWidth || 320;
    const h = this.els.board.clientHeight || (w * 10 / 8);
    return { width: w, height: h };
  }

  _resize() {
    this.size = this._readSize();
    for (const view of this.pieceViews.values()) view.setSize(this.size);
    this.hints.show(this.selected?.moves ?? [], this.size);
    this.lastMove.refresh(this.size);
    this.renderAll();
  }

  _viewAt(x, y) {
    return this.pieceViews.get(`${x},${y}`);
  }

  renderAll() {
    // 清掉旧视图，按当前棋盘重建（重开/悔棋后保持一致）
    this.pieceViews.forEach((v) => v.remove());
    this.pieceViews.clear();
    for (let y = 0; y < 10; y++) {
      for (let x = 0; x < 9; x++) {
        const p = this.board.at(x, y);
        if (!p) continue;
        const view = new PieceView(this.els.pieceLayer, p, this.size);
        view.place(x, y);
        this.pieceViews.set(`${x},${y}`, view);
      }
    }
  }

  refreshMoveList() {
    const ol = this.els.moves;
    ol.innerHTML = "";
    this.board.history.forEach((h, i) => {
      const li = document.createElement("li");
      li.className = h.turn === 1 ? "red" : "black";
      li.textContent = `${i + 1}. ${moveText(h.moved, h.from[0], h.from[1], h.to[0], h.to[1])}`;
      ol.appendChild(li);
    });
    ol.scrollTop = ol.scrollHeight;
  }

  say(text, state = "") {
    this.els.msg.textContent = text;
    this.els.msg.classList.toggle("thinking", state === "thinking");
    this.els.msg.classList.toggle("over", state === "over");
  }

  /* ---------- 输入 ---------- */

  handlePress(px, py) {
    if (this.over || this.busy) return;
    if (this.board.turn !== HUMAN) return;

    const cell = pointToCell(px, py, this.size.width, this.size.height);
    if (!cell) return;
    const { x, y } = cell;
    const piece = this.board.at(x, y);

    // 已选中 → 尝试走子
    if (this.selected) {
      const canMove = this.selected.moves.some(([mx, my]) => mx === x && my === y);
      if (canMove) {
        this.commitMove(this.selected.x, this.selected.y, x, y);
        return;
      }
      // 点到己方另一子 → 改选
      if (piece && piece.side === HUMAN) {
        this.select(x, y);
        return;
      }
      // 点空/不可落点 → 取消选中
      this.clearSelection();
      return;
    }

    if (piece && piece.side === HUMAN) this.select(x, y);
  }

  select(x, y) {
    this.clearSelection();
    const moves = this.board.movesFor(x, y);
    if (moves.length === 0) return;
    const view = this._viewAt(x, y);
    view?.setSelected(true);
    this.selected = { x, y, view, moves };
    this.hints.show(moves, this.size);
  }

  clearSelection() {
    this.selected?.view?.setSelected(false);
    this.selected = null;
    this.hints.clear();
  }

  /* ---------- 走子 / AI ---------- */

  /** 走子后同步视图：移动棋子、移除被吃子；from/to 为格子坐标。 */
  _syncView(from, to) {
    const [fx, fy] = from, [tx, ty] = to;
    const movedView = this._viewAt(fx, fy);
    const capturedView = this._viewAt(tx, ty);
    capturedView?.remove();
    this.pieceViews.delete(`${tx},${ty}`);
    this.pieceViews.delete(`${fx},${fy}`);
    movedView?.place(tx, ty);
    if (movedView) this.pieceViews.set(`${tx},${ty}`, movedView);
  }

  commitMove(fx, fy, tx, ty) {
    const result = this.board.move(fx, fy, tx, ty);
    if (!result) return;

    this._syncView([fx, fy], [tx, ty]);
    this.lastMove.show([fx, fy], [tx, ty], this.size);
    this.clearSelection();
    this.refreshMoveList();

    if (this.checkTerminal()) return;
    this.say("AI 思考中…", "thinking");
    this.busy = true;
    this.ai.calculate(this.board.board, AI).then((best) => {
      this.busy = false;
      if (!best) { this.finish("黑方无路可走，红方胜！"); return; }
      const r = this.board.move(...best.from, ...best.to);
      if (!r) return;
      this._syncView(best.from, best.to);
      this.lastMove.show(best.from, best.to, this.size);
      this.clearSelection();
      this.refreshMoveList();
      if (this.checkTerminal()) return;
      this.say("轮到红方");
    });
  }

  /**
   * 检查刚走完一方后，另一方是否终局；返回是否已结束。
   * 胜方 = 刚走完的一方（this.board.turn 此刻为刚走完一方切换前的一方）。
   */
  checkTerminal() {
    // 三次重复局面判和
    if (this.board.repetitionCount() >= 3) {
      this.finish("双方重复走子，判和！");
      return true;
    }
    const next = -this.board.turn; // 待走方
    if (this.board.isTerminal(next)) {
      const winner = this.board.turn === 1 ? "红方" : "黑方";
      this.finish(this.board.inCheck(next) ? `${winner}将死对手，胜！` : `${winner}困毙对手，胜！`);
      return true;
    }
    if (this.board.inCheck(next)) {
      this.say(next === HUMAN ? "将军！请应将" : "将军！");
    }
    return false;
  }

  finish(msg) {
    this.over = true;
    this.busy = false;
    this.ai.cancel();
    this.say(msg, "over");
  }

  /* ---------- 按钮 ---------- */

  _bindButtons() {
    this.els.undoBtn?.addEventListener("click", () => this.undo());
    this.els.restartBtn?.addEventListener("click", () => this.restart());
    this.els.hintBtn?.addEventListener("click", () => this.hint());
    this.els.trainBtn?.addEventListener("click", () => this.train());
  }

  undo() {
    if (this.busy) return;
    this.ai.cancel(); // 丢弃在途 AI 结果
    // 撤两步：AI 一步 + 玩家一步，回到玩家回合
    const a = this.board.undo();
    if (!a) return;
    if (this.board.turn === AI) this.board.undo();
    this.over = false;
    this.busy = false;
    this.clearSelection();
    this.lastMove.clear();
    this.renderAll();
    this.refreshMoveList();
    this.say("已悔棋，轮到红方");
  }

  restart() {
    this.ai.cancel(); // 丢弃在途 AI 结果
    this.board.reset();
    this.over = false;
    this.busy = false;
    this.clearSelection();
    this.lastMove.clear();
    this.renderAll();
    this.refreshMoveList();
    this.say("红方先行");
  }

  /** 提示：给出当前玩家的最佳着法（高亮短暂提示）。 */
  hint() {
    if (this.over || this.busy || this.board.turn !== HUMAN) return;
    this.ai.calculate(this.board.board, HUMAN).then((best) => {
      if (!best) return;
      const [fx, fy] = best.from;
      this.select(fx, fy);
    });
  }

  /** 训练：双方自动对弈到终局或上限，仅调试用。 */
  train(maxSteps = 60) {
    if (this.busy) return;
    this.over = false;
    const auto = () => {
      const side = this.board.turn;
      this.ai.calculate(this.board.board, side).then((mv) => {
        if (!mv || this.board.history.length > maxSteps) { this.say("训练结束"); return; }
        const r = this.board.move(...mv.from, ...mv.to);
        if (!r) { this.say("训练结束"); return; }
        this._syncView(mv.from, mv.to);
        this.lastMove.show(mv.from, mv.to, this.size);
        this.refreshMoveList();
        if (this.checkTerminal()) return;
        auto();
      });
    };
    auto();
  }
}
