/**
 * main.js —— 应用入口：取 DOM、装配控制器。
 * 独立于自研 Canvas 引擎，仅使用 DOM 交互。
 */

import { GameController } from "./controller/gameController.js";

const els = {
  board: document.getElementById("container"),
  lineLayer: document.getElementById("lines"),
  pieceLayer: document.getElementById("mans"),
  hintLayer: document.getElementById("hints"),
  lastMoveLayer: document.getElementById("lastmove"),
  moves: document.getElementById("moves"),
  msg: document.getElementById("msg"),
  hintBtn: document.getElementById("hint"),
  undoBtn: document.getElementById("undo"),
  restartBtn: document.getElementById("restart"),
  trainBtn: document.getElementById("train"),
  resignBtn: document.getElementById("resign"),
  exportBtn: document.getElementById("export"),
  redBtn: document.getElementById("side-red"),
  blackBtn: document.getElementById("side-black"),
};

// 搜索优先放到独立 Worker 后台线程，避免长搜索阻塞 UI；用工厂惰性创建，
// 停止在途搜索时可 terminate 并在下次计算时重建；构造失败则回退主线程
const workerFactory = () => {
  try {
    return new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  } catch (err) {
    return null;
  }
};

// 搜索深度：可按设备性能调整；timeMs 为单步搜索时限护栏（0 表示不限）
new GameController(els, { depth: 3, workerFactory, timeMs: 1500 });
