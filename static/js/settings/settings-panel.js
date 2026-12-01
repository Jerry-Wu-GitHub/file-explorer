/**
 * 设置面板。
 *
 * 负责设置面板的显隐、左侧标签页切换、事件绑定与自动保存。
 * 所有设置项统一写入全局 `Config`，保存成功后会在右下角弹出
 * 「设置已更新」提示。
 */

import { BYTES_PER_MIB } from "../config.js";
import { goToPage, reloadCurrentContext } from "../explorer.js";
import { restartRelayHeater } from "../relay/relay-heater.js";
import { setAccentColor, setTheme } from "../theme.js";
import {
  setPageSize,
  setShowHidden,
  setSort,
  setViewMode,
} from "../state.js";
import { showError, showToast } from "../toast.js";
import {
  initializeSettingsControls,
  renderSettingsControls,
} from "./settings-controls.js";
import { Config } from "./settings-config.js";

/** 标签页标题。 */
const TAB_TITLES = {
  appearance: "外观",
  view: "查看",
  transfer: "传输",
};

/** 提示节流时间（毫秒），避免连续操作刷屏。 */
const TOAST_THROTTLE_MILLISECONDS = 1200;

/** 提示展示时长（毫秒）。 */
const TOAST_DURATION_MILLISECONDS = 1600;

/** 是否已初始化。 */
let initialized = false;

/** 节流计时器。 */
let toastTimer = null;

/**
 * 获取设置遮罩元素。
 *
 * @returns {HTMLElement|null} 遮罩元素。
 */
function getOverlay() {
  return document.getElementById("settings-overlay");
}

/**
 * 判断设置面板是否可见。
 *
 * @returns {boolean} 是否可见。
 */
function isOpen() {
  const overlay = getOverlay();
  return Boolean(overlay && !overlay.classList.contains("hidden"));
}

/**
 * 清除提示节流标记。
 */
function resetToastTimer() {
  toastTimer = null;
}

/**
 * 在右下角弹出「设置已更新」提示，短时间内只展示一次。
 */
function notifySettingsUpdated() {
  if (toastTimer !== null) {
    return;
  }
  showToast("设置已更新", {
    type: "success",
    duration: TOAST_DURATION_MILLISECONDS,
  });
  toastTimer = window.setTimeout(
    resetToastTimer,
    TOAST_THROTTLE_MILLISECONDS
  );
}

/**
 * 刷新目录失败时的提示。
 *
 * @param {*} error 错误对象。
 */
function handleReloadError(error) {
  console.error("刷新目录失败：", error);
  showError(error);
}

/**
 * 切换左侧标签页。
 *
 * @param {string} tabId 标签页 ID。
 */
function selectTab(tabId) {
  const tabs = document.querySelectorAll("[data-settings-tab]");
  for (const tab of tabs) {
    if (tab.dataset.settingsTab === tabId) {
      tab.dataset.active = "true";
    } else {
      delete tab.dataset.active;
    }
  }

  const panes = document.querySelectorAll("[data-settings-pane]");
  for (const pane of panes) {
    pane.classList.toggle("hidden", pane.dataset.settingsPane !== tabId);
  }

  const title = document.getElementById("settings-title");
  if (title) {
    title.textContent = TAB_TITLES[tabId] || "设置";
  }
}

/**
 * 打开设置面板。
 */
export function openSettingsPanel() {
  const overlay = getOverlay();
  const button = document.getElementById("settings-button");
  if (!overlay) {
    return;
  }
  renderSettingsControls();
  overlay.classList.remove("hidden");
  button?.setAttribute("aria-expanded", "true");
}

/**
 * 关闭设置面板。
 */
export function closeSettingsPanel() {
  const overlay = getOverlay();
  const button = document.getElementById("settings-button");
  overlay?.classList.add("hidden");
  button?.setAttribute("aria-expanded", "false");
}

/**
 * 切换设置面板显隐。
 */
function toggleSettingsPanel() {
  if (isOpen()) {
    closeSettingsPanel();
  } else {
    openSettingsPanel();
  }
}

/**
 * 处理遮罩点击：仅点击面板外部时关闭。
 *
 * @param {MouseEvent} event 点击事件。
 */
function handleOverlayClick(event) {
  if (event.target === getOverlay()) {
    closeSettingsPanel();
  }
}

/**
 * 处理 Escape 键关闭面板。
 *
 * @param {KeyboardEvent} event 键盘事件。
 */
function handleKeyDown(event) {
  if (event.key === "Escape" && isOpen()) {
    closeSettingsPanel();
  }
}

/**
 * 处理标签页点击。
 *
 * @param {MouseEvent} event 点击事件。
 */
function handleTabClick(event) {
  const button = event.target.closest("button[data-settings-tab]");
  if (button) {
    selectTab(button.dataset.settingsTab);
  }
}

/**
 * 处理主题按钮点击。
 *
 * @param {MouseEvent} event 点击事件。
 */
function handleThemeClick(event) {
  const button = event.target.closest("button[data-setting-theme]");
  if (!button) {
    return;
  }
  setTheme(button.dataset.settingTheme);
  renderSettingsControls();
  notifySettingsUpdated();
}

/**
 * 处理预设强调色点击。
 *
 * @param {MouseEvent} event 点击事件。
 */
function handleAccentClick(event) {
  const swatch = event.target.closest("button[data-accent-color]");
  if (!swatch) {
    return;
  }
  setAccentColor(swatch.dataset.accentColor);
  renderSettingsControls();
  notifySettingsUpdated();
}

/**
 * 处理自定义强调色变化。
 *
 * @param {Event} event 输入事件。
 */
function handleAccentInput(event) {
  setAccentColor(event.target.value);
  renderSettingsControls();
  notifySettingsUpdated();
}

/**
 * 处理排序方式变化。
 *
 * @param {Event} event 变更事件。
 */
function handleSortChange(event) {
  const parts = String(event.target.value).split(",");
  setSort(parts[0] || "name", parts[1] === "desc" ? "desc" : "asc");
  reloadCurrentContext().catch(handleReloadError);
  notifySettingsUpdated();
}

/**
 * 处理视图模式变化。
 *
 * @param {Event} event 变更事件。
 */
function handleViewModeChange(event) {
  setViewMode(event.target.value);
  notifySettingsUpdated();
}

/**
 * 处理每页数量变化。
 *
 * @param {Event} event 变更事件。
 */
function handlePageSizeChange(event) {
  setPageSize(Number(event.target.value));
  goToPage(1).catch(handleReloadError);
  notifySettingsUpdated();
}

/**
 * 处理显示隐藏项目开关。
 *
 * @param {Event} event 变更事件。
 */
function handleShowHiddenChange(event) {
  setShowHidden(event.target.checked);
  reloadCurrentContext().catch(handleReloadError);
  notifySettingsUpdated();
}

/**
 * 处理分片并发数变化。
 *
 * @param {Event} event 变更事件。
 */
function handleConcurrencyChange(event) {
  Config.set("chunkConcurrency", Number(event.target.value));
  notifySettingsUpdated();
}

/**
 * 处理分片大小变化。
 *
 * @param {Event} event 变更事件。
 */
function handleChunkSizeChange(event) {
  Config.set("chunkSize", Number(event.target.value) * BYTES_PER_MIB);
  notifySettingsUpdated();
}

/**
 * 处理初始耐心值变化。
 *
 * @param {Event} event 变更事件。
 */
function handleInitialPatienceChange(event) {
  Config.set("initialPatience", Number(event.target.value));
  renderSettingsControls();
  notifySettingsUpdated();
}

/**
 * 处理耐心值上限变化。
 *
 * @param {Event} event 变更事件。
 */
function handleMaxPatienceChange(event) {
  Config.set("maxPatience", Number(event.target.value));
  renderSettingsControls();
  notifySettingsUpdated();
}

/**
 * 处理中继传输开关变化。
 *
 * @param {Event} event 变更事件。
 */
function handleRelayEnabledChange(event) {
  Config.set("relayEnabled", event.target.checked);
  restartRelayHeater();
  notifySettingsUpdated();
}

/**
 * 处理中继服务地址变化。
 *
 * @param {Event} event 变更事件。
 */
function handleRelayBaseUrlChange(event) {
  Config.set("relayBaseUrl", event.target.value);
  renderSettingsControls();
  restartRelayHeater();
  notifySettingsUpdated();
}

/**
 * 处理中继加热间隔变化。
 *
 * @param {Event} event 变更事件。
 */
function handleRelayWarmupChange(event) {
  Config.set("relayWarmupSeconds", Number(event.target.value));
  restartRelayHeater();
  notifySettingsUpdated();
}

/**
 * 初始化设置面板。
 *
 * 应在 `main.js` 中调用一次。
 */
export function initializeSettingsPanel() {
  if (initialized) {
    return;
  }
  initialized = true;

  initializeSettingsControls();

  document
    .getElementById("settings-button")
    ?.addEventListener("click", toggleSettingsPanel);
  document
    .getElementById("settings-close-button")
    ?.addEventListener("click", closeSettingsPanel);
  document
    .getElementById("settings-sidebar-tabs")
    ?.addEventListener("click", handleTabClick);
  document
    .getElementById("settings-theme-track")
    ?.addEventListener("click", handleThemeClick);
  document
    .getElementById("settings-accent-picker")
    ?.addEventListener("click", handleAccentClick);
  document
    .getElementById("settings-accent-custom")
    ?.addEventListener("input", handleAccentInput);
  document
    .getElementById("settings-sort")
    ?.addEventListener("change", handleSortChange);
  document
    .getElementById("settings-view-mode")
    ?.addEventListener("change", handleViewModeChange);
  document
    .getElementById("settings-page-size")
    ?.addEventListener("change", handlePageSizeChange);
  document
    .getElementById("settings-show-hidden")
    ?.addEventListener("change", handleShowHiddenChange);
  document
    .getElementById("settings-chunk-concurrency")
    ?.addEventListener("change", handleConcurrencyChange);
  document
    .getElementById("settings-chunk-size")
    ?.addEventListener("change", handleChunkSizeChange);
  document
    .getElementById("settings-initial-patience")
    ?.addEventListener("change", handleInitialPatienceChange);
  document
    .getElementById("settings-max-patience")
    ?.addEventListener("change", handleMaxPatienceChange);
  document
    .getElementById("settings-relay-enabled")
    ?.addEventListener("change", handleRelayEnabledChange);
  document
    .getElementById("settings-relay-base-url")
    ?.addEventListener("change", handleRelayBaseUrlChange);
  document
    .getElementById("settings-relay-warmup-seconds")
    ?.addEventListener("change", handleRelayWarmupChange);

  getOverlay()?.addEventListener("click", handleOverlayClick);
  document.addEventListener("keydown", handleKeyDown);
}
