import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from app.cli import twitter_discovery as cli
from app.db.base import Base
from app.models.twitter_intelligence import TwitterDiscoveryCandidate, TwitterDiscoveryEvidence
from app.services.twitter_discovery_sources import SeedRecord, load_seed_records
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


def export(*users: object) -> str:
    return json.dumps({"type": "gmgn-twitter-follow", "version": "1.0", "users": users})


def test_gmgn_rtf_keeps_only_x_identity(tmp_path: Path) -> None:
    data = export(
        {
            "platform": 0,
            "handle": "@Example",
            "user_id": "1900000000000000001",
            "remark": {"name": "private note"},
            "sound": "Bell",
        },
        {"platform": 0, "handle": "example", "user_id": 1900000000000000001},
        {"platform": 1, "handle": "other", "user_id": "7"},
    )
    path = tmp_path / "export.rtf"
    escaped = data.replace("{", r"\{").replace("}", r"\}").replace("private", r"\uc0\u1040 ")
    path.write_text(r"{\rtf1\ansi\ansicpg1251 " + escaped + "}", encoding="ascii")
    assert load_seed_records(path) == [
        SeedRecord(
            username="example", twitter_id="1900000000000000001", reason="gmgn_twitter_follow"
        )
    ]


@pytest.mark.parametrize(
    ("handle", "user_id"),
    [("invalid!", "22"), ("beta", 1.5), ("beta", "0"), ("beta", "11"), ("ALPHA", "22")],
)
def test_invalid_or_conflicting_identity_rejects_file(
    tmp_path: Path, handle: str, user_id: object
) -> None:
    path = tmp_path / "bad.json"
    path.write_text(
        export(
            {"platform": 0, "handle": "alpha", "user_id": "11"},
            {"platform": 0, "handle": handle, "user_id": user_id},
        )
    )
    with pytest.raises(ValueError, match="row 2"):
        load_seed_records(path)


async def test_gmgn_cli_rollback_and_reimport(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = f"sqlite+aiosqlite:///{tmp_path / 'test.db'}"
    settings = SimpleNamespace(database_url=url, debug=False)
    monkeypatch.setattr(cli, "get_settings", lambda: settings)
    engine = create_async_engine(url)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

        path = tmp_path / "watch.json"
        path.write_text(export({"platform": 0, "handle": "alpha", "user_id": "11"}))
        flags = ["--seed-file", str(path), "--skip-frontier", "--skip-x-search"]
        parser = cli.build_parser()
        preview = await cli.run(parser.parse_args([*flags, "--dry-run"]))
        assert preview["seed_discovered"] == 1
        assert preview["database"]["total"] == 0

        for _ in range(2):
            result = await cli.run(parser.parse_args(flags))
            assert result["database"] == {"queued": 1, "total": 1}

        # An unrelated X ID has since taken the same handle.
        path.write_text(export({"platform": 0, "handle": "alpha", "user_id": "22"}))
        await cli.run(parser.parse_args(flags))
        async with async_sessionmaker(engine)() as session:
            rows = await session.execute(
                select(
                    TwitterDiscoveryCandidate.twitter_id,
                    TwitterDiscoveryEvidence.source_ref,
                    TwitterDiscoveryEvidence.raw,
                ).join(
                    TwitterDiscoveryEvidence,
                    TwitterDiscoveryEvidence.candidate_id == TwitterDiscoveryCandidate.id,
                )
            )
            assert sorted(rows.all()) == [("11", "watch.json", None), ("22", "watch.json", None)]
    finally:
        await engine.dispose()
