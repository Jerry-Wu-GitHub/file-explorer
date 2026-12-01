/**
 * 设置面板控件渲染。
 *
 * 负责根据全局 `Config` 填充并更新设置面板中的下拉框、主题按钮与
 * 强调色色块。只处理 DOM 状态，不绑定事件，也不写入设置。
 */

import {
  BYTES_PER_MIB,
  CHUNK_CONCURRENCY_OPTIONS,
  CHUNK_SIZE_MIB_OPTIONS,
  PAGE_SIZE_OPTIONS,
  RELAY_WARMUP_SECONDS_OPTIONS,
} from "../config.js";
import { Config } from "./settings-config.js";

/**
 * 设置下拉框的值。
 *
 * @param {string} elementId 元素 ID。
 * @param {*} value 目标值。
 */
function setSelectValue(elementId, value) {
  const element = document.getElementById(elementId);
  if (element) {
    element.value = String(value);
  }
}

/**
 * 用给定选项填充下拉框。
 *
 * @param {string} elementId 元素 ID。
 * @param {Array<number>} options 选项值列表。
 * @param {(value: number) => string} formatLabel 选项文案生成函数。
 */
function populateSelect(elementId, options, formatLabel) {
  const select = document.getElementById(elementId);
  if (!select) {
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const optionValue of options) {
    const option = document.createElement("option");
    option.value = String(optionValue);
    option.textContent = formatLabel(optionValue);
    fragment.appendChild(option);
  }
  select.replaceChildren(fragment);
}

/**
 * 生成每页数量选项文案。
 *
 * @param {number} value 每页数量。
 * @returns {string} 文案。
 */
function formatPageSizeLabel(value) {
  return `${value} 项/页`;
}

/**
 * 生成并发数选项文案。
 *
 * @param {number} value 并发数。
 * @returns {string} 文案。
 */
function formatConcurrencyLabel(value) {
  return `${value} 个`;
}

/**
 * 生成分片大小选项文案。
 *
 * @param {number} value 分片大小（MiB）。
 * @returns {string} 文案。
 */
function formatChunkSizeLabel(value) {
  return `${value} MiB`;
}

/**
 * 生成中继加热间隔选项文案。
 *
 * @param {number} value 间隔秒数。
 * @returns {string} 文案。
 */
function formatRelayWarmupLabel(value) {
  if (value % 60 === 0) {
    return `${value / 60} 分钟`;
  }
  return `${value} 秒`;
}

/**
 * 初始化由配置常量驱动的下拉选项。
 */
export function initializeSettingsControls() {
  populateSelect("settings-page-size", PAGE_SIZE_OPTIONS, formatPageSizeLabel);
  populateSelect(
    "settings-chunk-concurrency",
    CHUNK_CONCURRENCY_OPTIONS,
    formatConcurrencyLabel
  );
  populateSelect(
    "settings-chunk-size",
    CHUNK_SIZE_MIB_OPTIONS,
    formatChunkSizeLabel
  );
  populateSelect(
    "settings-relay-warmup-seconds",
    RELAY_WARMUP_SECONDS_OPTIONS,
    formatRelayWarmupLabel
  );
}

/**
 * 判断字符串是否为 `#rrggbb` 形式。
 *
 * @param {string} value 颜色字符串。
 * @returns {boolean} 是否合法。
 */
function isHexColor(value) {
  return /^#[0-9a-f]{6}$/i.test(value);
}

/**
 * 同步主题按钮的选中态。
 *
 * @param {string} theme 当前主题。
 */
function updateThemeButtons(theme) {
  const buttons = document.querySelectorAll("[data-setting-theme]");
  for (const button of buttons) {
    if (button.dataset.settingTheme === theme) {
      button.dataset.active = "true";
    } else {
      delete button.dataset.active;
    }
  }
}

/**
 * 同步强调色色块的选中态。
 *
 * @param {string} accentColor 当前强调色。
 */
function updateAccentSwatches(accentColor) {
  const color = String(accentColor).toLowerCase();
  let matchedPreset = false;
  const swatches = document.querySelectorAll("[data-accent-color]");
  for (const swatch of swatches) {
    const isActive = swatch.dataset.accentColor.toLowerCase() === color;
    if (isActive) {
      matchedPreset = true;
      swatch.dataset.active = "true";
    } else {
      delete swatch.dataset.active;
    }
  }
  const customSwatch = document.getElementById(
    "settings-accent-custom-swatch"
  );
  if (customSwatch) {
    if (matchedPreset) {
      delete customSwatch.dataset.active;
    } else {
      customSwatch.dataset.active = "true";
    }
  }
  const customInput = document.getElementById("settings-accent-custom");
  if (customInput && isHexColor(color)) {
    customInput.value = color;
  }
}

/**
 * 将所有设置项渲染到控件。
 */
export function renderSettingsControls() {
  const settings = Config.getAll();
  setSelectValue("settings-sort", settings.sort);
  setSelectValue("settings-view-mode", settings.viewMode);
  setSelectValue("settings-page-size", settings.pageSize);
  setSelectValue("settings-chunk-concurrency", settings.chunkConcurrency);
  setSelectValue("settings-chunk-size", settings.chunkSize / BYTES_PER_MIB);
  setSelectValue("settings-initial-patience", settings.initialPatience);
  setSelectValue("settings-max-patience", settings.maxPatience);
  setSelectValue("settings-relay-base-url", settings.relayBaseUrl);
  setSelectValue(
    "settings-relay-warmup-seconds",
    settings.relayWarmupSeconds
  );

  const showHiddenCheckbox = document.getElementById("settings-show-hidden");
  if (showHiddenCheckbox) {
    showHiddenCheckbox.checked = settings.showHidden;
  }

  const relayEnabledCheckbox = document.getElementById(
    "settings-relay-enabled"
  );
  if (relayEnabledCheckbox) {
    relayEnabledCheckbox.checked = settings.relayEnabled;
  }

  updateThemeButtons(settings.theme);
  updateAccentSwatches(settings.accentColor);
}
