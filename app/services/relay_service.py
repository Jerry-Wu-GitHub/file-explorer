"""传输中继集成服务。

本模块负责与临时文件传输中继服务交互，包括：

- 维护全局共享的 :class:`httpx.AsyncClient` 单例；
- 从 ``file_url`` 流式下载文件或分片；
- 将本地文件 / 压缩包按分片上传到中继，并以 SSE 事件流的形式
  把每个分片的 ``file_url`` 依次返回给调用方。

中继上传失败时按照与前端分片上传相同的耐心值策略重传：失败一次
耐心值减一，成功一次加一；耐心值为负时放弃并返回错误事件。
"""

import asyncio
import contextlib
import json
import weakref
from email.message import Message
from pathlib import Path
from tempfile import SpooledTemporaryFile
from typing import AsyncIterator, BinaryIO, Optional
from urllib.parse import quote, urlsplit

import httpx

from ..config import Config, get_config
from ..constants import (
    RELAY_API_PREFIX,
    RELAY_DOWNLOAD_BUFFER_SIZE,
    RELAY_DOWNLOAD_MEMORY_BUFFER,
    RELAY_RETRY_DELAY_SECONDS,
    SSE_EVENT_CHUNK,
    SSE_EVENT_ERROR,
)
from ..errors import BusinessError, ErrorCode
from .archive_service import ArchiveEntry, build_archive_spool

_http_clients: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient]" = (
    weakref.WeakKeyDictionary()
)
"""按事件循环缓存的中继 HTTP 客户端。

生产环境通常只有一个事件循环，因此等价于全局单例；测试或多事件
循环环境会为每个循环创建独立客户端，避免连接池绑定到已关闭的循环。
"""


def get_http_client() -> httpx.AsyncClient:
    """获取当前事件循环共享的 :class:`httpx.AsyncClient`。

    Returns:
        使用配置中的中继超时时间构造的异步 HTTP 客户端。
    """
    loop = asyncio.get_running_loop()
    client = _http_clients.get(loop)
    if client is None or client.is_closed:
        config = get_config()
        timeout = max(1, config.relay_timeout_seconds)
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout),
            follow_redirects=True,
        )
        _http_clients[loop] = client
    return client


async def close_http_client() -> None:
    """关闭并释放所有事件循环上的 HTTP 客户端。

    应用关闭时调用；多次调用安全。
    """
    clients = list(_http_clients.values())
    _http_clients.clear()
    for client in clients:
        with contextlib.suppress(Exception):
            await client.aclose()


def normalize_relay_base_url(raw: str) -> str:
    """规范化并校验传输中继的 base URL。

    Args:
        raw: 用户提供的原始地址。

    Returns:
        去掉末尾斜杠后的地址。

    Raises:
        BusinessError: 地址不是合法的 ``http`` / ``https`` URL。
    """
    value = raw.strip()
    try:
        parts = urlsplit(value)
    except ValueError as exc:
        raise BusinessError(
            ErrorCode.VALIDATION_ERROR,
            f"传输中继地址无效：{raw}",
        ) from exc
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise BusinessError(
            ErrorCode.VALIDATION_ERROR,
            f"传输中继地址必须以 http:// 或 https:// 开头：{raw}",
        )
    if parts.query or parts.fragment:
        raise BusinessError(
            ErrorCode.VALIDATION_ERROR,
            "传输中继地址不能包含查询参数或片段",
        )
    return value.rstrip("/")


def build_relay_file_url(base_url: str, file_id: str) -> str:
    """根据中继返回的文件 ID 构造下载地址。

    Args:
        base_url: 已规范化的中继 base URL。
        file_id: 中继返回的文件 ID。

    Returns:
        可直接 GET 下载的文件地址。
    """
    return f"{base_url}{RELAY_API_PREFIX}/{quote(file_id, safe='')}"


def _ensure_http_url(url: str, description: str) -> None:
    """校验外部 URL 使用 ``http`` / ``https`` 协议。

    Args:
        url: 待校验的 URL。
        description: 出现在错误信息中的对象描述。

    Raises:
        BusinessError: URL 非法。
    """
    try:
        parts = urlsplit(url)
    except ValueError as exc:
        raise BusinessError(
            ErrorCode.VALIDATION_ERROR,
            f"{description}无效：{url}",
        ) from exc
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise BusinessError(
            ErrorCode.VALIDATION_ERROR,
            f"{description}必须以 http:// 或 https:// 开头：{url}",
        )


def extract_content_disposition_filename(
    content_disposition: Optional[str],
) -> Optional[str]:
    """从 ``Content-Disposition`` 响应头中提取文件名。

    Args:
        content_disposition: 响应头原始值。

    Returns:
        解码后的文件名；无法提取时返回 ``None``。
    """
    if not content_disposition:
        return None
    message = Message()
    message["content-disposition"] = content_disposition
    filename = message.get_filename()
    if isinstance(filename, str) and filename.strip() != "":
        return filename.strip()
    return None


async def _download_relay_stream(
    file_url: str,
    max_bytes: int,
) -> tuple[SpooledTemporaryFile, Optional[str]]:
    """从传输中继流式下载内容并捕获原始文件名。"""
    _ensure_http_url(file_url, "file_url ")
    buffer = SpooledTemporaryFile(
        max_size=RELAY_DOWNLOAD_MEMORY_BUFFER, suffix=".relay"
    )
    remote_filename: Optional[str] = None
    try:
        client = get_http_client()
        async with client.stream("GET", file_url) as response:
            if response.status_code >= 400:
                raise BusinessError(
                    ErrorCode.RELAY_ERROR,
                    f"传输中继返回 HTTP {response.status_code}",
                )
            remote_filename = extract_content_disposition_filename(
                response.headers.get("content-disposition")
            )
            total = 0
            async for piece in response.aiter_bytes(
                RELAY_DOWNLOAD_BUFFER_SIZE
            ):
                total += len(piece)
                if total > max_bytes:
                    raise BusinessError(
                        ErrorCode.PAYLOAD_TOO_LARGE,
                        f"从传输中继下载的内容超过上限：{max_bytes} 字节",
                    )
                buffer.write(piece)
    except BusinessError:
        buffer.close()
        raise
    except httpx.HTTPError as exc:
        buffer.close()
        raise BusinessError(
            ErrorCode.RELAY_ERROR,
            f"从传输中继下载失败：{exc}",
        ) from exc
    except BaseException:
        buffer.close()
        raise
    buffer.seek(0)
    return buffer, remote_filename


async def download_relay_content(
    file_url: str,
    max_bytes: int,
) -> SpooledTemporaryFile:
    """从传输中继流式下载文件或分片内容。

    内容先写入 :class:`SpooledTemporaryFile`，小内容留在内存，大
    内容自动溢出到磁盘；超过 ``max_bytes`` 时终止并返回 413 错误。

    Args:
        file_url: 中继提供的文件下载地址。
        max_bytes: 允许下载的最大字节数。

    Returns:
        已定位到开头的临时文件对象，调用方负责关闭。

    Raises:
        BusinessError: URL 非法、中继请求失败或内容超过上限。
    """
    buffer, _ = await _download_relay_stream(file_url, max_bytes)
    return buffer


async def download_relay_content_with_filename(
    file_url: str,
    max_bytes: int,
) -> tuple[SpooledTemporaryFile, Optional[str]]:
    """从传输中继下载内容，并返回中继声明的原始文件名。"""
    return await _download_relay_stream(file_url, max_bytes)


async def upload_relay_bytes(
    base_url: str,
    filename: str,
    content: bytes,
) -> str:
    """将一段字节内容上传到传输中继。

    ``expiry_minutes`` 参数按任务要求不传递，由中继使用默认值。

    Args:
        base_url: 已规范化的中继 base URL。
        filename: 上传时使用的文件名。
        content: 待上传的字节内容。

    Returns:
        中继返回的可下载文件地址。

    Raises:
        BusinessError: 中继请求失败或响应格式不正确。
    """
    client = get_http_client()
    try:
        response = await client.post(
            f"{base_url}{RELAY_API_PREFIX}",
            files={
                "uploaded_file": (
                    filename,
                    content,
                    "application/octet-stream",
                )
            },
        )
        response.raise_for_status()
        payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise BusinessError(
            ErrorCode.RELAY_ERROR,
            f"上传分片到传输中继失败：{exc}",
        ) from exc

    data = payload.get("data") if isinstance(payload, dict) else None
    file_id = data.get("fileId") if isinstance(data, dict) else None
    if not isinstance(file_id, str) or file_id == "":
        raise BusinessError(
            ErrorCode.RELAY_ERROR,
            "传输中继返回的响应缺少 fileId",
        )
    return build_relay_file_url(base_url, file_id)


class Patience:
    """重传耐心值。

    与前端 ``Patience`` 的语义保持一致：初始值被限制在
    ``[0, maximum]``；成功时增加，失败时减少且允许为负数。
    """

    def __init__(self, initial: int, maximum: int) -> None:
        """构造耐心值。"""
        limit = max(0, int(maximum))
        start = max(0, int(initial))
        self.maximum: int = limit
        self.value: int = min(start, limit)

    @property
    def remaining(self) -> int:
        """返回当前剩余耐心值。"""
        return self.value

    @property
    def is_negative(self) -> bool:
        """判断耐心值是否已耗尽。"""
        return self.value < 0

    def increase(self, amount: int = 1) -> int:
        """增加耐心值，不超过上限。"""
        if amount > 0:
            self.value = min(self.maximum, self.value + amount)
        return self.value

    def decrease(self, amount: int = 1) -> int:
        """减少耐心值，允许降为负数。"""
        if amount > 0:
            self.value -= amount
        return self.value


def build_sse_event(event: str, payload: dict) -> bytes:
    """将事件名与数据编码为 SSE 帧。

    Args:
        event: SSE 事件名。
        payload: 可被 JSON 序列化的数据。

    Returns:
        UTF-8 编码的 SSE 帧。
    """
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return f"event: {event}\ndata: {data}\n\n".encode("utf-8")


def _read_exact(source: BinaryIO, length: int) -> bytes:
    """从流中精确读取指定字节数。

    Args:
        source: 输入流。
        length: 期望读取的字节数。

    Returns:
        长度为 ``length`` 的字节内容；``length == 0`` 时返回空字节。

    Raises:
        BusinessError: 文件在读取过程中提前结束。
    """
    if length <= 0:
        return b""
    buffer = bytearray(length)
    view = memoryview(buffer)
    offset = 0
    while offset < length:
        piece = source.read(length - offset)
        if not piece:
            break
        view[offset : offset + len(piece)] = piece
        offset += len(piece)
    if offset != length:
        raise BusinessError(
            ErrorCode.INTERNAL_ERROR,
            "文件在传输过程中被修改，无法继续上传",
        )
    return bytes(buffer)


class RelayTransferService:
    """传输中继的下载 / 分片上传服务。"""

    def __init__(self, config: Config) -> None:
        """构造服务。

        Args:
            config: 项目全局配置。
        """
        self._config: Config = config

    def resolve_options(
        self,
        relay_base_url: Optional[str],
        chunk_size: Optional[int],
    ) -> Optional[tuple[str, int]]:
        """解析并校验中继下载参数。

        Args:
            relay_base_url: 查询参数中的中继地址，可为 ``None``。
            chunk_size: 查询参数中的分片大小，可为 ``None``。

        Returns:
            ``(base_url, chunk_size)``；未提供中继地址时返回 ``None``。

        Raises:
            BusinessError: 地址或分片大小非法。
        """
        if relay_base_url is None or relay_base_url.strip() == "":
            return None
        base_url = normalize_relay_base_url(relay_base_url)
        size = (
            chunk_size
            if chunk_size is not None
            else self._config.default_chunk_size
        )
        if size < 1 or size > self._config.max_chunk_size:
            raise BusinessError(
                ErrorCode.VALIDATION_ERROR,
                (
                    "分片大小必须在 1 与 "
                    f"{self._config.max_chunk_size} 字节之间：{size}"
                ),
            )
        return base_url, size

    async def stream_file(
        self,
        real_path: Path,
        filename: str,
        size: int,
        base_url: str,
        chunk_size: int,
    ) -> AsyncIterator[bytes]:
        """将单个文件按分片上传到中继并产出 SSE 事件。

        Args:
            real_path: 文件的真实路径。
            filename: 文件名，用于生成中继分片文件名。
            size: 文件字节数。
            base_url: 已规范化的中继地址。
            chunk_size: 分片大小。

        Yields:
            SSE 字节帧。
        """
        try:
            source = real_path.open("rb")
        except OSError as exc:
            yield build_sse_event(
                SSE_EVENT_ERROR,
                {
                    "code": str(ErrorCode.INTERNAL_ERROR),
                    "message": f"读取本地文件失败：{exc}",
                },
            )
            return
        with source:
            async for event in self._stream_source(
                source, size, filename, base_url, chunk_size
            ):
                yield event

    async def stream_archive(
        self,
        entries: list[ArchiveEntry],
        filename: str,
        base_url: str,
        chunk_size: int,
    ) -> AsyncIterator[bytes]:
        """将打包后的 ZIP 按分片上传到中继并产出 SSE 事件。

        Args:
            entries: 归档条目列表。
            filename: ZIP 下载文件名。
            base_url: 已规范化的中继地址。
            chunk_size: 分片大小。

        Yields:
            SSE 字节帧。
        """
        try:
            spool, size = build_archive_spool(entries)
        except Exception as exc:
            yield build_sse_event(
                SSE_EVENT_ERROR,
                {
                    "code": str(ErrorCode.INTERNAL_ERROR),
                    "message": f"生成压缩包失败：{exc}",
                },
            )
            return
        with spool:
            async for event in self._stream_source(
                spool, size, filename, base_url, chunk_size
            ):
                yield event

    async def _stream_source(
        self,
        source: BinaryIO,
        size: int,
        filename: str,
        base_url: str,
        chunk_size: int,
    ) -> AsyncIterator[bytes]:
        """按分片读取内容、串行上传到中继并产出 SSE 事件。

        每个分片上传成功后产出一个 ``chunk`` 事件，包含文件下载地址、
        顺序号、分片大小、总大小与文件名等信息；分片上传串行执行，
        失败时按耐心值策略重传。
        """
        total_chunks = max(1, (size + chunk_size - 1) // chunk_size)
        if total_chunks > self._config.max_chunks:
            yield build_sse_event(
                SSE_EVENT_ERROR,
                {
                    "code": str(ErrorCode.VALIDATION_ERROR),
                    "message": (
                        f"分片数量超过上限：{total_chunks} > "
                        f"{self._config.max_chunks}，请增大分片大小"
                    ),
                },
            )
            return
        patience = Patience(
            self._config.relay_initial_patience,
            self._config.relay_max_patience,
        )

        for index in range(total_chunks):
            offset = index * chunk_size
            length = min(chunk_size, max(0, size - offset))
            try:
                content = await asyncio.to_thread(
                    _read_exact, source, length
                )
            except (OSError, BusinessError) as exc:
                yield build_sse_event(
                    SSE_EVENT_ERROR,
                    {
                        "code": str(ErrorCode.INTERNAL_ERROR),
                        "message": f"读取本地文件失败：{exc}",
                    },
                )
                return

            file_url, error = await self._upload_chunk(
                base_url,
                self._build_chunk_filename(filename, index),
                content,
                patience,
            )
            if file_url is None:
                yield build_sse_event(
                    SSE_EVENT_ERROR,
                    {
                        "code": str(ErrorCode.RELAY_ERROR),
                        "message": f"通过传输中继上传分片失败：{error}",
                    },
                )
                return

            yield build_sse_event(
                SSE_EVENT_CHUNK,
                {
                    "index": index,
                    "sequence": index,
                    "chunkIndex": index,
                    "chunk_index": index,
                    "chunkNumber": index,
                    "chunk_number": index,
                    "total": total_chunks,
                    "totalChunks": total_chunks,
                    "fileUrl": file_url,
                    "file_url": file_url,
                    "size": length,
                    "chunkSize": length,
                    "chunk_size": length,
                    "filename": filename,
                    "file_name": filename,
                    "fileSize": size,
                    "file_size": size,
                },
            )

    async def _upload_chunk(
        self,
        base_url: str,
        filename: str,
        content: bytes,
        patience: Patience,
    ) -> tuple[Optional[str], Optional[str]]:
        """上传单个分片，失败时按耐心值策略重传。

        Args:
            base_url: 中继地址。
            filename: 分片文件名。
            content: 分片内容。
            patience: 本次传输共享的耐心值对象。

        Returns:
            成功时返回 ``(file_url, None)``，耐心值耗尽时返回
            ``(None, 最后一次错误信息)``。
        """
        while True:
            try:
                file_url = await upload_relay_bytes(
                    base_url, filename, content
                )
            except Exception as exc:
                patience.decrease(1)
                if patience.is_negative:
                    return None, str(exc)
                await asyncio.sleep(RELAY_RETRY_DELAY_SECONDS)
                continue
            patience.increase(1)
            return file_url, None

    @staticmethod
    def _build_chunk_filename(filename: str, index: int) -> str:
        """构造上传到中继的分片文件名。"""
        return f"{filename}.part{index}"


__all__ = [
    "Patience",
    "RelayTransferService",
    "build_relay_file_url",
    "build_sse_event",
    "close_http_client",
    "download_relay_content",
    "download_relay_content_with_filename",
    "extract_content_disposition_filename",
    "get_http_client",
    "normalize_relay_base_url",
    "upload_relay_bytes",
]
