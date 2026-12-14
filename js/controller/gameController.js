/**
 * gameController.js —— 装配 domain 状态、view 渲染与输入
 *
 * 职责：回合管理、选中/落点高亮、走子提交、AI 应招、悔棋、重开、提示、胜负与消息。
 * 不直接操作引擎（Engine/），完全独立。
 */

import { Board } from "../domain/board.js";
import { moveText } from "../domain/notation.js";
import { openingMove } from "../domain/opening.js";
import { BoardView } from "../view/boardView.js";
import { PieceView, MoveHintLayer, LastMoveLayer } from "../view/pieceView.js";
import { PointerInput } from "../view/touch.js";
import { pointToCell } from "../view/geometry.js";
import { AIService } from "./aiService.js";
import { blip } from "./sound.js";

export class GameController {
  /**
   * @param {object} els DOM 引用
   * @param {{depth?:number, humanSide?:1|-1}} [opts]
   */
  constructor(els, opts = {}) {
    this.els = els;
    this.board = new Board();
    this.ai = new AIService({ depth: opts.depth ?? 3, workerFactory: opts.workerFactory ?? null, timeMs: opts.timeMs ?? 0 });

    // 玩家执红(1)先行 / 执黑(-1)后手；AI 为另一方
    this.humanSide = opts.humanSide === -1 ? -1 : 1;
    this.aiSide = -this.humanSide;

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
    this._syncSideButtons();
    this.say(this.humanSide === 1 ? "红方先行" : "黑方先行，AI 执红");
    // 玩家执黑时，AI（红方）先行
    if (this.humanSide === -1) this._aiMove();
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
    if (this.board.turn !== this.humanSide) return;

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
      if (piece && piece.side === this.humanSide) {
        this.select(x, y);
        return;
      }
      // 点空/不可落点 → 取消选中
      this.clearSelection();
      return;
    }

    if (piece && piece.side === this.humanSide) this.select(x, y);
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

  /** 落子并刷新视图/棋谱/提示音；record 为 Board.move 返回值。 */
  _applyMove(from, to, record) {
    this._syncView(from, to);
    this.lastMove.show(from, to, this.size);
    this.clearSelection();
    this.refreshMoveList();
    blip(record.captured ? "capture" : "move");
  }

  commitMove(fx, fy, tx, ty) {
    const result = this.board.move(fx, fy, tx, ty);
    if (!result) return;

    this._applyMove([fx, fy], [tx, ty], result);

    if (this.checkTerminal()) return;
    this._aiMove();
  }

  /** AI 应招：开局阶段先用轻量开局偏好，否则走搜索引擎。 */
  _aiMove() {
    this.say(this.aiSide === 1 ? "红方思考中…" : "黑方思考中…", "thinking");
    this.busy = true;

    const book = openingMove(this.board.board, this.aiSide, this.board.legalMovesOf(this.aiSide));
    if (book) {
      const record = this.board.move(...book.from, ...book.to);
      if (record) {
        this.busy = false;
        this._applyMove(book.from, book.to, record);
        if (this.checkTerminal()) return;
        this.say(this.humanSide === 1 ? "轮到红方" : "轮到黑方");
        return;
      }
    }

    this.ai.calculate(this.board.board, this.aiSide).then((best) => {
      this.busy = false;
      if (!best) {
        this.finish(this.humanSide === 1 ? "黑方无路可走，红方胜！" : "红方无路可走，黑方胜！");
        return;
      }
      const r = this.board.move(...best.from, ...best.to);
      if (!r) return;
      this._applyMove(best.from, best.to, r);
      if (this.checkTerminal()) return;
      this.say(this.humanSide === 1 ? "轮到红方" : "轮到黑方");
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
      this.say(next === this.humanSide ? "将军！请应将" : "将军！");
      blip("check");
    }
    return false;
  }

  finish(msg) {
    this.over = true;
    this.busy = false;
    this.ai.cancel();
    this.say(msg, "over");
    blip("win");
  }

  /* ---------- 按钮 ---------- */

  _bindButtons() {
    this.els.undoBtn?.addEventListener("click", () => this.undo());
    this.els.restartBtn?.addEventListener("click", () => this.restart());
    this.els.hintBtn?.addEventListener("click", () => this.hint());
    this.els.trainBtn?.addEventListener("click", () => this.train());
    this.els.resignBtn?.addEventListener("click", () => this.resign());
    this.els.exportBtn?.addEventListener("click", () => this.exportRecord());
    this.els.redBtn?.addEventListener("click", () => this.restart(1));
    this.els.blackBtn?.addEventListener("click", () => this.restart(-1));
  }

  undo() {
    if (this.busy) return;
    this.ai.cancel(); // 丢弃在途 AI 结果
    // 撤两步：AI 一步 + 玩家一步，回到玩家回合
    const a = this.board.undo();
    if (!a) return;
    if (this.board.turn === this.aiSide) this.board.undo();
    this.over = false;
    this.busy = false;
    this.clearSelection();
    this.lastMove.clear();
    this.renderAll();
    this.refreshMoveList();
    this.say(this.humanSide === 1 ? "已悔棋，轮到红方" : "已悔棋，轮到黑方");
  }

  /**
   * 重开；可切换执子方。
   * @param {1|-1} [side] 不传则沿用当前执子方
   */
  restart(side) {
    if (side === 1 || side === -1) {
      this.humanSide = side;
      this.aiSide = -side;
    }
    this.ai.cancel(); // 丢弃在途 AI 结果
    this.board.reset();
    this.over = false;
    this.busy = false;
    this.clearSelection();
    this.lastMove.clear();
    this.renderAll();
    this.refreshMoveList();
    this._syncSideButtons();
    this.say(this.humanSide === 1 ? "红方先行" : "黑方先行，AI 执红");
    if (this.humanSide === -1) this._aiMove();
  }

  /** 提示：给出当前玩家的最佳着法（高亮短暂提示）。 */
  hint() {
    if (this.over || this.busy || this.board.turn !== this.humanSide) return;
    this.ai.calculate(this.board.board, this.humanSide).then((best) => {
      if (!best) return;
      const [fx, fy] = best.from;
      this.select(fx, fy);
    });
  }

  /** 玩家认输。 */
  resign() {
    if (this.over) return;
    this.finish(this.humanSide === 1 ? "你认输，黑方胜！" : "你认输，红方胜！");
  }

  /** 导出棋谱为 txt。 */
  exportRecord() {
    if (this.board.history.length === 0) {
      this.say("暂无棋谱可导出");
      return;
    }
    const lines = this.board.history.map((h, i) =>
      `${i + 1}. ${moveText(h.moved, h.from[0], h.from[1], h.to[0], h.to[1])}`
    );
    const text = `中国象棋棋谱\n执${this.humanSide === 1 ? "红" : "黑"}\n共 ${this.board.history.length} 手\n\n${lines.join("\n")}`;
    const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "chinese-chess-record.txt";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(a.href);
  }

  /** 同步执子方按钮高亮态。 */
  _syncSideButtons() {
    this.els.redBtn?.classList.toggle("active", this.humanSide === 1);
    this.els.blackBtn?.classList.toggle("active", this.humanSide === -1);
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
