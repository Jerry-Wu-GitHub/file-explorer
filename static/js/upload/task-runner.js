/**
 * 上传任务调度器。
 *
 * 负责执行单个上传任务：准备目录、按顺序上传文件，以及暂停、继续、
 * 终止与同名文件冲突处理。任务被暂停时中止活跃请求，再次开始时从
 * 已完成部分继续。
 */

import { ensureUploadDirectories } from "./directory-creator.js";
import {
  isAbortError,
  UploadHaltedError,
} from "./task-errors.js";
import { cancelTaskSession } from "./task-session.js";
import {
  finishCurrentEntry,
  uploadCurrentEntry,
} from "./task-uploader.js";
import { TASK_KIND, TASK_STATUS } from "./upload-status.js";

/**
 * 结束任务并通知界面。
 *
 * @param {Object} task 上传任务。
 * @param {string} status 最终状态。
 */
function finishUploadTask(task, status) {
  task.status = status;
  task.finishedAt = Date.now();
  task.speedTracker.pause();
  task.notify();
  task.onFinished(task);
}

/**
 * 将任务标记为失败。
 *
 * @param {Object} task 上传任务。
 * @param {*} error 错误对象。
 */
function failUploadTask(task, error) {
  task.error = error;
  cancelTaskSession(task);
  finishUploadTask(task, TASK_STATUS.FAILED);
}

/**
 * 记录当前条目上传成功：批量任务据此回补耐心值。
 *
 * 小文件成功时加 1；分片上传成功时加上
 * `max(0, 该分片任务的剩余耐心值 - 初始耐心值)`。
 *
 * @param {Object} task 上传任务。
 * @param {{patience: number, initialPatience: number}|null} chunkResult
 *     分片任务的耐心值信息；小文件为 `null`。
 */
function registerEntrySuccess(task, chunkResult) {
  if (task.kind !== TASK_KIND.BATCH || !task.patience) {
    return;
  }
  if (chunkResult === null || chunkResult === undefined) {
    task.patience.increase(1);
    return;
  }
  const reward = Math.max(
    0,
    chunkResult.patience - chunkResult.initialPatience
  );
  task.patience.increase(reward);
}

/**
 * 处理单个条目上传失败：批量任务按耐心值决定是否重传当前条目。
 *
 * 减后耐心值非负则重传当前条目（不推进索引）；为负则放弃并让批量任务失败。
 * 单文件任务不在此重传（分片任务的重传由分片工作池负责）。
 *
 * @param {Object} task 上传任务。
 * @param {*} error 错误对象。
 * @returns {boolean} 是否应重传当前条目。
 */
function shouldRetryEntry(task, error) {
  task.error = error;
  if (task.kind !== TASK_KIND.BATCH || !task.patience) {
    return false;
  }
  task.patience.decrease(1);
  if (task.patience.isNegative) {
    return false;
  }
  task.inFlightBytes.clear();
  task.speedTracker.resetProgress(task.getUploadedBytes());
  task.notify();
  return true;
}

/**
 * 启动或恢复上传任务。
 *
 * @param {Object} task 上传任务。
 * @returns {Promise<void>} 任务本轮执行结束后 resolve。
 */
export async function startUploadTask(task) {
  if (task.running) {
    task.resumePending = true;
    return;
  }

  task.running = true;
  task.resumePending = false;
  task.status = TASK_STATUS.UPLOADING;
  task.speedTracker.resetProgress(task.getUploadedBytes());
  task.speedTracker.resume();
  task.notify();

  try {
    if (!task.directoriesEnsured) {
      task.currentPhase = "正在准备目录…";
      task.notify();
      await ensureUploadDirectories(task.entries, task.targetDirectory);
      task.directoriesEnsured = true;
      task.currentPhase = "";
    }

    while (task.currentIndex < task.entries.length) {
      if (task.status !== TASK_STATUS.UPLOADING) {
        return;
      }
      try {
        const chunkResult = await uploadCurrentEntry(task);
        registerEntrySuccess(task, chunkResult);
        finishCurrentEntry(task);
      } catch (error) {
        if (error instanceof UploadHaltedError || isAbortError(error)) {
          throw error;
        }
        if (!shouldRetryEntry(task, error)) {
          throw error;
        }
      }
    }

    finishUploadTask(task, TASK_STATUS.COMPLETED);
  } catch (error) {
    if (error instanceof UploadHaltedError || isAbortError(error)) {
      return;
    }
    failUploadTask(task, error);
  } finally {
    task.running = false;
    const shouldResume =
      task.resumePending && task.status === TASK_STATUS.UPLOADING;
    task.resumePending = false;
    if (shouldResume) {
      startUploadTask(task);
    }
  }
}

/**
 * 暂停任务，并中止正在进行的请求。
 *
 * @param {Object} task 上传任务。
 */
export function pauseUploadTask(task) {
  if (
    task.status !== TASK_STATUS.UPLOADING &&
    task.status !== TASK_STATUS.PENDING
  ) {
    return;
  }
  task.status = TASK_STATUS.PAUSED;
  task.speedTracker.pause();
  task.abortActiveRequests();
  task.inFlightBytes.clear();
  task.notify();
}

/**
 * 继续已暂停的任务。
 *
 * @param {Object} task 上传任务。
 */
export function resumeUploadTask(task) {
  if (task.status !== TASK_STATUS.PAUSED) {
    return;
  }
  task.status = TASK_STATUS.UPLOADING;
  task.speedTracker.resume();
  task.notify();
  startUploadTask(task);
}

/**
 * 终止任务，取消分片会话并清理状态。
 *
 * @param {Object} task 上传任务。
 */
export function terminateUploadTask(task) {
  task.status = TASK_STATUS.CANCELED;
  task.conflict = null;
  task.finishedAt = Date.now();
  task.speedTracker.pause();
  task.abortActiveRequests();
  task.inFlightBytes.clear();
  cancelTaskSession(task);
  task.notify();
  task.onFinished(task);
}

/**
 * 处理同名文件冲突的用户选择。
 *
 * @param {Object} task 上传任务。
 * @param {"skip"|"replace"} decision 用户选择。
 */
export function resolveTaskConflict(task, decision) {
  if (task.status !== TASK_STATUS.CONFLICT || !task.conflict) {
    return;
  }
  task.conflict = null;
  if (decision === "skip") {
    const entry = task.getCurrentEntry();
    task.skippedFiles += 1;
    task.skippedBytes += entry ? entry.file.size : 0;
    task.currentIndex += 1;
    task.currentBaseBytes = 0;
    task.inFlightBytes.clear();
    task.session = null;
    task.overwriteCurrentFile = false;
  } else {
    task.overwriteCurrentFile = true;
  }
  task.status = TASK_STATUS.UPLOADING;
  task.speedTracker.resetProgress(task.getUploadedBytes());
  task.speedTracker.resume();
  task.notify();
  startUploadTask(task);
}
