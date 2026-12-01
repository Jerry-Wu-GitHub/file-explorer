/**
 * 单文件上传执行。
 *
 * 根据文件大小选择小文件上传或分片上传，处理同名文件冲突、暂停中止
 * 与当前条目完成后的进度推进。
 */

import { uploadSmallFile } from "../api/files.js";
import {
  completeUpload,
  initializeUpload,
} from "../api/uploads.js";
import {
  CHUNKED_UPLOAD_THRESHOLD,
  MAX_CHUNK_SIZE,
  MAX_CHUNKS,
  RELAY_REQUEST_TIMEOUT_MILLISECONDS,
} from "../config.js";
import { uploadBlobToRelay } from "../relay/relay-api.js";
import { Config } from "../settings/settings-config.js";
import { ChunkUploadPool } from "./chunk-upload-pool.js";
import {
  getFilename,
  joinVirtualPath,
  resolveEntryDirectory,
} from "./path-helpers.js";
import {
  isAbortError,
  isFileConflict,
  UploadHaltedError,
} from "./task-errors.js";
import { cancelTaskSession } from "./task-session.js";
import { TASK_STATUS } from "./upload-status.js";

/**
 * 根据用户设置与文件大小选择分片大小。
 *
 * 优先使用设置中的分片大小；当分片数量会超过上限时，按
 * `fileSize / MAX_CHUNKS` 放大，但不超过后端允许的最大分片大小。
 *
 * @param {number} fileSize 文件总字节数。
 * @returns {number} 分片大小。
 */
function pickChunkSize(fileSize) {
  const preferred = Config.get("chunkSize");
  if (fileSize <= preferred * MAX_CHUNKS) {
    return preferred;
  }
  return Math.min(MAX_CHUNK_SIZE, Math.ceil(fileSize / MAX_CHUNKS));
}

/**
 * 将任务标记为冲突并暂停。
 *
 * @param {Object} task 上传任务。
 * @param {{file: File, relativePath: string}} entry 冲突条目。
 */
function pauseForConflict(task, entry) {
  task.status = TASK_STATUS.CONFLICT;
  task.conflict = {
    filename: getFilename(entry.relativePath),
    relativePath: entry.relativePath,
  };
  task.currentBaseBytes = 0;
  task.inFlightBytes.clear();
  task.speedTracker.pause();
  cancelTaskSession(task);
  task.notify();
  task.onConflict(task);
}

/**
 * 更新单个条目的在途进度。
 *
 * @param {Object} task 上传任务。
 * @param {string} progressKey 进度键。
 * @param {number} fileSize 文件总字节数。
 * @param {number} loaded 已传输字节数。
 * @param {number} total 本次请求总字节数。
 */
function updateEntryProgress(task, progressKey, fileSize, loaded, total) {
  const ratio = total > 0 ? loaded / total : 0;
  const size = Math.min(fileSize, fileSize * ratio);
  task.inFlightBytes.set(progressKey, Math.round(size));
}

/**
 * 小文件上传，带进度、暂停与覆盖支持。
 *
 * @param {Object} task 上传任务。
 * @param {{file: File, relativePath: string}} entry 条目。
 * @returns {Promise<Object>} 上传后的元数据。
 */
async function uploadSmallEntry(task, entry) {
  const targetDirectory = resolveEntryDirectory(
    task.targetDirectory,
    entry.relativePath
  );
  const filename = getFilename(entry.relativePath);
  const controller = new AbortController();
  const progressKey = `file-${task.currentIndex}`;
  task.addController(controller);
  try {
    let fileUrl = null;
    if (Config.get("relayEnabled")) {
      fileUrl = await uploadBlobToRelay(
        Config.get("relayBaseUrl"),
        entry.file,
        filename,
        {
          signal: controller.signal,
          timeout: RELAY_REQUEST_TIMEOUT_MILLISECONDS,
          onProgress(loaded, total) {
            updateEntryProgress(
              task,
              progressKey,
              entry.file.size,
              loaded,
              total
            );
          },
        }
      );
      task.inFlightBytes.set(progressKey, entry.file.size);
    }

    const metadata = await uploadSmallFile(targetDirectory, entry.file, {
      filename,
      overwrite: task.overwriteCurrentFile,
      fileUrl: fileUrl || undefined,
      signal: controller.signal,
      onProgress(loaded, total) {
        if (fileUrl === null) {
          updateEntryProgress(
            task,
            progressKey,
            entry.file.size,
            loaded,
            total
          );
        }
      },
    });
    task.inFlightBytes.delete(progressKey);
    task.currentBaseBytes = entry.file.size;
    return metadata;
  } finally {
    task.removeController(controller);
    task.inFlightBytes.delete(progressKey);
  }
}

/**
 * 分片上传单个大文件。
 *
 * @param {Object} task 上传任务。
 * @param {{file: File, relativePath: string}} entry 条目。
 * @returns {Promise<{metadata: Object, patience: number, initialPatience: number}>}
 *     上传后的元数据、剩余耐心值与初始耐心值。
 */
async function uploadChunkedEntry(task, entry) {
  const targetPath = joinVirtualPath(
    resolveEntryDirectory(task.targetDirectory, entry.relativePath),
    getFilename(entry.relativePath)
  );

  if (!task.session) {
    const session = await initializeUpload({
      path: targetPath,
      size: entry.file.size,
      chunkSize: pickChunkSize(entry.file.size),
      overwrite: task.overwriteCurrentFile,
    });
    task.session = {
      uploadId: session.uploadId,
      chunkSize: session.chunkSize,
      totalChunks: session.totalChunks,
      uploadedChunks: new Set(session.uploadedChunks || []),
    };
    task.currentBaseBytes = session.uploadedBytes || 0;
  }

  const pool = new ChunkUploadPool(task, entry, task.session);
  const patience = await pool.run();
  task.currentBaseBytes = entry.file.size;
  task.inFlightBytes.clear();
  const uploadId = task.session.uploadId;
  const metadata = await completeUpload(uploadId);
  task.session = null;
  return { metadata, patience, initialPatience: pool.initialPatience };
}

/**
 * 上传当前索引对应的单个文件。
 *
 * @param {Object} task 上传任务。
 * @returns {Promise<{patience: number, initialPatience: number}|null>}
 *     分片上传返回耐心值信息，小文件返回 `null`。
 */
export async function uploadCurrentEntry(task) {
  const entry = task.getCurrentEntry();
  if (!entry) {
    return null;
  }
  task.currentPhase = `正在上传：${entry.relativePath}`;
  task.notify();
  try {
    if (entry.file.size >= CHUNKED_UPLOAD_THRESHOLD) {
      const result = await uploadChunkedEntry(task, entry);
      return {
        patience: result.patience,
        initialPatience: result.initialPatience,
      };
    }
    await uploadSmallEntry(task, entry);
    return null;
  } catch (error) {
    if (isAbortError(error)) {
      task.inFlightBytes.clear();
      throw error;
    }
    if (isFileConflict(error) && !task.overwriteCurrentFile) {
      pauseForConflict(task, entry);
      throw new UploadHaltedError();
    }
    throw error;
  }
}

/**
 * 记录当前文件完成，并推进到下一个条目。
 *
 * @param {Object} task 上传任务。
 */
export function finishCurrentEntry(task) {
  const entry = task.getCurrentEntry();
  if (!entry) {
    return;
  }
  task.completedFiles += 1;
  task.completedBytes += entry.file.size;
  task.currentIndex += 1;
  task.currentBaseBytes = 0;
  task.inFlightBytes.clear();
  task.overwriteCurrentFile = false;
  task.currentPhase = "";
  task.notify();
}
