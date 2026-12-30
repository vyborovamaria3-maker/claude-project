from unittest.mock import patch

import pytest
from app.cli.celery_worker_health import main
from app.core.config import Settings
from pydantic import ValidationError


@pytest.mark.parametrize(
    "reply,expected",
    [
        ([{"celery@fixture": {"ok": "pong"}}], 0),
        ([{"celery@different": {"ok": "pong"}}], 1),
        ([], 1),
    ],
)
def test_health_requires_the_local_worker_response(reply, expected):
    with (
        patch("socket.gethostname", return_value="fixture"),
        patch(
            "app.cli.celery_worker_health.celery_app.control.ping",
            return_value=reply,
        ) as ping,
    ):
        assert main() == expected
        ping.assert_called_once_with(destination=["celery@fixture"], timeout=3)


def test_broker_error_is_bounded_and_redacted(capsys):
    with patch(
        "app.cli.celery_worker_health.celery_app.control.ping",
        side_effect=RuntimeError("amqp://fixture:credential@example.org"),
    ):
        assert main() == 1
    assert capsys.readouterr() == ("", "")


def test_startup_error_does_not_repeat_invalid_secret():
    secret = "change-me-private-fixture-credential-2026"
    with pytest.raises(ValidationError) as error:
        Settings(secret_key=secret, environment="test", _env_file=None)
    assert secret not in str(error.value)
    assert "SECRET_KEY" in str(error.value)
