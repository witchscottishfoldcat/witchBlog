"""Best-effort object cleanup after a database transaction has settled."""

from loguru import logger

from app.services.minio_service import MinIOService


def discard_object(storage: MinIOService, name: str) -> None:
    if not name:
        return
    try:
        if not storage.delete_file(name):
            logger.warning("对象清理未完成，需重试: {}", name)
    except Exception:
        logger.exception("对象清理失败，需重试: {}", name)
