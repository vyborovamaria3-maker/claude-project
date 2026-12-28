"""Local-only independent website pricing, not Telegram digital payments.
Use the explicitly provisioned TEST volume; all live settings stay untouched.
The reader is shared by the TEST website and admin; money is always integral base units.
"""
from __future__ import annotations

import re
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import NamedTuple

if __package__:  # admin package
    from .telegram_test_demo_store import PolicyUnavailable, StaleRevision, _connect, _read
else:  # standalone TEST runner, same marker-protected module
    from telegram_test_demo_store import PolicyUnavailable, StaleRevision, _connect, _read


DECIMALS = {"SOL": 9, "USDT": 6}
# Checkout and RPC JSON use JS safe-integer amounts, so do not save unusable quotes.
MAX_UNITS = (1 << 53) - 1
USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"


class Prices(NamedTuple):
    sol_units: int
    usdt_units: int
    revision: int


def to_units(value: str, currency: str) -> int:
    if currency not in DECIMALS or type(value) is not str or len(value) > 28:
        raise ValueError("Invalid price or currency")
    scale = DECIMALS[currency]
    if not re.fullmatch(r"[0-9]{1,16}(?:\.[0-9]{1," + str(scale) + r"})?", value):
        raise ValueError("Use a non-negative decimal price with the currency precision")
    whole, sep, frac = value.partition(".")
    units = int(whole) * 10 ** scale + int(frac.ljust(scale, "0"))
    if units > MAX_UNITS:
        raise ValueError("Amount exceeds supported precision")
    return units


def from_units(units: int, currency: str) -> str:
    if currency not in DECIMALS or type(units) is not int or not (0 <= units <= MAX_UNITS):
        raise ValueError("Invalid amount")
    scale = DECIMALS[currency]
    whole, frac = divmod(units, 10 ** scale)
    return (str(whole) + "." + str(frac).zfill(scale)).rstrip("0").rstrip(".")


def _read_prices(c) -> Prices:
    _read(c)  # assert SQL identity as well as operator-owned folder and marker
    if c.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='test_website_prices'").fetchone() is None:
        return Prices(0, 0, 0)  # no implicit writes; never substitute production values
    row = c.execute("SELECT sol_units,usdt_units,revision FROM test_website_prices WHERE id=1").fetchone()
    if not row or any(type(i) is not int or not 0 <= i <= MAX_UNITS for i in row):
        raise PolicyUnavailable()
    return Prices(*row)


def read_prices(directory: Path) -> Prices:
    try:
        with closing(_connect(directory, "ro")) as c:
            c.execute("PRAGMA query_only=ON")
            return _read_prices(c)
    except (sqlite3.Error, OSError) as exc:
        raise PolicyUnavailable() from exc


def set_prices(directory: Path, sol: str, usdt: str, expected_revision: int) -> Prices:
    su, tu = to_units(sol, "SOL"), to_units(usdt, "USDT")
    if type(expected_revision) is not int or not 0 <= expected_revision <= MAX_UNITS:
        raise ValueError("Invalid revision")
    try:
        with closing(_connect(directory, "rw")) as c, c:
            c.execute("BEGIN IMMEDIATE")
            current = _read_prices(c)
            if current.revision != expected_revision:
                raise StaleRevision()
            if (su, tu) == current[:2]:
                return current
            if current.revision >= MAX_UNITS:
                raise PolicyUnavailable()
            c.execute("CREATE TABLE IF NOT EXISTS test_website_prices (id INTEGER PRIMARY KEY CHECK(id=1), "
                      "sol_units INTEGER NOT NULL CHECK(sol_units BETWEEN 0 AND 9007199254740991), "
                      "usdt_units INTEGER NOT NULL CHECK(usdt_units BETWEEN 0 AND 9007199254740991), "
                      "revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991))")
            nxt = Prices(su, tu, current.revision + 1)
            c.execute("INSERT INTO test_website_prices (id,sol_units,usdt_units,revision) VALUES(1,?,?,?) "
                      "ON CONFLICT(id) DO UPDATE SET sol_units=excluded.sol_units,usdt_units=excluded.usdt_units,"
                      "revision=excluded.revision", tuple(nxt))
            return nxt
    except (sqlite3.Error, OSError) as exc:
        raise PolicyUnavailable() from exc


def quote(prices: Prices, currency: str) -> dict:
    if currency not in DECIMALS:
        raise ValueError("Unsupported currency")
    units = prices.sol_units if currency == "SOL" else prices.usdt_units
    if units == 0:
        raise ValueError("Disabled currency")
    return {"currency": currency, "network": "solana", "mint": None if currency == "SOL" else USDT_MINT,
            "decimals": DECIMALS[currency], "amount_units": str(units), "amount": from_units(units, currency),
            "pricing_revision": prices.revision}


def output(p: Prices) -> dict:
    return {"scope": "test-website-prices", "network": "solana", "live_payments_enabled": False,
            "monthly_price_sol": from_units(p.sol_units, "SOL"), "monthly_price_usdt": from_units(p.usdt_units, "USDT"),
            "revision": p.revision, "methods": [s for s, n in zip(("SOL", "USDT"), p[:2]) if n > 0]}
