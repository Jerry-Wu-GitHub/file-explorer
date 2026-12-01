"""文件系统 API 路由。

本模块提供目录列出、元数据查询、创建文件、删除、修改元数据以及
复制等接口。所有成功响应使用 :class:`ApiResponse`，所有失败响应
由全局异常处理器统一转换为 :class:`ErrorResponse`。
"""

import logging
from email.utils import formatdate
from typing import Annotated, Optional
from urllib.parse import unquote, urlsplit

from fastapi import (
    APIRouter,
    Body,
    Depends,
    File,
    Form,
    Query,
    Request,
    Response,
    UploadFile,
)
from fastapi.responses import StreamingResponse
from starlette import status

from ..constants import (
    RELAY_BASE_URL_QUERY_PARAM,
    RELAY_CHUNK_SIZE_QUERY_PARAM,
)
from ..dependencies.services import (
    get_archive_service,
    get_content_service,
    get_file_service,
    get_modify_service,
    get_relay_transfer_service,
    get_small_file_upload_service,
    get_write_service,
)
from ..errors import BusinessError, ErrorCode
from ..errors.exceptions import (
    HTTP_STATUS_BAD_GATEWAY,
    HTTP_STATUS_BAD_REQUEST,
    HTTP_STATUS_CONFLICT,
    HTTP_STATUS_CONTENT_TOO_LARGE,
    HTTP_STATUS_FORBIDDEN,
    HTTP_STATUS_INTERNAL_SERVER_ERROR,
    HTTP_STATUS_NOT_FOUND,
    HTTP_STATUS_RANGE_NOT_SATISFIABLE,
    HTTP_STATUS_UNPROCESSABLE_CONTENT,
)
from ..schemas.base import ApiResponse, ErrorResponse
from ..schemas.filesystem import (
    FileSystemEntryMetadata,
    ListDirectoryQuery,
)
from ..schemas.write import (
    CopyEntryRequest,
    CreateFileRequest,
    UpdateMetadataRequest,
)
from ..services.archive_service import (
    DEFAULT_ARCHIVE_FILENAME,
    ArchiveService,
    iter_archive_stream,
)
from ..services.content_service import ContentService
from ..services.file_service import FileService
from ..services.modify_service import ModifyService
from ..services.relay_service import (
    RelayTransferService,
    download_relay_content_with_filename,
)
from ..services.small_file_upload_service import SmallFileUploadService
from ..services.write_service import WriteService
from ..utils.content_disposition import build_content_disposition
from ..utils.file_stream import iter_file_range
from ..utils.http_range import RangeStatus

logger = logging.getLogger(__name__)


router = APIRouter()
"""文件系统 API 路由对象。"""


COMMON_ERROR_RESPONSES: dict[int | str, dict] = {
    HTTP_STATUS_BAD_REQUEST: {"model": ErrorResponse},
    HTTP_STATUS_FORBIDDEN: {"model": ErrorResponse},
    HTTP_STATUS_NOT_FOUND: {"model": ErrorResponse},
    HTTP_STATUS_CONFLICT: {"model": ErrorResponse},
    HTTP_STATUS_UNPROCESSABLE_CONTENT: {"model": ErrorResponse},
    HTTP_STATUS_BAD_GATEWAY: {"model": ErrorResponse},
    HTTP_STATUS_INTERNAL_SERVER_ERROR: {"model": ErrorResponse},
}

SSE_HEADERS: dict[str, str] = {
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
}
"""中继 SSE 响应使用的额外响应头。"""


CONTENT_ERROR_RESPONSES: dict[int | str, dict] = {
    **COMMON_ERROR_RESPONSES,
    HTTP_STATUS_RANGE_NOT_SATISFIABLE: {
        "model": ErrorResponse,
        "description": "Range 无效",
    },
}
"""文件接口共享的 OpenAPI 错误响应声明。"""


# -------- 只读接口 --------


@router.get(
    "",
    status_code=status.HTTP_200_OK,
    response_model=ApiResponse[list[FileSystemEntryMetadata]],
    responses=COMMON_ERROR_RESPONSES,
    summary="列出目录内容",
)
def list_directory(
    query: Annotated[ListDirectoryQuery, Depends()],
    file_service: Annotated[FileService, Depends(get_file_service)],
) -> ApiResponse[list[FileSystemEntryMetadata]]:
    """列出目录内容。"""
    entries, total = file_service.list_directory(
        virtual_path=query.path,
        page=query.page,
        size=query.size,
        sort=query.sort,
        filter_type=query.type,
        follow_link=query.follow_link,
    )
    return ApiResponse[list[FileSystemEntryMetadata]](
        data=entries,
        meta={"total": total, "page": query.page, "size": query.size},
    )


@router.get(
    "/metadata",
    status_code=status.HTTP_200_OK,
    response_model=ApiResponse[FileSystemEntryMetadata],
    responses=COMMON_ERROR_RESPONSES,
    summary="获取元数据",
)
def get_metadata(
    path: Annotated[str, Query(description="目标沙箱虚拟路径")] = "/",
    follow_link: Annotated[
        bool, Query(alias="followLink", description="是否跟随符号链接")
    ] = True,
    file_service: FileService = Depends(get_file_service),
) -> ApiResponse[FileSystemEntryMetadata]:
    """获取文件或目录的元数据。"""
    metadata = file_service.get_metadata(path, follow_link=follow_link)
    return ApiResponse[FileSystemEntryMetadata](data=metadata)


# -------- 创建文件 --------


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    response_model=ApiResponse[FileSystemEntryMetadata],
    responses=COMMON_ERROR_RESPONSES,
    summary="创建空文件",
)
def create_file(
    payload: Annotated[CreateFileRequest, Body()],
    write_service: Annotated[WriteService, Depends(get_write_service)],
) -> ApiResponse[FileSystemEntryMetadata]:
    """创建空文件。"""
    metadata = write_service.create_file(payload.path)
    return ApiResponse[FileSystemEntryMetadata](data=metadata)


# -------- 删除 --------

@router.post(
    "/delete",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=COMMON_ERROR_RESPONSES,
    summary="删除文件或目录",
)
@router.delete(
    "",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    responses=COMMON_ERROR_RESPONSES,
    summary="删除文件或目录",
)
def delete_entry(
    path: Annotated[str, Query(description="要删除的沙箱虚拟路径")],
    recursive: Annotated[bool, Query(description="目录非空时是否递归删除")] = False,
    follow_link: Annotated[
        bool, Query(alias="followLink", description="是否跟随符号链接")
    ] = True,
    write_service: WriteService = Depends(get_write_service),
) -> Response:
    """删除文件、目录或符号链接。"""
    write_service.delete_entry(
        path, recursive=recursive, follow_link=follow_link
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# -------- 修改元数据 --------

@router.post(
    "/metadata/modify",
    status_code=status.HTTP_200_OK,
    response_model=ApiResponse[FileSystemEntryMetadata],
    responses=COMMON_ERROR_RESPONSES,
    summary="修改元数据",
)
@router.patch(
    "",
    status_code=status.HTTP_200_OK,
    response_model=ApiResponse[FileSystemEntryMetadata],
    responses=COMMON_ERROR_RESPONSES,
    summary="修改元数据",
)
def update_metadata(
    payload: Annotated[UpdateMetadataRequest, Body()],
    path: Annotated[str, Query(description="目标沙箱虚拟路径")],
    follow_link: Annotated[
        bool, Query(alias="followLink", description="是否跟随符号链接")
    ] = True,
    modify_service: ModifyService = Depends(get_modify_service),
) -> ApiResponse[FileSystemEntryMetadata]:
    """修改文件或目录的元数据。"""
    metadata = modify_service.update_metadata(
        path, payload, follow_link=follow_link
    )
    return ApiResponse[FileSystemEntryMetadata](data=metadata)


# -------- 复制 --------


@router.post(
    "/copy",
    status_code=status.HTTP_201_CREATED,
    response_model=ApiResponse[FileSystemEntryMetadata],
    responses=COMMON_ERROR_RESPONSES,
    summary="复制文件或文件夹",
)
def copy_entry(
    payload: Annotated[CopyEntryRequest, Body()],
    modify_service: Annotated[ModifyService, Depends(get_modify_service)],
) -> ApiResponse[FileSystemEntryMetadata]:
    """复制文件或递归复制文件夹。"""
    metadata = modify_service.copy_entry(
        payload.source, payload.destination, overwrite=payload.overwrite
    )
    return ApiResponse[FileSystemEntryMetadata](data=metadata)


# -------- 下载 --------


@router.get(
    "/content",
    response_class=StreamingResponse,
    responses=CONTENT_ERROR_RESPONSES,
    summary="下载文件内容",
    description=(
        "下载指定文件的完整内容或部分内容。支持 HTTP Range 请求，"
        "返回 200 / 206 / 416 三种状态之一。"
    ),
)
def download_content(
    request: Request,
    path: Annotated[str, Query(description="目标文件的沙箱虚拟路径")],
    follow_link: Annotated[
        bool, Query(alias="followLink", description="是否跟随符号链接")
    ] = True,
    relay_base_url: Annotated[
        Optional[str],
        Query(
            alias=RELAY_BASE_URL_QUERY_PARAM,
            description="传输中继的 base URL；提供时以 SSE 分片流返回",
        ),
    ] = None,
    chunk_size: Annotated[
        Optional[int],
        Query(
            alias=RELAY_CHUNK_SIZE_QUERY_PARAM,
            description="通过中继传输时使用的分片大小（字节）",
        ),
    ] = None,
    relay_base_url_snake: Annotated[
        Optional[str],
        Query(alias="relay_base_url", include_in_schema=False),
    ] = None,
    chunk_size_snake: Annotated[
        Optional[int],
        Query(alias="chunk_size", include_in_schema=False),
    ] = None,
    content_service: ContentService = Depends(get_content_service),
    relay_transfer_service: RelayTransferService = Depends(
        get_relay_transfer_service
    ),
) -> Response:
    """下载文件内容。

    根据请求头中的 ``Range`` 字段决定返回完整内容还是部分内容。
    当提供 ``relayBaseUrl`` 时，改为将文件分片上传到传输中继，并以
    SSE 事件流返回每个分片的下载地址。
    """
    range_header = request.headers.get("Range")
    effective_relay_base_url = relay_base_url or relay_base_url_snake
    effective_chunk_size = (
        chunk_size if chunk_size is not None else chunk_size_snake
    )
    descriptor = content_service.prepare_content(
        path,
        follow_link=follow_link,
        range_header=None if effective_relay_base_url else range_header,
    )

    relay_options = relay_transfer_service.resolve_options(
        effective_relay_base_url, effective_chunk_size
    )
    if relay_options is not None:
        base_url, resolved_chunk_size = relay_options
        return StreamingResponse(
            relay_transfer_service.stream_file(
                descriptor.real_path,
                descriptor.filename,
                descriptor.file_size,
                base_url,
                resolved_chunk_size,
            ),
            media_type="text/event-stream",
            headers=SSE_HEADERS,
        )

    base_headers = {
        "Accept-Ranges": "bytes",
        "ETag": descriptor.etag,
        "Last-Modified": formatdate(descriptor.last_modified, usegmt=True),
        "Content-Disposition": build_content_disposition(descriptor.filename),
    }

    if descriptor.range_result.status == RangeStatus.INVALID:
        base_headers["Content-Range"] = f"bytes */{descriptor.file_size}"
        return Response(
            status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
            headers=base_headers,
        )

    if descriptor.range_result.status == RangeStatus.VALID:
        range_request = descriptor.range_result.request
        assert range_request is not None  # 由 parse_range_header 保证
        content_length = range_request.end - range_request.start + 1
        base_headers["Content-Length"] = str(content_length)
        base_headers["Content-Range"] = (
            f"bytes {range_request.start}-{range_request.end}"
            f"/{descriptor.file_size}"
        )
        return StreamingResponse(
            iter_file_range(
                descriptor.real_path,
                range_request.start,
                range_request.end,
            ),
            media_type=descriptor.mime_type,
            headers=base_headers,
            status_code=status.HTTP_206_PARTIAL_CONTENT,
        )

    base_headers["Content-Length"] = str(descriptor.file_size)
    return StreamingResponse(
        iter_file_range(descriptor.real_path, 0, descriptor.file_size - 1),
        media_type=descriptor.mime_type,
        headers=base_headers,
        status_code=status.HTTP_200_OK,
    )


ARCHIVE_DEFAULT_FILENAME: str = DEFAULT_ARCHIVE_FILENAME
"""压缩包默认下载文件名。"""


@router.get(
    "/download-zip",
    response_class=StreamingResponse,
    responses=COMMON_ERROR_RESPONSES,
    summary="压缩打包下载",
    description=(
        "将多个文件或目录打包为 ZIP 下载。目录会被递归展开；"
        "ZIP 内的路径以所有输入路径的最深公共目录为根，公共目录"
        "名作为最外层目录，避免包含沙箱根目录到目标的整条路径。"
        "``paths`` 为逗号分隔的沙箱虚拟路径列表。"
    ),
)
def download_zip(
    paths: Annotated[
        str,
        Query(description="逗号分隔的沙箱虚拟路径列表"),
    ],
    follow_link: Annotated[
        bool, Query(alias="followLink", description="是否跟随符号链接")
    ] = True,
    relay_base_url: Annotated[
        Optional[str],
        Query(
            alias=RELAY_BASE_URL_QUERY_PARAM,
            description="传输中继的 base URL；提供时以 SSE 分片流返回",
        ),
    ] = None,
    chunk_size: Annotated[
        Optional[int],
        Query(
            alias=RELAY_CHUNK_SIZE_QUERY_PARAM,
            description="通过中继传输时使用的分片大小（字节）",
        ),
    ] = None,
    relay_base_url_snake: Annotated[
        Optional[str],
        Query(alias="relay_base_url", include_in_schema=False),
    ] = None,
    chunk_size_snake: Annotated[
        Optional[int],
        Query(alias="chunk_size", include_in_schema=False),
    ] = None,
    archive_service: ArchiveService = Depends(get_archive_service),
    relay_transfer_service: RelayTransferService = Depends(
        get_relay_transfer_service
    ),
) -> Response:
    """压缩打包下载。"""
    path_list = parse_comma_separated_paths(paths)
    plan = archive_service.prepare_archive(
        path_list, follow_link=follow_link
    )
    relay_options = relay_transfer_service.resolve_options(
        relay_base_url or relay_base_url_snake,
        chunk_size if chunk_size is not None else chunk_size_snake,
    )
    if relay_options is not None:
        base_url, resolved_chunk_size = relay_options
        return StreamingResponse(
            relay_transfer_service.stream_archive(
                plan.entries,
                plan.filename,
                base_url,
                resolved_chunk_size,
            ),
            media_type="text/event-stream",
            headers=SSE_HEADERS,
        )
    return StreamingResponse(
        iter_archive_stream(plan.entries),
        media_type="application/zip",
        headers={
            "Content-Disposition": build_content_disposition(
                plan.filename
            ),
        },
    )


def parse_comma_separated_paths(raw: str) -> list[str]:
    """解析逗号分隔的路径字符串。

    Args:
        raw: 原始查询字符串值。

    Returns:
        去空白后的路径列表，空项被丢弃。
    """
    return [item.strip() for item in raw.split(",") if item.strip()]


# -------- 上传 --------


@router.post(
    "/upload",
    status_code=status.HTTP_201_CREATED,
    response_model=ApiResponse[FileSystemEntryMetadata],
    responses={
        **COMMON_ERROR_RESPONSES,
        HTTP_STATUS_CONTENT_TOO_LARGE: {
            "model": ErrorResponse,
            "description": "文件大小超过上限",
        },
    },
    summary="上传小文件",
    description=(
        "以 ``multipart/form-data`` 上传单个文件。``path`` 指定目标"
        "目录；``file`` 与 ``file_url`` 至少提供一个，同时提供时优先"
        "使用 ``file``，使用 ``file_url`` 时由服务端从传输中继下载"
        "内容，并通过 ``filename`` 字段指定保存名。``overwrite`` "
        "控制同名文件是否允许覆盖。上传过程使用临时文件加原子重命名，"
        "避免读到半写文件。"
    ),
)
async def upload_small_file(
    path: Annotated[
        str, Query(description="目标目录的沙箱虚拟路径")
    ],
    file: Annotated[
        Optional[UploadFile], File(description="要上传的文件内容")
    ] = None,
    file_url: Annotated[
        Optional[str],
        Form(description="传输中继提供的文件下载地址"),
    ] = None,
    filename: Annotated[
        Optional[str],
        Form(description="使用 file_url 时保存的文件名"),
    ] = None,
    overwrite: Annotated[
        bool, Form(description="同名文件是否允许覆盖")
    ] = False,
    upload_service: SmallFileUploadService = Depends(
        get_small_file_upload_service
    ),
) -> ApiResponse[FileSystemEntryMetadata]:
    """上传小文件。

    ``file`` 与 ``file_url`` 至少提供一个；同时提供时优先使用
    ``file``。使用 ``file_url`` 时由服务端从传输中继下载内容。
    """
    if file is not None:
        metadata = upload_service.upload_file(
            target_directory_virtual=path,
            filename=file.filename,
            content=file.file,
            overwrite=overwrite,
        )
        return ApiResponse[FileSystemEntryMetadata](data=metadata)

    if not file_url:
        raise BusinessError(
            ErrorCode.VALIDATION_ERROR,
            "file 与 file_url 至少提供一个",
        )

    buffer, remote_filename = await download_relay_content_with_filename(
        file_url, upload_service.max_upload_size
    )
    resolved_filename = (
        filename
        or remote_filename
        or derive_filename_from_url(file_url)
    )
    try:
        metadata = upload_service.upload_file(
            target_directory_virtual=path,
            filename=resolved_filename,
            content=buffer,
            overwrite=overwrite,
        )
    finally:
        buffer.close()
    return ApiResponse[FileSystemEntryMetadata](data=metadata)


def derive_filename_from_url(file_url: str) -> str:
    """从下载 URL 中提取一个可用的默认文件名。

    Args:
        file_url: 文件下载地址。

    Returns:
        URL 路径最后一段；无法提取时返回 ``download.bin``。
    """
    try:
        path = urlsplit(file_url).path
    except ValueError:
        return "download.bin"
    name = unquote(path.rstrip("/").rsplit("/", 1)[-1]) if path else ""
    return name or "download.bin"


__all__ = ["router"]
