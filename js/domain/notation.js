/**
 * notation.js —— 中文着法记录（纯逻辑）
 *
 * 红方用汉字数字 一~九（从红方右手起算），黑方用阿拉伯数字 1~9。
 * 方向：进=向前（向对方底线），退=向后，平=横向。
 */

const RED_NUM = ["一", "二", "三", "四", "五", "六", "七", "八", "九"];
const BLACK_NUM = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

/**
 * 生成一步棋的中文描述。
 * @param {object} moved 走子棋子 {type,side,name}
 * @param {number} fx 原列
 * @param {number} fy 原行
 * @param {number} tx 目标列
 * @param {number} ty 目标行
 * @returns {string} 例： 炮二平五 / 马8进7
 */
export function moveText(moved, fx, fy, tx, ty) {
  const nums = moved.side === 1 ? RED_NUM : BLACK_NUM;
  // 列号：红方从右到左记 一~九（列 8→0），黑方从左到右记 1~9（列 0→8）
  const colLabel = (x) => (moved.side === 1 ? nums[8 - x] : nums[x]);
  const name = moved.name;

  const isStraight = moved.type === "c" || moved.type === "p" || moved.type === "z";
  const isDiag = moved.type === "m" || moved.type === "x" || moved.type === "s";

  let action;
  if (ty < fy) {
    action = moved.side === 1 ? "进" : "退";
  } else if (ty > fy) {
    action = moved.side === 1 ? "退" : "进";
  } else {
    action = "平";
  }

  let suffix;
  if (action === "平") {
    suffix = colLabel(tx);
  } else if (isStraight) {
    // 直走类按步数记
    suffix = nums[Math.abs(ty - fy) - 1];
  } else {
    // 斜走类（马/相/仕）记目标列
    suffix = colLabel(tx);
  }

  return `${name}${colLabel(fx)}${action}${suffix}`;
}
