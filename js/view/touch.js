/**
 * touch.js —— 指针输入归一化（鼠标 / 触摸统一）
 *
 * 使用 Pointer Events，浏览器自动覆盖鼠标、触屏、触控笔。
 * 回调给出相对容器的像素坐标；坐标换算到格子由 controller 调 geometry 完成。
 * 移动端阻止默认触摸滚动/缩放选中，保证棋盘可点。
 */

export class PointerInput {
  /**
   * @param {HTMLElement} el 棋盘容器
   * @param {(px:number, py:number)=>void} onPress 落点回调（容器内像素）
   */
  constructor(el, onPress) {
    this.el = el;
    this.onPress = onPress;
    this._bound = this.handle.bind(this);

    el.addEventListener("pointerdown", this._bound);
    // 阻止双指缩放与页面滚动把手势吃掉
    el.style.touchAction = "manipulation";
    el.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  handle(e) {
    e.preventDefault();
    const rect = this.el.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    this.onPress(px, py);
  }

  destroy() {
    this.el.removeEventListener("pointerdown", this._bound);
  }
}
