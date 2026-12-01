/**
 * 全局设置单例。
 *
 * 集中管理需要跨模块共享、并同步到浏览器本地存储的设置项。
 * 所有读写都经过 `Config`，读取时自动校验并回退到默认值，写入时
 * 只保存规范化后的结果，避免各模块各自处理存储细节。
 */

import {
  DEFAULT_ACCENT_COLOR,
  DEFAULT_CHUNK_CONCURRENCY,
  DEFAULT_CHUNK_SIZE,
  DEFAULT_INITIAL_PATIENCE,
  DEFAULT_MAX_PATIENCE,
  DEFAULT_PAGE_SIZE,
  DEFAULT_RELAY_BASE_URL,
  DEFAULT_RELAY_ENABLED,
  DEFAULT_RELAY_WARMUP_SECONDS,
  DEFAULT_SHOW_HIDDEN,
  DEFAULT_SORT,
  DEFAULT_THEME,
  DEFAULT_VIEW_MODE,
  MAX_CHUNK_CONCURRENCY,
  MAX_CHUNK_SIZE,
  MAX_PAGE_SIZE,
  MAX_PATIENCE,
  MAX_RELAY_WARMUP_SECONDS,
  MIN_CHUNK_CONCURRENCY,
  MIN_CHUNK_SIZE,
  MIN_PATIENCE,
  MIN_RELAY_WARMUP_SECONDS,
  STORAGE_KEY_ACCENT_COLOR,
  STORAGE_KEY_CHUNK_CONCURRENCY,
  STORAGE_KEY_CHUNK_SIZE,
  STORAGE_KEY_INITIAL_PATIENCE,
  STORAGE_KEY_MAX_PATIENCE,
  STORAGE_KEY_PAGE_SIZE,
  STORAGE_KEY_RELAY_BASE_URL,
  STORAGE_KEY_RELAY_ENABLED,
  STORAGE_KEY_RELAY_WARMUP_SECONDS,
  STORAGE_KEY_SHOW_HIDDEN,
  STORAGE_KEY_SORT,
  STORAGE_KEY_THEME,
  STORAGE_KEY_VIEW_MODE,
  SUPPORTED_THEMES,
  SUPPORTED_VIEW_MODES,
} from "../config.js";

/** 支持的排序字段。 */
const SORT_FIELDS = ["name", "size", "modifiedAt"];

/** 支持的排序方向。 */
const SORT_DIRECTIONS = ["asc", "desc"];

/**
 * 将主题规范化为支持的取值。
 *
 * @param {*} value 原始值。
 * @returns {string} 主题标识。
 */
function normalizeTheme(value) {
  return SUPPORTED_THEMES.includes(value) ? value : DEFAULT_THEME;
}

/**
 * 将强调色规范化为非空字符串。
 *
 * @param {*} value 原始值。
 * @returns {string} 颜色字符串。
 */
function normalizeAccentColor(value) {
  if (typeof value === "string" && value.trim() !== "") {
    return value.trim();
  }
  return DEFAULT_ACCENT_COLOR;
}

/**
 * 将排序表达式规范化为 `<字段>,<方向>`。
 *
 * @param {*} value 原始值。
 * @returns {string} 排序表达式。
 */
function normalizeSort(value) {
  const parts = String(value || "").split(",");
  const field = SORT_FIELDS.includes(parts[0]) ? parts[0] : "name";
  const direction = SORT_DIRECTIONS.includes(parts[1]) ? parts[1] : "asc";
  return `${field},${direction}`;
}

/**
 * 将视图模式规范化为支持的取值。
 *
 * @param {*} value 原始值。
 * @returns {string} 视图模式。
 */
function normalizeViewMode(value) {
  return SUPPORTED_VIEW_MODES.includes(value) ? value : DEFAULT_VIEW_MODE;
}

/**
 * 将数值限制在给定区间内，非法值回退到默认值。
 *
 * @param {*} value 原始值。
 * @param {number} minimum 允许的最小值。
 * @param {number} maximum 允许的最大值。
 * @param {number} fallback 非法值使用的默认值。
 * @returns {number} 规范化后的整数。
 */
function normalizeNumber(value, minimum, maximum, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  const rounded = Math.round(parsed);
  return Math.min(maximum, Math.max(minimum, rounded));
}

/**
 * 将每页数量规范化为合法值。
 *
 * @param {*} value 原始值。
 * @returns {number} 每页数量。
 */
function normalizePageSize(value) {
  return normalizeNumber(value, 1, MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE);
}

/**
 * 将是否显示隐藏项目规范化为布尔值。
 *
 * @param {*} value 原始值。
 * @returns {boolean} 布尔值。
 */
function normalizeShowHidden(value) {
  return value === true || value === "true";
}

/**
 * 将中继传输开关规范化为布尔值。
 *
 * @param {*} value 原始值。
 * @returns {boolean} 是否开启。
 */
function normalizeRelayEnabled(value) {
  return value === true || value === "true";
}

/**
 * 将中继服务地址规范化为合法的 http(s) URL。
 *
 * @param {*} value 原始值。
 * @returns {string} 规范化后的地址，始终以 `/` 结尾。
 */
function normalizeRelayBaseUrl(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  const candidate = raw || DEFAULT_RELAY_BASE_URL;
  try {
    const url = new URL(candidate);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return DEFAULT_RELAY_BASE_URL;
    }
    return url.href.endsWith("/") ? url.href : `${url.href}/`;
  } catch (error) {
    return DEFAULT_RELAY_BASE_URL;
  }
}

/**
 * 将中继加热间隔规范化为合法秒数。
 *
 * @param {*} value 原始值。
 * @returns {number} 间隔秒数。
 */
function normalizeRelayWarmupSeconds(value) {
  return normalizeNumber(
    value,
    MIN_RELAY_WARMUP_SECONDS,
    MAX_RELAY_WARMUP_SECONDS,
    DEFAULT_RELAY_WARMUP_SECONDS
  );
}

/**
 * 将分片并发数规范化为合法值。
 *
 * @param {*} value 原始值。
 * @returns {number} 并发数。
 */
function normalizeChunkConcurrency(value) {
  return normalizeNumber(
    value,
    MIN_CHUNK_CONCURRENCY,
    MAX_CHUNK_CONCURRENCY,
    DEFAULT_CHUNK_CONCURRENCY
  );
}

/**
 * 将分片大小规范化为字节数。
 *
 * @param {*} value 原始值。
 * @returns {number} 分片大小（字节）。
 */
function normalizeChunkSize(value) {
  return normalizeNumber(
    value,
    MIN_CHUNK_SIZE,
    MAX_CHUNK_SIZE,
    DEFAULT_CHUNK_SIZE
  );
}

/**
 * 将初始耐心值规范化为非负整数。
 *
 * @param {*} value 原始值。
 * @returns {number} 初始耐心值。
 */
function normalizeInitialPatience(value) {
  return normalizeNumber(
    value,
    MIN_PATIENCE,
    MAX_PATIENCE,
    DEFAULT_INITIAL_PATIENCE
  );
}

/**
 * 将耐心值上限规范化为非负整数。
 *
 * @param {*} value 原始值。
 * @returns {number} 耐心值上限。
 */
function normalizeMaxPatience(value) {
  return normalizeNumber(
    value,
    MIN_PATIENCE,
    MAX_PATIENCE,
    DEFAULT_MAX_PATIENCE
  );
}

/** 每个设置的存储键、默认值与规范化函数。 */
const SETTING_DEFINITIONS = {
  theme: {
    storageKey: STORAGE_KEY_THEME,
    defaultValue: DEFAULT_THEME,
    normalize: normalizeTheme,
  },
  accentColor: {
    storageKey: STORAGE_KEY_ACCENT_COLOR,
    defaultValue: DEFAULT_ACCENT_COLOR,
    normalize: normalizeAccentColor,
  },
  sort: {
    storageKey: STORAGE_KEY_SORT,
    defaultValue: DEFAULT_SORT,
    normalize: normalizeSort,
  },
  viewMode: {
    storageKey: STORAGE_KEY_VIEW_MODE,
    defaultValue: DEFAULT_VIEW_MODE,
    normalize: normalizeViewMode,
  },
  pageSize: {
    storageKey: STORAGE_KEY_PAGE_SIZE,
    defaultValue: DEFAULT_PAGE_SIZE,
    normalize: normalizePageSize,
  },
  showHidden: {
    storageKey: STORAGE_KEY_SHOW_HIDDEN,
    defaultValue: DEFAULT_SHOW_HIDDEN,
    normalize: normalizeShowHidden,
  },
  chunkConcurrency: {
    storageKey: STORAGE_KEY_CHUNK_CONCURRENCY,
    defaultValue: DEFAULT_CHUNK_CONCURRENCY,
    normalize: normalizeChunkConcurrency,
  },
  chunkSize: {
    storageKey: STORAGE_KEY_CHUNK_SIZE,
    defaultValue: DEFAULT_CHUNK_SIZE,
    normalize: normalizeChunkSize,
  },
  initialPatience: {
    storageKey: STORAGE_KEY_INITIAL_PATIENCE,
    defaultValue: DEFAULT_INITIAL_PATIENCE,
    normalize: normalizeInitialPatience,
  },
  maxPatience: {
    storageKey: STORAGE_KEY_MAX_PATIENCE,
    defaultValue: DEFAULT_MAX_PATIENCE,
    normalize: normalizeMaxPatience,
  },
  relayEnabled: {
    storageKey: STORAGE_KEY_RELAY_ENABLED,
    defaultValue: DEFAULT_RELAY_ENABLED,
    normalize: normalizeRelayEnabled,
  },
  relayBaseUrl: {
    storageKey: STORAGE_KEY_RELAY_BASE_URL,
    defaultValue: DEFAULT_RELAY_BASE_URL,
    normalize: normalizeRelayBaseUrl,
  },
  relayWarmupSeconds: {
    storageKey: STORAGE_KEY_RELAY_WARMUP_SECONDS,
    defaultValue: DEFAULT_RELAY_WARMUP_SECONDS,
    normalize: normalizeRelayWarmupSeconds,
  },
};

/** 缓存的设置快照；首次访问时从本地存储加载。 */
let cachedSettings = null;

/**
 * 读取单个设置项，非法或缺失时回退到默认值。
 *
 * @param {string} name 设置名。
 * @param {Object} definition 设置定义。
 * @returns {*} 设置值。
 */
function readSetting(name, definition) {
  let stored = null;
  try {
    stored = window.localStorage.getItem(definition.storageKey);
  } catch (error) {
    console.error(`读取设置失败：${name}`, error);
  }
  if (stored === null) {
    return definition.defaultValue;
  }
  return definition.normalize(stored);
}

/**
 * 从本地存储加载全部设置。
 *
 * @returns {Object} 设置快照。
 */
function loadSettings() {
  const settings = {};
  for (const name of Object.keys(SETTING_DEFINITIONS)) {
    settings[name] = readSetting(name, SETTING_DEFINITIONS[name]);
  }
  return settings;
}

/**
 * 获取（并惰性创建）设置快照。
 *
 * @returns {Object} 内部缓存的设置对象。
 */
function getSettings() {
  if (cachedSettings === null) {
    cachedSettings = loadSettings();
  }
  return cachedSettings;
}

/**
 * 全局设置单例。
 *
 * 使用方式：`Config.get("theme")` / `Config.set("theme", "dark")`。
 */
export const Config = {
  /**
   * 读取单个设置。
   *
   * @param {string} name 设置名。
   * @returns {*} 设置值；未知名称返回 `undefined`。
   */
  get(name) {
    return getSettings()[name];
  },

  /**
   * 返回设置快照的浅拷贝。
   *
   * @returns {Object} 设置快照。
   */
  getAll() {
    return { ...getSettings() };
  },

  /**
   * 写入单个设置并同步到本地存储。
   *
   * 值会被规范化；与当前值相同时不重复写入。
   *
   * @param {string} name 设置名。
   * @param {*} value 设置值。
   * @returns {void}
   */
  set(name, value) {
    const definition = SETTING_DEFINITIONS[name];
    if (!definition) {
      console.warn(`未知设置项：${name}`);
      return;
    }
    const normalized = definition.normalize(value);
    const settings = getSettings();
    if (settings[name] === normalized) {
      return;
    }
    settings[name] = normalized;
    try {
      window.localStorage.setItem(definition.storageKey, String(normalized));
    } catch (error) {
      console.error(`保存设置失败：${name}`, error);
    }
  },

  /**
   * 丢弃缓存并从本地存储重新加载，供多标签页同步等场景使用。
   *
   * @returns {void}
   */
  reload() {
    cachedSettings = loadSettings();
  },
};
