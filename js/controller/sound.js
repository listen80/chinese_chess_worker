/**
 * sound.js —— 轻量提示音（无外部素材，WebAudio 振荡器合成）
 *
 * 懒初始化：首次用户手势后才创建 AudioContext，避免浏览器自动播放限制报错；
 * 环境不支持时静默降级，不影响对局。
 */

let ctx = null;

function audioCtx() {
  try {
    if (!ctx && window.AudioContext) ctx = new window.AudioContext();
    if (ctx && ctx.state === "suspended") ctx.resume();
    return ctx;
  } catch (err) {
    return null;
  }
}

/**
 * 播放一声短提示音。
 * @param {"move"|"capture"|"win"|"check"} kind 音型
 */
export function blip(kind = "move") {
  const ac = audioCtx();
  if (!ac) return;

  const freq = { move: 440, capture: 300, check: 520, win: 660 }[kind] || 440;
  const dur = kind === "win" ? 0.22 : 0.08;

  const osc = ac.createOscillator();
  const gain = ac.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(freq, ac.currentTime);
  if (kind === "capture") osc.frequency.exponentialRampToValueAtTime(200, ac.currentTime + dur);

  gain.gain.setValueAtTime(0.08, ac.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);

  osc.connect(gain);
  gain.connect(ac.destination);
  osc.start();
  osc.stop(ac.currentTime + dur);
}
