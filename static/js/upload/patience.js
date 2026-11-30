/**
 * 上传重传「耐心」值。
 *
 * 分片上传任务与多文件上传任务各维护一个耐心值：上传成功时增长，
 * 上传失败时下降。耐心值非负时允许重传，耗尽后任务失败。
 */

export class Patience {
  /**
   * @param {number} initial 初始耐心值。
   * @param {number} maximum 耐心值上限。
   */
  constructor(initial, maximum) {
    const limit = Number.isFinite(maximum) ? Math.max(0, maximum) : 0;
    const start = Number.isFinite(initial) ? Math.max(0, initial) : 0;
    this.maximum = limit;
    this.value = Math.min(start, limit);
  }

  /**
   * 剩余耐心值。
   *
   * @returns {number} 当前耐心值，可能为负数。
   */
  get remaining() {
    return this.value;
  }

  /**
   * 耐心值是否已耗尽（为负）。
   *
   * @returns {boolean} 是否为负。
   */
  get isNegative() {
    return this.value < 0;
  }

  /**
   * 增加耐心值，超过上限时保持不变。
   *
   * @param {number} [amount] 增量，非正数或非法值视为不增加。
   * @returns {number} 增加后的耐心值。
   */
  increase(amount = 1) {
    const delta = Number.isFinite(amount) && amount > 0 ? amount : 0;
    this.value = Math.min(this.maximum, this.value + delta);
    return this.value;
  }

  /**
   * 减少耐心值，允许降为负数。
   *
   * @param {number} [amount] 减量。
   * @returns {number} 减少后的耐心值。
   */
  decrease(amount = 1) {
    const delta = Number.isFinite(amount) && amount > 0 ? amount : 0;
    this.value -= delta;
    return this.value;
  }
}
