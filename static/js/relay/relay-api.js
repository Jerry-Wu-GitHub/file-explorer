/**
 * 传输中继 API 封装。
 *
 * 负责把文件或分片直接上传到中继服务，并把中继返回的文件 ID 转换
 * 为可供后端下载的完整 `file_url`。调用中继上传接口时不传递
 * `expiry_minutes`，由中继使用默认有效期。
 */

import { RELAY_FILE_API_PATH } from "../config.js";
import { ApiError } from "../api/client.js";
import { uploadFormDataToUrlWithProgress } from "../api/transfer.js";

/**
 * 规范化中继 base URL：去掉末尾斜杠。
 *
 * @param {string} baseUrl 中继地址。
 * @returns {string} 规范化后的地址。
 */
export function normalizeRelayBaseUrl(baseUrl) {
  return String(baseUrl || "").replace(/\/+$/, "");
}

/**
 * 构造中继文件下载地址。
 *
 * @param {string} baseUrl 中继地址。
 * @param {string} fileId 中继返回的文件 ID。
 * @returns {string} 完整下载地址。
 */
export function buildRelayFileUrl(baseUrl, fileId) {
  return `${normalizeRelayBaseUrl(baseUrl)}${RELAY_FILE_API_PATH}/${encodeURIComponent(
    fileId
  )}`;
}

/**
 * 将文件或分片上传到中继。
 *
 * @param {string} baseUrl 中继地址。
 * @param {Blob|File} blob 文件内容。
 * @param {string} filename 上传时使用的文件名。
 * @param {Object} [options] 上传选项。
 * @param {(loaded: number, total: number) => void} [options.onProgress]
 *     上传进度回调。
 * @param {AbortSignal} [options.signal] 中止信号。
 * @param {number} [options.timeout] 请求超时时间（毫秒）。
 * @returns {Promise<string>} 可下载的 `file_url`。
 */
export async function uploadBlobToRelay(
  baseUrl,
  blob,
  filename,
  options = {}
) {
  const formData = new FormData();
  formData.append("uploaded_file", blob, filename);
  const uploadUrl = `${normalizeRelayBaseUrl(baseUrl)}${RELAY_FILE_API_PATH}`;
  const data = await uploadFormDataToUrlWithProgress(uploadUrl, formData, {
    onProgress: options.onProgress,
    signal: options.signal,
    timeout: options.timeout,
  });
  const fileId = data?.fileId;
  if (typeof fileId !== "string" || fileId === "") {
    throw new ApiError(
      "RELAY_ERROR",
      "传输中继返回的响应缺少 fileId",
      null,
      0
    );
  }
  return buildRelayFileUrl(baseUrl, fileId);
}
