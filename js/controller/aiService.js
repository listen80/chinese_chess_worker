/**
 * aiService.js —— AI 调度（controller 与搜索引擎之间的薄封装）
 *
 * 优先把搜索卸载到独立 Worker 后台线程，避免长搜索阻塞主线程交互；
 * Worker 构造失败、运行报错或消息发送失败时，回退主线程同步搜索兜底，
 * 保证极端情况下仍能出着法。接口不变：calculate(board, side) → Promise<best>。
 *
 * 停止（cancel）：内部代次令牌递增使旧回调失效。Worker 是单线程，同步搜索
 * 跑完前收不到下一条消息，无法靠消息中途打断——因此在途搜索直接 terminate()
 * 销毁后台线程，下次计算再惰性重建；空闲时保留 Worker，仅发 reset 清空置换表。
 * 被终止的在途 Promise 会被强制 resolve(null)，避免控制器 busy 状态挂起。
 */

import { searchBest, TranspositionTable } from "../domain/engine.js";

export class AIService {
  /**
   * @param {{depth?:number, workerFactory?:(() => Worker|null), timeMs?:number}} [opts]
   */
  constructor({ depth = 3, workerFactory = null, timeMs = 0 } = {}) {
    this.depth = depth;
    this.workerFactory = workerFactory;
    this.timeMs = timeMs;
    this.cache = new TranspositionTable();
    this._token = 0; // 代次令牌：递增使旧回调失效
    this.worker = null; // 惰性创建的 Worker 实例
    this._workerBusy = false; // 是否有在途 Worker 搜索
    this._pending = null; // 在途 Promise 的 resolve，cancel 时强制置 null
  }

  /** 惰性取 Worker；工厂缺失或构造失败返回 null（回退主线程）。 */
  _ensureWorker() {
    if (!this.worker && this.workerFactory) {
      try { this.worker = this.workerFactory(); } catch { this.worker = null; }
    }
    return this.worker;
  }

  /** 停止接口：作废在途搜索，清空缓存；忙碌则终止 Worker，空闲仅清置换表。 */
  cancel() {
    this._token += 1;
    this.cache.clear();

    // 强制结束在途 Promise，避免控制器 busy 挂起
    if (this._pending) {
      const resolve = this._pending;
      this._pending = null;
      resolve(null);
    }

    if (this.worker) {
      if (this._workerBusy) {
        // 在途同步搜索无法被消息打断，直接销毁线程；下次计算再重建
        this.worker.terminate();
        this.worker = null;
      } else {
        this.worker.postMessage({ type: "reset" });
      }
    }
    this._workerBusy = false;
  }

  /** 释放 Worker（页面销毁时调用）。 */
  dispose() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this._pending = null;
    this._workerBusy = false;
  }

  /**
   * 计算最佳着法。
   * @param {Array} board 棋盘二维数组
   * @param {1|-1} side 行动方
   * @returns {Promise<{from:[x,y],to:[x,y],value:number}|null>} 已取消时 resolve(null)
   */
  calculate(board, side) {
    const token = ++this._token;
    if (this._ensureWorker()) return this._viaWorker(board, side, token);
    return this._searchMain(board, side, token);
  }

  /** 主线程同步搜索包一层 Promise，先让出一帧刷新 UI；令牌失效则返回 null。 */
  _searchMain(board, side, token) {
    return new Promise((resolve) => {
      setTimeout(() => {
        if (token !== this._token) { resolve(null); return; }
        const best = searchBest(board, side, this.depth, { cache: this.cache, timeMs: this.timeMs });
        resolve(token === this._token ? best : null);
      }, 30);
    });
  }

  _viaWorker(board, side, token) {
    return new Promise((resolve) => {
      const worker = this.worker;
      this._workerBusy = true;
      this._pending = resolve;

      const cleanup = () => {
        if (this._pending === resolve) this._pending = null;
        this._workerBusy = false;
        worker.removeEventListener("message", onMsg);
      };
      const done = (value) => {
        cleanup();
        resolve(token === this._token ? value : null);
      };
      // Worker 报错或消息发不出去：终止坏线程、置空待下次重建，回退主线程兜底
      const fallback = () => {
        cleanup();
        try { worker.terminate(); } catch { /* 已终止亦可 */ }
        this.worker = null;
        resolve(this._searchMain(board, side, token));
      };
      const onMsg = (e) => done(e.data);
      const onErr = () => fallback();

      worker.addEventListener("message", onMsg);
      worker.addEventListener("error", onErr, { once: true });
      try {
        worker.postMessage({ type: "search", board, side, depth: this.depth, timeMs: this.timeMs });
      } catch {
        fallback();
      }
    });
  }
}
