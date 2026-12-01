/**
 * 通过传输中继下载文件。
 *
 * 后端将以 SSE 事件流的形式依次返回每个分片的 `file_url`。本模块
 * 边读取事件流边并发下载分片，全部完成后按顺序拼接并触发浏览器
 * 保存。分片下载失败时按照与上传相同的耐心值策略重试，并发数不
 * 超过设置中的分片传输并发数。
 */

import { ApiError, buildApiUrl, buildQueryString } from "../api/client.js";
import { Config } from "../settings/settings-config.js";
import { Patience } from "../upload/patience.js";

/** SSE 事件名。 */
const SSE_EVENT_CHUNK = "chunk";
const SSE_EVENT_ERROR = "error";

/** 分片下载失败后的重试等待时间（毫秒）。 */
const RETRY_DELAY_MILLISECONDS = 500;

/**
 * 等待指定毫秒数。
 *
 * @param {number} milliseconds 等待时长。
 * @returns {Promise<void>} 等待结束。
 */
function delay(milliseconds) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, milliseconds);
  });
}

/**
 * 解析一个 SSE 帧。
 *
 * @param {string} frame 帧文本。
 * @returns {{event: string, data: *}|null} 解析结果。
 */
function parseSseFrame(frame) {
  let event = "message";
  const dataLines = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) {
    return null;
  }
  try {
    return { event, data: JSON.parse(dataLines.join("\n")) };
  } catch (error) {
    console.warn("忽略无法解析的 SSE 数据：", frame, error);
    return null;
  }
}

/**
 * 从响应体中逐帧读取 SSE 事件。
 *
 * @param {Response} response 后端 SSE 响应。
 * @returns {AsyncGenerator<{event: string, data: *}>} 事件流。
 */
async function* readSseEvents(response) {
  if (!response.body) {
    throw new ApiError("INVALID_RESPONSE", "响应缺少数据流", null, 0);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) {
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    buffer = buffer.replace(/\r\n/g, "\n");
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const event = parseSseFrame(frame);
      if (event) {
        yield event;
      }
      boundary = buffer.indexOf("\n\n");
    }
  }

  buffer += decoder.decode();
  buffer = buffer.replace(/\r\n/g, "\n");
  const tail = parseSseFrame(buffer);
  if (tail) {
    yield tail;
  }
}

/**
 * 分片下载工作池。
 *
 * 使用与上传相同的全局耐心值：下载成功时增加，失败时减少；耐心值
 * 为负时判定本次下载失败并中止其余分片。
 */
class RelayChunkDownloader {
  /**
   * @param {AbortSignal} signal 中止信号。
   */
  constructor(signal) {
    this.concurrency = Math.max(1, Config.get("chunkConcurrency"));
    this.patience = new Patience(
      Config.get("initialPatience"),
      Config.get("maxPatience")
    );
    this.signal = signal;
    this.pending = [];
    this.active = 0;
    this.results = new Map();
    this.failed = null;
    this.stopped = false;
    this.waiters = [];
    this.onFail = null;
  }

  /**
   * 添加一个待下载分片。
   *
   * @param {number} index 分片顺序号。
   * @param {string} fileUrl 分片下载地址。
   */
  add(index, fileUrl) {
    this.pending.push({ index, fileUrl });
    this.pump();
  }

  /**
   * 启动尽可能多的下载任务。
   */
  pump() {
    if (this.stopped || this.failed) {
      this.notify();
      return;
    }
    while (this.active < this.concurrency && this.pending.length > 0) {
      const item = this.pending.shift();
      this.active += 1;
      this.downloadItem(item).finally(() => {
        this.active -= 1;
        this.pump();
        this.notify();
      });
    }
    this.notify();
  }

  /**
   * 下载单个分片，失败时按耐心值策略重试。
   *
   * @param {{index: number, fileUrl: string}} item 分片信息。
   * @returns {Promise<void>} 下载结束。
   */
  async downloadItem(item) {
    while (!this.stopped && !this.failed) {
      try {
        const response = await fetch(item.fileUrl, {
          signal: this.signal,
          cache: "no-store",
        });
        if (!response.ok) {
          throw new ApiError(
            "RELAY_ERROR",
            `通过中继下载分片失败：HTTP ${response.status}`,
            null,
            response.status
          );
        }
        const blob = await response.blob();
        this.results.set(item.index, blob);
        this.patience.increase(1);
        return;
      } catch (error) {
        if (this.signal.aborted || error?.name === "AbortError") {
          this.fail(new ApiError("ABORTED", "下载已中止", null, 0));
          return;
        }
        this.patience.decrease(1);
        if (this.patience.isNegative) {
          this.fail(error);
          return;
        }
        await delay(RETRY_DELAY_MILLISECONDS);
      }
    }
  }

  /**
   * 标记下载失败并唤醒等待者。
   *
   * @param {*} error 错误对象。
   */
  fail(error) {
    const isFirstFailure = !this.failed;
    if (isFirstFailure) {
      this.failed = error;
    }
    this.pending = [];
    this.notify();
    if (isFirstFailure && typeof this.onFail === "function") {
      this.onFail();
    }
  }

  /**
   * 通知等待者当前状态。
   */
  notify() {
    if (this.failed) {
      const waiters = this.waiters;
      this.waiters = [];
      for (const waiter of waiters) {
        waiter.reject(this.failed);
      }
      return;
    }
    if (this.stopped) {
      const waiters = this.waiters;
      this.waiters = [];
      for (const waiter of waiters) {
        waiter.reject(new ApiError("ABORTED", "下载已中止", null, 0));
      }
      return;
    }
    if (this.active === 0 && this.pending.length === 0) {
      const waiters = this.waiters;
      this.waiters = [];
      for (const waiter of waiters) {
        waiter.resolve();
      }
    }
  }

  /**
   * 等待全部分片下载完成。
   *
   * @returns {Promise<void>} 完成或失败。
   */
  waitAll() {
    if (this.failed) {
      return Promise.reject(this.failed);
    }
    if (this.stopped) {
      return Promise.reject(new ApiError("ABORTED", "下载已中止", null, 0));
    }
    if (this.active === 0 && this.pending.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  /**
   * 中止剩余下载。
   */
  abort() {
    this.stopped = true;
    this.pending = [];
    this.notify();
  }

  /**
   * 按顺序返回全部分片。
   *
   * @param {number} total 分片总数。
   * @returns {Blob[]} 有序分片列表。
   */
  getOrderedBlobs(total) {
    const blobs = [];
    for (let index = 0; index < total; index += 1) {
      const blob = this.results.get(index);
      if (!blob) {
        throw new ApiError(
          "RELAY_ERROR",
          `通过中继下载失败：缺少分片 ${index}`,
          null,
          0
        );
      }
      blobs.push(blob);
    }
    return blobs;
  }
}

/**
 * 解析错误响应并抛出 :class:`ApiError`。
 *
 * @param {Response} response 失败响应。
 * @returns {Promise<never>} 始终抛出。
 */
async function throwResponseError(response) {
  let payload = null;
  try {
    payload = await response.json();
  } catch (error) {
    payload = null;
  }
  if (payload && typeof payload.code === "string") {
    throw new ApiError(
      payload.code,
      payload.message || "请求失败",
      payload.details || null,
      response.status
    );
  }
  throw new ApiError(
    "HTTP_ERROR",
    `请求失败：HTTP ${response.status}`,
    null,
    response.status
  );
}

/**
 * 触发浏览器保存 Blob。
 *
 * @param {Blob} blob 文件内容。
 * @param {string} filename 文件名。
 */
function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename || "download.bin";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * 通过中继下载指定后端接口对应的内容。
 *
 * @param {string} apiPath 相对于 API 前缀的路径。
 * @param {Object} parameters 查询参数。
 * @returns {Promise<{filename: string, size: number}>} 已保存文件的信息。
 */
export async function downloadViaRelay(apiPath, parameters) {
  const controller = new AbortController();
  const url = `${buildApiUrl(apiPath)}${buildQueryString({
    ...parameters,
    relayBaseUrl: Config.get("relayBaseUrl"),
    chunkSize: Config.get("chunkSize"),
  })}`;

  const downloader = new RelayChunkDownloader(controller.signal);
  downloader.onFail = () => controller.abort();
  let totalChunks = null;
  let filename = null;
  let expectedSize = null;

  try {
    const response = await fetch(url, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) {
      await throwResponseError(response);
    }

    for await (const event of readSseEvents(response)) {
      if (downloader.failed) {
        throw downloader.failed;
      }
      if (!event.data || typeof event.data !== "object") {
        continue;
      }
      if (event.event === SSE_EVENT_CHUNK) {
        const index = Number(event.data.index);
        const fileUrl = event.data.fileUrl || event.data.file_url;
        if (Number.isInteger(index) && typeof fileUrl === "string") {
          downloader.add(index, fileUrl);
        }
        const total = Number(event.data.total || event.data.totalChunks);
        if (Number.isFinite(total) && total > 0) {
          totalChunks = total;
        }
        if (typeof event.data.filename === "string") {
          filename = event.data.filename;
        }
        const fileSize = Number(event.data.fileSize);
        if (Number.isFinite(fileSize) && fileSize >= 0) {
          expectedSize = fileSize;
        }
        continue;
      }
      if (event.event === SSE_EVENT_ERROR) {
        throw new ApiError(
          event.data.code || "RELAY_ERROR",
          event.data.message || "通过中继下载失败",
          null,
          0
        );
      }
    }

    await downloader.waitAll();
    if (!totalChunks) {
      throw new ApiError(
        "RELAY_ERROR",
        "中继下载流意外结束，未收到分片信息",
        null,
        0
      );
    }

    const blob = new Blob(downloader.getOrderedBlobs(totalChunks), {
      type: "application/octet-stream",
    });
    if (expectedSize !== null && blob.size !== expectedSize) {
      throw new ApiError(
        "RELAY_ERROR",
        `下载内容大小不符：预期 ${expectedSize} 字节，实际 ${blob.size} 字节`,
        null,
        0
      );
    }
    const savedFilename = filename || "download.bin";
    saveBlob(blob, savedFilename);
    return { filename: savedFilename, size: blob.size };
  } catch (error) {
    const failure = downloader.failed || error;
    downloader.abort();
    controller.abort();
    throw failure;
  }
}

/**
 * 通过中继下载单个文件。
 *
 * @param {string} path 文件的沙箱虚拟路径。
 * @param {Object} [options] 可选参数。
 * @param {boolean} [options.followLink] 是否跟随符号链接。
 * @returns {Promise<{filename: string, size: number}>} 已保存文件的信息。
 */
export function downloadFileViaRelay(path, options = {}) {
  return downloadViaRelay("/files/content", {
    path,
    followLink: options.followLink,
  });
}

/**
 * 通过中继下载 ZIP 压缩包。
 *
 * @param {string[]} paths 要打包的沙箱虚拟路径列表。
 * @param {Object} [options] 可选参数。
 * @param {boolean} [options.followLink] 是否跟随符号链接。
 * @returns {Promise<{filename: string, size: number}>} 已保存文件的信息。
 */
export function downloadZipViaRelay(paths, options = {}) {
  return downloadViaRelay("/files/download-zip", {
    paths: paths.join(","),
    followLink: options.followLink,
  });
}
