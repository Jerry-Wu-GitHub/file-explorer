/**
 * 前端全局常量与本地存储键。
 *
 * 集中定义接口前缀、分页默认值、主题常量、本地存储键名等，
 * 避免在其他模块中散落魔法值。
 */

/** 后端业务 API 的公共前缀。 */
export const API_PREFIX = "/api/v1";

/** 前端静态资源前缀。 */
export const STATIC_PREFIX = "/static";

/** 主题取值：亮色。 */
export const THEME_LIGHT = "light";

/** 主题取值：暗色。 */
export const THEME_DARK = "dark";

/** 主题取值：跟随系统。 */
export const THEME_SYSTEM = "system";

/** 默认主题，与后端 `DEFAULT_THEME` 保持一致。 */
export const DEFAULT_THEME = THEME_SYSTEM;

/** 支持的主题集合。 */
export const SUPPORTED_THEMES = [THEME_LIGHT, THEME_DARK, THEME_SYSTEM];

/** 默认强调色，与后端 `DEFAULT_ACCENT_COLOR` 保持一致。 */
export const DEFAULT_ACCENT_COLOR = "#00e676";

/** 目录列表默认页码。 */
export const DEFAULT_PAGE = 1;

/** 目录列表默认每页数量。 */
export const DEFAULT_PAGE_SIZE = 50;

/** 目录列表允许的最大每页数量。 */
export const MAX_PAGE_SIZE = 200;

/** 默认排序表达式。 */
export const DEFAULT_SORT = "name,asc";

/** 搜索输入防抖时间（毫秒）。 */
export const SEARCH_DEBOUNCE_MILLISECONDS = 300;

/** 请求超时时间（毫秒）。 */
export const REQUEST_TIMEOUT_MILLISECONDS = 60_000;

/** 拖拽上传时判定为「文件」还是「目录」的入口。 */
export const DATA_TRANSFER_ITEMS = "items";

/** 本地存储键：主题。 */
export const STORAGE_KEY_THEME = "fe.theme";

/** 本地存储键：强调色。 */
export const STORAGE_KEY_ACCENT_COLOR = "fe.accentColor";

/** 本地存储键：最近访问的文件夹路径。 */
export const STORAGE_KEY_RECENT_FOLDER = "fe.recentFolder";

/** 本地存储键：导航历史。 */
export const STORAGE_KEY_NAVIGATION_HISTORY = "fe.navigationHistory";

/** 本地存储键：当前排序表达式。 */
export const STORAGE_KEY_SORT = "fe.sort";

/** 本地存储键：是否显示隐藏项目。 */
export const STORAGE_KEY_SHOW_HIDDEN = "fe.showHidden";

/** 本地存储键：每页数量。 */
export const STORAGE_KEY_PAGE_SIZE = "fe.pageSize";

/** 本地存储键：分片上传并发数。 */
export const STORAGE_KEY_CHUNK_CONCURRENCY = "fe.chunkConcurrency";

/** 本地存储键：分片大小。 */
export const STORAGE_KEY_CHUNK_SIZE = "fe.chunkSize";

/** 默认是否显示隐藏项目。 */
export const DEFAULT_SHOW_HIDDEN = false;

/** 每页数量可选项，均不超过 `MAX_PAGE_SIZE`。 */
export const PAGE_SIZE_OPTIONS = [25, 50, 100, 200];

/** 文本文件预览时读取的最大字节数，超过则退化为下载。 */
export const TEXT_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

/** 1 MiB 对应的字节数。 */
export const BYTES_PER_MIB = 1024 * 1024;

/** 默认分片大小（字节）：16 MiB。与后端 DEFAULT_CHUNK_SIZE 一致。 */
export const DEFAULT_CHUNK_SIZE = 16 * 1024 * 1024;

/** 分片上传并发默认值。 */
export const DEFAULT_CHUNK_CONCURRENCY = 2;

/** 分片上传并发允许的最小值。 */
export const MIN_CHUNK_CONCURRENCY = 1;

/** 分片上传并发允许的最大值。 */
export const MAX_CHUNK_CONCURRENCY = 8;

/** 分片上传并发可选项。 */
export const CHUNK_CONCURRENCY_OPTIONS = [1, 2, 3, 4, 5, 6, 8];

/** 本地存储键：初始耐心值。 */
export const STORAGE_KEY_INITIAL_PATIENCE = "fe.initialPatience";

/** 本地存储键：耐心值上限。 */
export const STORAGE_KEY_MAX_PATIENCE = "fe.maxPatience";

/** 默认初始耐心值。 */
export const DEFAULT_INITIAL_PATIENCE = 3;

/** 默认耐心值上限。 */
export const DEFAULT_MAX_PATIENCE = 10;

/** 耐心值允许的最小值。 */
export const MIN_PATIENCE = 0;

/** 耐心值允许的最大值。 */
export const MAX_PATIENCE = 100;

/** 分片大小可选项（单位：MiB），均落在后端允许范围内。 */
export const CHUNK_SIZE_MIB_OPTIONS = [1, 2, 4, 8, 16, 32, 64, 128, 256];

/** 预览模态框可展示的图片 MIME 前缀。 */
export const IMAGE_MIME_PREFIX = "image/";

/** 预览模态框可展示的文本 MIME 前缀。 */
export const TEXT_MIME_PREFIXES = ["text/", "application/json", "application/yaml"];

/** 从 URL 判断当前页面类型的路径。 */
export const PAGE_PATH_EXPLORER = "/";

/** 属性页面路径。 */
export const PAGE_PATH_METADATA = "/metadata";

/** 切换到分片上传的大小阈值（字节）：32 MiB。 */
export const CHUNKED_UPLOAD_THRESHOLD = 32 * 1024 * 1024;

/** 分片大小的目标数量，用于自适应计算 chunkSize。 */
export const TARGET_CHUNK_COUNT = 1000;

/** 分片大小的边界（字节），与后端约定一致。 */
export const MIN_CHUNK_SIZE = 256 * 1024;
export const MAX_CHUNK_SIZE = 256 * 1024 * 1024;

/** 单个上传会话允许的最大分片数量，与后端 MAX_CHUNKS 一致。 */
export const MAX_CHUNKS = 10000;

/** 视图模式：大图标（网格）。 */
export const VIEW_MODE_GRID = "grid";

/** 视图模式：平铺。 */
export const VIEW_MODE_TILE = "tile";

/** 视图模式：详细信息（列表）。 */
export const VIEW_MODE_LIST = "list";

/** 默认视图模式。 */
export const DEFAULT_VIEW_MODE = VIEW_MODE_GRID;

/** 支持的视图模式集合。 */
export const SUPPORTED_VIEW_MODES = [
  VIEW_MODE_GRID,
  VIEW_MODE_TILE,
  VIEW_MODE_LIST,
];

/** 本地存储键：视图模式。 */
export const STORAGE_KEY_VIEW_MODE = "fe.viewMode";

/** 默认传输中继服务地址。 */
export const DEFAULT_RELAY_BASE_URL = "https://file-transfer.fastapicloud.dev/";

/** 默认是否开启中继传输。 */
export const DEFAULT_RELAY_ENABLED = false;

/** 传输中继的文件上传接口路径。 */
export const RELAY_FILE_API_PATH = "/api/v1/file";

/** 默认中继服务加热间隔（秒）。 */
export const DEFAULT_RELAY_WARMUP_SECONDS = 60;

/** 中继服务加热间隔允许的最小值（秒）。 */
export const MIN_RELAY_WARMUP_SECONDS = 10;

/** 中继服务加热间隔允许的最大值（秒）。 */
export const MAX_RELAY_WARMUP_SECONDS = 3600;

/** 中继服务加热间隔可选项（秒）。 */
export const RELAY_WARMUP_SECONDS_OPTIONS = [30, 60, 120, 300, 600];

/** 中继上传 / 下载请求的较长超时时间（毫秒）。 */
export const RELAY_REQUEST_TIMEOUT_MILLISECONDS = 10 * 60_000;

/** 本地存储键：是否开启中继传输。 */
export const STORAGE_KEY_RELAY_ENABLED = "fe.relayEnabled";

/** 本地存储键：传输中继服务地址。 */
export const STORAGE_KEY_RELAY_BASE_URL = "fe.relayBaseUrl";

/** 本地存储键：中继服务加热间隔（秒）。 */
export const STORAGE_KEY_RELAY_WARMUP_SECONDS = "fe.relayWarmupSeconds";
