/**
 * 传输中继服务加热器。
 *
 * 中继服务长时间不访问会变慢，因此开启中继传输后需要定期访问其
 * base URL 保持预热。加热间隔由设置面板配置。
 */

import { Config } from "../settings/settings-config.js";

/** 单次加热请求的超时时间（毫秒）。 */
const WARMUP_TIMEOUT_MILLISECONDS = 20_000;

/** 定时器句柄。 */
let timer = null;

/** 是否有加热请求正在进行。 */
let warming = false;

/**
 * 发送一次加热请求。
 *
 * 失败时静默忽略，仅输出调试日志，避免干扰用户操作。
 */
async function warmRelayOnce() {
  if (warming) {
    return;
  }
  const baseUrl = Config.get("relayBaseUrl");
  if (typeof baseUrl !== "string" || baseUrl === "") {
    return;
  }

  warming = true;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(
    () => controller.abort(),
    WARMUP_TIMEOUT_MILLISECONDS
  );
  try {
    await fetch(baseUrl, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (error) {
    console.debug("中继服务加热失败：", error);
  } finally {
    window.clearTimeout(timeoutId);
    warming = false;
  }
}

/**
 * 停止加热定时器。
 */
function stopRelayHeater() {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

/**
 * 根据当前设置重新启动加热定时器。
 *
 * 关闭中继传输时停止定时器；开启时立即加热一次，并按配置的间隔
 * 周期执行。可在设置变化后重复调用。
 */
export function restartRelayHeater() {
  stopRelayHeater();
  if (!Config.get("relayEnabled")) {
    return;
  }

  warmRelayOnce();
  const seconds = Math.max(
    10,
    Number(Config.get("relayWarmupSeconds")) || 60
  );
  timer = window.setInterval(warmRelayOnce, seconds * 1000);
}

/**
 * 初始化中继加热器。
 */
export function initializeRelayHeater() {
  restartRelayHeater();
}
