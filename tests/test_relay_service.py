"""传输中继服务单元测试。

覆盖 base URL 校验、分片大小解析、SSE 事件格式、耐心值重传以及
压缩包分片上传等不依赖真实中继网络的核心逻辑。
"""

import asyncio
import json
from pathlib import Path

import pytest

from app.config import Config
from app.errors import BusinessError, ErrorCode
from app.services import relay_service
from app.services.relay_service import (
    Patience,
    RelayTransferService,
    normalize_relay_base_url,
)


def build_config(
    initial_patience: int = 3,
    max_patience: int = 10,
) -> Config:
    """构造仅关注中继参数的配置对象。"""
    return Config(
        relay_initial_patience=initial_patience,
        relay_max_patience=max_patience,
        default_chunk_size=4,
        min_chunk_size=1,
        max_chunk_size=1024,
    )


async def collect_events(generator) -> list[tuple[str, dict]]:
    """收集 SSE 字节帧并解析为事件列表。"""
    events: list[tuple[str, dict]] = []
    async for raw in generator:
        text = raw.decode("utf-8")
        for frame in text.split("\n\n"):
            event = "message"
            data: list[str] = []
            for line in frame.splitlines():
                if line.startswith("event:"):
                    event = line[6:].strip()
                elif line.startswith("data:"):
                    data.append(line[5:].lstrip())
            if data:
                events.append((event, json.loads("\n".join(data))))
    return events


def test_normalize_relay_base_url() -> None:
    """合法地址去掉末尾斜杠，非法地址返回校验错误。"""
    assert normalize_relay_base_url("https://relay.example.com/") == (
        "https://relay.example.com"
    )
    assert normalize_relay_base_url("https://relay.example.com/base/") == (
        "https://relay.example.com/base"
    )
    with pytest.raises(BusinessError) as exc_info:
        normalize_relay_base_url("ftp://relay.example.com")
    assert exc_info.value.code == ErrorCode.VALIDATION_ERROR


def test_resolve_options_uses_default_chunk_size() -> None:
    """未提供分片大小时使用配置中的默认值。"""
    service = RelayTransferService(build_config())
    assert service.resolve_options("https://relay.example.com", None) == (
        "https://relay.example.com",
        4,
    )
    assert service.resolve_options(None, None) is None


def test_resolve_options_rejects_invalid_chunk_size() -> None:
    """分片大小越界时返回校验错误。"""
    service = RelayTransferService(build_config())
    with pytest.raises(BusinessError) as exc_info:
        service.resolve_options("https://relay.example.com", 2048)
    assert exc_info.value.code == ErrorCode.VALIDATION_ERROR


def test_patience_semantics() -> None:
    """耐心值成功增加、失败减少且允许为负。"""
    patience = Patience(2, 3)
    assert patience.remaining == 2
    assert patience.increase(5) == 3
    assert patience.decrease(1) == 2
    assert patience.decrease(5) == -3
    assert patience.is_negative is True


def test_stream_file_emits_chunk_events(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """文件分片上传成功后应逐片产出 SSE 事件。"""
    uploaded: list[tuple[str, int]] = []

    async def fake_upload(base_url: str, filename: str, content: bytes) -> str:
        uploaded.append((filename, len(content)))
        return f"{base_url}/file/{len(uploaded)}"

    monkeypatch.setattr(relay_service, "upload_relay_bytes", fake_upload)
    source = tmp_path / "sample.bin"
    source.write_bytes(b"abcdef")

    service = RelayTransferService(build_config())
    events = asyncio.run(
        collect_events(
            service.stream_file(
                source,
                "sample.bin",
                6,
                "https://relay.example.com",
                4,
            )
        )
    )

    assert [event for event, _ in events] == ["chunk", "chunk"]
    first = events[0][1]
    assert first["index"] == 0
    assert first["total"] == 2
    assert first["fileUrl"] == "https://relay.example.com/file/1"
    assert first["file_url"] == first["fileUrl"]
    assert first["size"] == 4
    assert first["filename"] == "sample.bin"
    assert events[1][1]["size"] == 2
    assert uploaded == [
        ("sample.bin.part0", 4),
        ("sample.bin.part1", 2),
    ]


def test_stream_file_retries_then_succeeds(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """中继上传失败时应按耐心值策略重传。"""
    monkeypatch.setattr(relay_service, "RELAY_RETRY_DELAY_SECONDS", 0)
    attempts = {"count": 0}

    async def flaky_upload(base_url: str, filename: str, content: bytes) -> str:
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise BusinessError(ErrorCode.RELAY_ERROR, "temporary failure")
        return f"{base_url}/file/{attempts['count']}"

    monkeypatch.setattr(relay_service, "upload_relay_bytes", flaky_upload)
    source = tmp_path / "retry.bin"
    source.write_bytes(b"abcd")

    service = RelayTransferService(build_config(initial_patience=1))
    events = asyncio.run(
        collect_events(
            service.stream_file(
                source,
                "retry.bin",
                4,
                "https://relay.example.com",
                4,
            )
        )
    )

    assert attempts["count"] == 2
    assert [event for event, _ in events] == ["chunk"]


def test_stream_file_reports_error_when_patience_exhausted(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """耐心值耗尽时应返回 error 事件并结束。"""
    monkeypatch.setattr(relay_service, "RELAY_RETRY_DELAY_SECONDS", 0)

    async def failing_upload(
        base_url: str,
        filename: str,
        content: bytes,
    ) -> str:
        raise BusinessError(ErrorCode.RELAY_ERROR, "always failing")

    monkeypatch.setattr(relay_service, "upload_relay_bytes", failing_upload)
    source = tmp_path / "fail.bin"
    source.write_bytes(b"abcd")

    service = RelayTransferService(build_config(initial_patience=0))
    events = asyncio.run(
        collect_events(
            service.stream_file(
                source,
                "fail.bin",
                4,
                "https://relay.example.com",
                4,
            )
        )
    )

    assert [event for event, _ in events] == ["error"]
    assert events[0][1]["code"] == str(ErrorCode.RELAY_ERROR)


def test_stream_archive_emits_chunks(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """压缩包应按 ZIP 字节流分片上传并返回完成文件名。"""
    async def fake_upload(base_url: str, filename: str, content: bytes) -> str:
        return f"{base_url}/file/{filename}"

    monkeypatch.setattr(relay_service, "upload_relay_bytes", fake_upload)
    source = tmp_path / "a.txt"
    source.write_text("zip-content", encoding="utf-8")

    from app.services.archive_service import ArchiveEntry

    entries = [ArchiveEntry(real_path=source, archive_name="a.txt")]
    service = RelayTransferService(build_config())
    events = asyncio.run(
        collect_events(
            service.stream_archive(
                entries,
                "a.zip",
                "https://relay.example.com",
                8,
            )
        )
    )

    assert events
    assert all(event == "chunk" for event, _ in events)
    assert events[0][1]["filename"] == "a.zip"
    assert events[0][1]["total"] >= 1
    assert events[0][1]["fileSize"] > 0
