"""传输中继相关的常量定义。

本模块集中定义后端与临时文件传输中继服务交互时使用的默认值，
包括请求超时、重传耐心值、中继 API 前缀以及 SSE 事件名称。
"""

# 访问传输中继服务的单次 HTTP 请求超时时间（秒）
DEFAULT_RELAY_TIMEOUT_SECONDS: int = 60

# 通过中继上传分片时允许的初始失败次数基准
DEFAULT_RELAY_INITIAL_PATIENCE: int = 3

# 通过中继上传分片时耐心值允许累加到的上限
DEFAULT_RELAY_MAX_PATIENCE: int = 10

# 中继上传失败后重试前的等待时间（秒）
RELAY_RETRY_DELAY_SECONDS: float = 1.0

# 从传输中继下载内容时每次读取的块大小（字节）
RELAY_DOWNLOAD_BUFFER_SIZE: int = 1024 * 1024

# 从传输中继下载内容时使用的内存缓冲上限（字节），超过后溢出到磁盘
RELAY_DOWNLOAD_MEMORY_BUFFER: int = 8 * 1024 * 1024

# 传输中继的文件上传 / 下载接口公共前缀
RELAY_API_PREFIX: str = "/api/v1/file"

# 文件内容下载接口用于指定中继地址的查询参数名
RELAY_BASE_URL_QUERY_PARAM: str = "relayBaseUrl"

# 文件内容下载接口用于指定分片大小的查询参数名
RELAY_CHUNK_SIZE_QUERY_PARAM: str = "chunkSize"

# SSE 事件：一个分片已上传到中继
SSE_EVENT_CHUNK: str = "chunk"

# SSE 事件：中继传输失败
SSE_EVENT_ERROR: str = "error"

__all__ = [
    "DEFAULT_RELAY_INITIAL_PATIENCE",
    "DEFAULT_RELAY_MAX_PATIENCE",
    "DEFAULT_RELAY_TIMEOUT_SECONDS",
    "RELAY_API_PREFIX",
    "RELAY_BASE_URL_QUERY_PARAM",
    "RELAY_CHUNK_SIZE_QUERY_PARAM",
    "RELAY_DOWNLOAD_BUFFER_SIZE",
    "RELAY_DOWNLOAD_MEMORY_BUFFER",
    "RELAY_RETRY_DELAY_SECONDS",
    "SSE_EVENT_CHUNK",
    "SSE_EVENT_ERROR",
]
