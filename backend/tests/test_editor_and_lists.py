"""Offline regressions for editor storage, managed lists and batch updates."""

from io import BytesIO
from unittest.mock import Mock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.api.deps import get_current_active_superuser, get_db
from app.api.v1 import anime_watchlist, links, md_files
from app.models.anime_watchlist import AnimeWatchlist
from app.models.base import Base
from app.models.md_file import MDFile
from app.models.md_file_archive import MDFileArchive
from app.schemas.link import LinkCreate, LinkUpdate
from app.schemas.md_file import MDFileUpdate
from app.services.link import LinkService
from app.services.md_file import MDFileService
from app.services.md_file_archive import MDFileArchiveService


@pytest.fixture
def session():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        yield db
    engine.dispose()


@pytest.fixture
def api(session):
    app = FastAPI()
    app.include_router(anime_watchlist.router, prefix="/anime")
    app.include_router(links.router, prefix="/links")
    app.include_router(md_files.router, prefix="/md-files")
    app.dependency_overrides[get_db] = lambda: session
    app.dependency_overrides[md_files.get_db] = lambda: session
    app.dependency_overrides[get_current_active_superuser] = lambda: Mock(
        id=1, is_superuser=True
    )
    with TestClient(app) as client:
        yield client


@pytest.fixture
def articles(session):
    session.add(
        MDFile(
            title="original",
            original_filename="old.md",
            object_name="old.md",
            bucket_name="fake",
            file_url="old",
            proxy_url="proxy",
            owner_id=1,
            is_public=True,
        )
    )
    session.commit()
    service = MDFileService()
    store = {"old.md": "old body"}
    storage = Mock()
    service.minio_service = storage

    def upload(**kwargs):
        store["new.md"] = kwargs["content"]
        return dict(object_name="new.md", size=42, etag="fake")

    storage.upload_content.side_effect = upload
    storage.get_file_url.return_value = "local"
    storage.get_file_content.side_effect = store.__getitem__
    storage.delete_file.side_effect = store.pop
    with patch("app.services.md_file.invalidate_cache_on_file_update"), patch(
        "app.services.md_file.MDMetadataService.parse_and_store_metadata"
    ):
        yield service, store, storage


@pytest.mark.parametrize(
    "field",
    [{"title": None}, {"title": "  "}, {"title": "a" * 201}, {"is_public": None}],
)
def test_reject_invalid_editor_fields(field):
    with pytest.raises(ValidationError):
        MDFileUpdate.model_validate(field)
    assert MDFileUpdate(content="test").model_dump(exclude_unset=True) == {
        "content": "test"
    }


@pytest.mark.parametrize("failure", ["upload", "commit", "cleanup", "none"])
def test_body_replacement_survives_failures(session, articles, failure):
    service, store, storage = articles
    if failure == "upload":
        storage.upload_content.side_effect = OSError("upload")
    if failure == "cleanup":
        storage.delete_file.side_effect = OSError("cleanup")

    def save():
        service.update_file(session, 1, MDFileUpdate(content="new body"), 1, True)

    if failure in ("upload", "commit"):
        with pytest.raises(OSError, match=failure):
            if failure == "commit":
                with patch.object(session, "commit", side_effect=OSError("commit")):
                    save()
            else:
                save()
        assert store == {"old.md": "old body"}
        assert session.get(MDFile, 1).object_name == "old.md"
    else:
        save()
        assert session.get(MDFile, 1).object_name == "new.md"
        assert store["new.md"] == "new body"
        assert ("old.md" in store) == (failure == "cleanup")


def test_change_visibility_reuses_body(session, articles, api):
    service, store, storage = articles
    assert api.get("/md-files/public/1").json()["title"] == "original"
    service.update_file(session, 1, MDFileUpdate(is_public=False), 1, True)
    assert store == {"new.md": "old body"}
    assert storage.upload_content.call_args.kwargs["is_public"] is False
    assert api.get("/md-files/public/1").status_code == 404


@pytest.mark.parametrize("archive", [True, False])
def test_delete_rollback_does_not_remove_objects(session, articles, archive):
    service, store, storage = articles
    if archive:
        session.add(
            MDFileArchive(
                title="old",
                original_file_id=2001,
                original_filename="old.md",
                archive_object_name="archive.md",
                bucket_name="fake",
                owner_id=1,
            )
        )
        session.commit()
        service = MDFileArchiveService()
        service.minio_service = storage
    delete = service.delete_archive if archive else service.delete_file
    with patch.object(session, "commit", side_effect=OSError("commit")), pytest.raises(
        OSError
    ):
        delete(session, 1, 1, True)
    session.rollback()
    storage.delete_file.assert_not_called()
    assert session.get(MDFileArchive if archive else MDFile, 1) is not None


def test_link_image_type_category_and_rollback(session):
    service = LinkService(session)
    storage = Mock()
    service.minio_service = storage
    old = "/api/v1/proxy/oss/link-images/old.png"
    new = "/api/v1/proxy/oss/link-images/new.png"
    item = service.create_link(
        LinkCreate(
            name="link",
            url="https://example.org",
            category="custom",
            image_type="minio",
            image_url=old,
        )
    )
    assert item.image_type == "minio"
    updated = service.update_link(1, LinkUpdate(name="renamed"))
    assert updated and updated.category == "custom"
    for category in (None, "   "):
        updated = service.update_link(1, LinkUpdate(category=category))
        assert updated and updated.category == "friend"
    storage.upload_link_image.return_value = ("link-images/new.png", new)

    def replace():
        return service.update_link_with_image(
            1, BytesIO(b"image"), "new.png", "image/png", LinkUpdate()
        )

    with patch.object(session, "commit", side_effect=OSError("commit")), pytest.raises(
        OSError
    ):
        replace()
    original = service.get_link(1)
    assert original and original.image_url == old
    storage.delete_link_image.assert_not_called()
    storage.delete_file.assert_called_once_with("link-images/new.png")
    assert replace().image_url == new
    replaced = service.get_link(1)
    assert replaced and replaced.image_type == "minio"
    storage.delete_link_image.assert_called_once_with("link-images/old.png")


def test_list_availability_and_reactivation(session, api):
    service = LinkService(session)
    for active in (True, False):
        service.create_link(
            LinkCreate(name="link", url="https://example.org", is_active=active)
        )
        session.add(
            AnimeWatchlist(title="show", url="https://example.org/", is_active=active)
        )
        session.commit()
    for path in ("/links/list", "/anime/list"):
        assert api.get(path).json()["total"] == 1
        assert api.get(path + "?include_inactive=true").json()["total"] == 2
        assert api.get(path + "?is_active=false").json()["items"][0]["id"] == 2
        result = api.put(path.replace("/list", "/2"), json={"is_active": True})
        assert result.status_code == 200, result.text
        assert api.get(path).json()["total"] == 2


@pytest.mark.parametrize(
    "condition",
    ["status=watching", "status=want_watch", "status=completed", "is_favorite=true"],
)
def test_filtered_pages_do_not_overlap(session, api, condition):
    for index in range(21):
        session.add(
            AnimeWatchlist(
                title=str(index),
                url="https://example.org/",
                status=condition.split("=")[-1]
                if condition.startswith("status")
                else "watching",
                is_favorite=True,
            )
        )
    session.add(
        AnimeWatchlist(title="other", url="https://example.org/", status="dropped")
    )
    session.commit()
    path = "/anime/list?" + condition + "&size=20&page="
    first = api.get(path + "1").json()
    second = api.get(path + "2").json()
    assert first["pages"] == 2 and first["total"] == 21
    assert len(first["items"]) == 20 and len(second["items"]) == 1
    assert {item["id"] for item in first["items"] + second["items"]} == set(
        range(1, 22)
    )


def test_selected_covers_and_partial_metadata_results(session, api):
    for index in range(1, 52):
        session.add(
            AnimeWatchlist(
                title=str(index),
                url=f"https://example.org/{index}",
                description="original",
                tags="tag",
                total_episodes=1,
            )
        )
    session.commit()
    metadata = dict(
        title="changed",
        image_url="https://example.org/image.png",
        styles="other",
        total_episodes=10,
    )
    with patch("app.services.anime_watchlist._minio_singleton") as source:
        fetch = source.extract_metadata_from_bilibili_url
        fetch.return_value = metadata
        result = api.post("/anime/batch-update-covers?ids=1&ids=1").json()
        assert result["success"] == result["total"] == 1
        fetch.assert_called_once_with("https://example.org/1")
        for item in session.query(AnimeWatchlist).all():
            assert item.cover_image_url == (
                metadata["image_url"] if item.id == 1 else None
            )
            assert (item.title, item.description, item.tags, item.total_episodes) == (
                str(item.id),
                "original",
                "tag",
                1,
            )
        fetch.side_effect = [OSError("timeout"), metadata]
        result = api.post("/anime/batch-update-metadata?ids=2&ids=3&ids=999").json()
        assert result["success"] == result["failed"] == result["skipped"] == 1
        assert session.get(AnimeWatchlist, 2).title == "2"
        assert session.get(AnimeWatchlist, 3).title == "changed"
        assert session.get(AnimeWatchlist, 51).title == "51"


def test_legacy_batch_limit_and_id_validation(session, api):
    for index in range(3):
        session.add(
            AnimeWatchlist(title=str(index), url=f"https://example.org/{index}")
        )
    session.commit()
    with patch("app.services.anime_watchlist._minio_singleton") as source:
        fetch = source.extract_metadata_from_bilibili_url
        fetch.return_value = {"title": "changed", "image_url": "https://example.org/a"}
        for ids in ("ids=0", "ids=-1", "ids=", "ids=1&" * 201):
            assert api.post("/anime/batch-update-covers?" + ids).status_code == 422
        fetch.assert_not_called()
        assert api.post("/anime/batch-update-covers?limit=1").json()["success"] == 1
        assert session.get(AnimeWatchlist, 3).title == "2"
        assert api.post("/anime/batch-update-metadata?limit=2").json()["total"] == 2
        assert session.get(AnimeWatchlist, 1).title == "0"
        assert session.get(AnimeWatchlist, 2).title == "changed"
