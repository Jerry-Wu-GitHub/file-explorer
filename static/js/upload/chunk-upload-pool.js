/**
 * 分片并发上传工作池。
 *
 * 按固定并发度上传会话中缺失的分片，并维护本次分片上传任务的耐心值：
 * 分片成功时耐心值增加；失败时减少并将该分片重新放到队首优先重传。耐心值
 * 为负时暂停派发新分片，等待在途分片成功回补。若所有请求结束且耐心值仍为
 * 负，则本次分片上传任务失败。暂停或终止时由任务中止活跃请求，尚未成功返回
 * 的分片会在恢复后重新上传。
 */

import { uploadChunk } from "../api/uploads.js";
import { RELAY_REQUEST_TIMEOUT_MILLISECONDS } from "../config.js";
import { uploadBlobToRelay } from "../relay/relay-api.js";
import { Config } from "../settings/settings-config.js";
import {
  isAbortError,
  UploadHaltedError,
  UploadPatienceExhaustedError,
} from "./task-errors.js";
import { Patience } from "./patience.js";
import { TASK_STATUS } from "./upload-status.js";

export class ChunkUploadPool {
  /**
   * @param {Object} task 上传任务。
   * @param {{file: File, relativePath: string}} entry 条目。
   * @param {Object} session 分片会话状态。
   */
  constructor(task, entry, session) {
    this.task = task;
    this.entry = entry;
    this.session = session;
    this.queue = [];
    for (let index = 0; index < session.totalChunks; index += 1) {
      if (!session.uploadedChunks.has(index)) {
        this.queue.push(index);
      }
    }
    this.patience = new Patience(
      Config.get("initialPatience"),
      Config.get("maxPatience")
    );
    this.initialPatience = this.patience.remaining;
    this.relayEnabled = Boolean(Config.get("relayEnabled"));
    this.relayBaseUrl = Config.get("relayBaseUrl");
    this.relayUrls = new Map();
    this.inFlight = 0;
    this.paused = false;
    this.failed = false;
    this.firstError = null;
    this.lastChunkError = null;
    this.waiters = [];
  }

  /**
   * 执行所有待上传分片。
   *
   * @returns {Promise<number>} 全部分片完成后 resolve 剩余耐心值。
   */
  async run() {
    if (this.queue.length === 0) {
      return this.patience.remaining;
    }
    const workerCount = Math.max(
      1,
      Math.min(Config.get("chunkConcurrency"), this.queue.length)
    );
    const workers = [];
    for (let index = 0; index < workerCount; index += 1) {
      workers.push(this.runWorker());
    }
    await Promise.all(workers);
    if (this.firstError) {
      throw this.firstError;
    }
    if (this.failed) {
      throw this.lastChunkError || new UploadPatienceExhaustedError();
    }
    return this.patience.remaining;
  }

  /**
   * 工作池中的单个并发工作者。
   *
   * @returns {Promise<void>} 无剩余工作或任务中止时 resolve。
   */
  async runWorker() {
    while (true) {
      if (this.task.status !== TASK_STATUS.UPLOADING) {
        this.firstError = this.firstError || new UploadHaltedError();
        this.paused = true;
        this.wakeAll();
        return;
      }

      if (this.paused) {
        if (this.inFlight === 0) {
          this.failed = true;
          this.wakeAll();
          return;
        }
        await this.waitForWake();
        continue;
      }

      if (this.queue.length === 0) {
        if (this.inFlight === 0) {
          return;
        }
        await this.waitForWake();
        continue;
      }

      const chunkNumber = this.queue.shift();
      this.inFlight += 1;
      try {
        await this.uploadChunkNumber(chunkNumber);
      } catch (error) {
        this.inFlight -= 1;
        if (error instanceof UploadHaltedError || isAbortError(error)) {
          this.firstError = this.firstError || error;
          this.wakeAll();
          return;
        }
        this.lastChunkError = error;
        this.patience.decrease(1);
        this.queue.unshift(chunkNumber);
        if (this.patience.isNegative) {
          this.paused = true;
        }
        this.wakeAll();
        continue;
      }
      this.inFlight -= 1;
      this.patience.increase(1);
      if (this.paused && !this.patience.isNegative) {
        this.paused = false;
      }
      this.wakeAll();
    }
  }

  /**
   * 上传指定编号的分片。
   *
   * @param {number} chunkNumber 分片编号。
   * @returns {Promise<void>} 无返回值。
   */
  async uploadChunkNumber(chunkNumber) {
    const start = chunkNumber * this.session.chunkSize;
    const end = Math.min(start + this.session.chunkSize, this.entry.file.size);
    const blob = this.entry.file.slice(start, end);
    const controller = new AbortController();
    this.task.addController(controller);
    try {
      if (this.relayEnabled) {
        const fileUrl = await this.resolveRelayUrl(
          chunkNumber,
          blob,
          controller.signal
        );
        this.task.inFlightBytes.set(chunkNumber, blob.size);
        await uploadChunk(this.session.uploadId, chunkNumber, null, {
          signal: controller.signal,
          fileUrl,
        });
        this.relayUrls.delete(chunkNumber);
      } else {
        await uploadChunk(this.session.uploadId, chunkNumber, blob, {
          signal: controller.signal,
          onProgress: (loaded, total) => {
            const ratio = total > 0 ? loaded / total : 0;
            const size = Math.min(blob.size, blob.size * ratio);
            this.task.inFlightBytes.set(chunkNumber, Math.round(size));
          },
        });
      }
      this.task.inFlightBytes.delete(chunkNumber);
      this.session.uploadedChunks.add(chunkNumber);
      this.task.currentBaseBytes += blob.size;
    } catch (error) {
      this.task.inFlightBytes.delete(chunkNumber);
      throw error;
    } finally {
      this.task.removeController(controller);
    }
  }

  /**
   * 获取分片在中继中的下载地址；已上传过的分片复用缓存地址。
   *
   * @param {number} chunkNumber 分片编号。
   * @param {Blob} blob 分片内容。
   * @param {AbortSignal} signal 中止信号。
   * @returns {Promise<string>} 分片的 `file_url`。
   */
  async resolveRelayUrl(chunkNumber, blob, signal) {
    const cached = this.relayUrls.get(chunkNumber);
    if (cached) {
      return cached;
    }
    const fileUrl = await uploadBlobToRelay(
      this.relayBaseUrl,
      blob,
      `${this.entry.file.name}.part${chunkNumber}`,
      {
        signal,
        timeout: RELAY_REQUEST_TIMEOUT_MILLISECONDS,
        onProgress: (loaded, total) => {
          const ratio = total > 0 ? loaded / total : 0;
          const size = Math.min(blob.size, blob.size * ratio);
          this.task.inFlightBytes.set(chunkNumber, Math.round(size));
        },
      }
    );
    this.relayUrls.set(chunkNumber, fileUrl);
    return fileUrl;
  }

  /**
   * 等待下一个状态变化。
   *
   * @returns {Promise<void>} 被唤醒后 resolve。
   */
  waitForWake() {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  /**
   * 唤醒所有等待中的工作者。
   */
  wakeAll() {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }
}
