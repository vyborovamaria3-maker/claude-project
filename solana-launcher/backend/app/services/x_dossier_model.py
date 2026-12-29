"""Saved, hash-verified X evidence and descriptive markouts; no I/O."""
from __future__ import annotations

import hashlib
import json
import math
import re
import unicodedata
from collections import defaultdict
from datetime import UTC, datetime
from statistics import median
from typing import Any, TypeGuard
from urllib.parse import parse_qs, urlsplit

ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
ADDRESS = re.compile(r"(?<![A-Za-z0-9_])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9_])")
HANDLE = re.compile(r"[A-Za-z0-9_]{1,15}")
TWEET_ID = re.compile(r"[1-9][0-9]{0,23}")
SHA = re.compile(r"[a-f0-9]{64}")
INTERVAL = 300_000
HOUR = 3_600_000
DAY = 24 * HOUR
WINDOWS = (("5m", INTERVAL), ("15m", 3 * INTERVAL), ("1h", HOUR), ("24h", DAY), ("72h", 3 * DAY))
ROOT = "https://api.geckoterminal.com/api/v2/networks/solana"
MIN_TOKENS = 20
MIN_DAYS = 10
POST_LIMIT = 100
AUTHOR_LIMIT = 12
HIST_LIMIT = 150
SENSITIVE = re.compile(
    r"(?:api[_ -]?key|session[_ -]?(?:string|token)|secret|password|пароль)\s*[:=]"
    r"|(?:authorization|bearer)\s*[:=]?\s*[A-Za-z0-9_.-]{16,}"
    r"|-----BEGIN |[\w.%+-]+@[\w.-]+\.[a-z]{2,}|t\.me/(?:\+|joinchat/)"
    r"|(?:\+\d[\s().-]*)\d(?:[\s().-]*\d){8,}", re.I
)
URL = re.compile(r"https?://\S+", re.I)
CLAIM = re.compile(r"(?<![\w.])(\d{1,6}(?:\.\d{1,3})?)\s*[xх](?!\w)", re.I)
WARNING = re.compile(r"(?<!\w)(?:beware|avoid|warning|rug risk|scam|осторожно|скам)(?!\w)", re.I)
TOPICS = {
    "AI / технология":
    r"(?<!\w)(?:ai|artificial intelligence|нейросет\w*|technology|технологи\w*)(?!\w)",
    "Политика": r"(?<!\w)(?:politic\w*|elections?|trump|biden|политик\w*|выбор\w*|трамп)(?!\w)",
    "Игры": r"(?<!\w)(?:gaming|gamefi|videogame\w*|гейминг|игров\w*|видеоигр\w*)(?!\w)",
    "DeFi": r"(?<!\w)(?:defi|yield farming|lending|кредитовани\w*|фарминг)(?!\w)",
    "Животные / мем": r"(?<!\w)(?:frog|cat|dog|animal|кошк\w*|собак\w*|лягуш\w*)(?!\w)",
    "Знаменитости": r"(?<!\w)(?:celebrity|celebrities|знаменитост\w*|селебрити)(?!\w)",
    "Инфраструктура": r"(?<!\w)(?:infrastructure|validator\w*|инфраструктур\w*|валидатор\w*)(?!\w)",
}
STOP = set(("the and for this that with from your you our are was will have has token coin meme "
            "memecoin solana crypto pump launch live alert check explore discover "
            "buy now here new more just its get usd market onchain signal "
            "контракт токен адрес для это вот что как или при уже тут покупай").split())
LIMITS = [
    "Только сохранённые доказательства публичных постов X с буквальным точным mint, "
    "SHA текста и проверенной принадлежностью Solana-пулу. Не полный поиск по X.",
    "Отчёт авторов содержит ограниченную выборку примеров; активные посты и первые "
    "наблюдаемые упоминания могут измениться после новой загрузки архива.",
    "Мультипликаторы в тексте — заявление автора, не измеренная доходность. "
    "Нельзя вывести намерение покупки, владение кошельком, PNL, оплату рекламы или причинность.",
    "Вход/выход: первые наблюдаемые открытые торговавшиеся USD-свечи 5м в пределах "
    "5 минут после цели; net условно учитывает 1% на каждую сторону.",
    "Тонкие свечи (< $100 объёма входа/выхода) не включаются в статистику качества; "
    "историческая ликвидность и исполнимость для других свечей тоже не доказаны.",
    "Хранится только наблюдаемая версия публикации; история правок/удалений отсутствует. "
    "Текущая доступность, владелец, подписчики и статус верификации автора не проверялись.",
]
HISTORY_LIMITS = [
    "До первого наблюдаемого поста текущего mint, исключая текущий mint. "
    "Только сохранённый первый активный пост автора на другой mint и подтверждённое "
    "время архивного обнаружения/доказательства до среза.",
    "Prospective — отметка архива: первичный сбор и обнаружение кандидата ≤5м; "
    "не гарантирует, что проверка пула или торговля произошли за 5 минут.",
    "Сравнительных авторских оценок нет без ≥20 уникальных нетонких наблюдений и "
    "≥10 UTC дней на одном горизонте. Даже после порога это описательная выборка, "
    "не доказательство навыка или прибыли. Wilson 95% только для доли положительных net.",
    "Когорты 24ч: UTC, 7/30/90 дней, день/час, лексическая тема. "
    "Историческая капитализация, ликвидность, возраст и рыночный alpha неизвестны.",
    "MFE/MAE только по наблюдаемому high/low при полной последовательности "
    "дотранзакционных незатронутых интервалов между входом и выходом; "
    "2x/5x — наблюдаемый gross-пик, не исполненная прибыль. "
    "Нет подтверждения rug, правок, удаления, кошелька/DEV и рейтинга.",
    "Выбор пула из исторически сохранённого наблюдения может вносить survivorship bias. "
    "Неполное покрытие не заполняется сегодняшней ценой или нулём.",
]


def obj(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def arr(value: Any, cap: int) -> list:
    if not isinstance(value, list) or len(value) > cap:
        return []
    return value


def valid_mint(value: Any) -> TypeGuard[str]:
    if not isinstance(value, str) or not re.fullmatch(r"[1-9A-HJ-NP-Za-km-z]{32,44}", value):
        return False
    n = 0
    for char in value:
        n = n * 58 + ALPHABET.index(char)
    return (n.bit_length() + 7) // 8 + len(value) - len(value.lstrip("1")) == 32


def safe_hash(value: Any) -> str | None:
    return value if isinstance(value, str) and SHA.fullmatch(value) else None


def canonical_digest(value: Any) -> str:
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
                     allow_nan=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def text_digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def ms(value: Any, now: int) -> int | None:
    if type(value) is int and 1_577_836_800_000 <= value <= now:
        return value
    return None


def iso(value: int | None) -> str | None:
    return datetime.fromtimestamp(value / 1000, UTC).isoformat() if value is not None else None


def parse_iso(value: Any, now: int) -> int | None:
    try:
        if isinstance(value, str) and len(value) <= 64:
            date = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if date.tzinfo is None:
                return None
            return ms(int(date.timestamp() * 1000), now)
    except (ValueError, OverflowError, OSError):
        pass
    return None


def numeric(value: Any, low: float = -1e15, high: float = 1e15) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        x = float(value)
    except OverflowError:
        return None
    return x if math.isfinite(x) and low <= x <= high else None


def percent(value: float) -> float | None:
    return round(value, 6) if math.isfinite(value) and -100 <= value <= 1e9 else None


def redact(text: str) -> str | None:
    if SENSITIVE.search(text):
        return None
    clean = URL.sub(" ", text)
    clean = ADDRESS.sub(" ", clean)
    clean = re.sub(r"0x[0-9a-f]{40}|(?<!\w)@[\w]+|\d{7,}", " ", clean, flags=re.I)
    clean = "".join(" " if unicodedata.category(c).startswith("C") else c for c in clean)
    return re.sub(r"\s+", " ", clean).strip(" ,:;–—|.-")


def verified_source(row: dict[str, Any], now: int, *, first: bool, archive_at: int,
                    source: str) -> dict[str, Any] | None:
    mint = row.get("mint")
    author = row.get("author")
    tweet_id = row.get("tweet_id")
    text = row.get("source_text")
    posted = ms(row.get("posted_at"), min(now, archive_at))
    if (not valid_mint(mint) or not isinstance(author, str) or not HANDLE.fullmatch(author)
            or not isinstance(tweet_id, str) or not TWEET_ID.fullmatch(tweet_id)
            or not posted or not isinstance(text, str) or len(text) > 16000
            or safe_hash(row.get("source_hash")) != text_digest(text)):
        return None
    addresses = {candidate for candidate in ADDRESS.findall(text) if valid_mint(candidate)}
    if mint not in addresses:
        return None
    author = author.lower()
    raw_url = row.get("url")
    # Timing report omits URL, but it contains the original archived tweet ID and
    # source hash. Never infer a different author/status from a loosely related URL.
    if raw_url is not None:
        if not isinstance(raw_url, str) or len(raw_url) > 200:
            return None
        try:
            u = urlsplit(raw_url)
            if (u.scheme != "https" or u.netloc.lower() not in
                    {"x.com", "www.x.com", "twitter.com", "www.twitter.com"}
                    or u.fragment):
                return None
            match = re.fullmatch(r"/([A-Za-z0-9_]{1,15})/status/([1-9][0-9]{0,23})/?", u.path)
            canonical = re.fullmatch(r"/i/web/status/([1-9][0-9]{0,23})/?", u.path)
            if not ((match and match[1].lower() == author and match[2] == tweet_id)
                    or (canonical and canonical[1] == tweet_id)):
                return None
        except ValueError:
            return None
    seen = ms(row.get("first_seen_at"), min(now, archive_at))
    discovered = ms(row.get("discovered_at"), min(now, archive_at))
    if seen is not None and seen < posted:
        seen = None
    if discovered is not None and (discovered < posted or (seen and discovered < seen)):
        discovered = None
    mode = "unknown"
    if seen is not None and discovered is not None:
        mode = "prospective" if max(seen, discovered) <= posted + INTERVAL else "retrospective"
    clean = redact(text) if len(addresses) == 1 else None
    claims = []
    if clean:
        for value in dict.fromkeys(CLAIM.findall(clean)):
            x = numeric(float(value), 0, 1e9)
            if x is not None:
                claims.append({"kind": "claimed_multiple", "multiple": x})
            if len(claims) >= 20:
                break
    hashes = []
    for value in [row.get("evidence_hash"), *(
        obj(outcome).get("evidence_hash") for outcome in list(obj(row.get("outcomes")).values())[:5]
    )]:
        if (h := safe_hash(value)) and h not in hashes:
            hashes.append(h)
    return {
        "mint": mint, "id": tweet_id, "handle": author,
        "url": "https://x.com/i/web/status/" + tweet_id, "_at": posted,
        "_seen": seen, "_linked": discovered, "_first": first, "_archive": archive_at,
        "_source": source, "_hashes": hashes[:5], "_evaluated": ms(row.get("evaluated_at"), now),
        "_example": row if source == "example" else None,
        "sourceHash": row["source_hash"], "excerpt": clean[:260] if clean else None,
        "_clean": clean or "", "_topics": [topic for topic, pattern in TOPICS.items()
                                          if clean and re.search(pattern, clean, re.I)],
        "mode": mode, "claims": claims, "warningObserved": True if clean and WARNING.search(
        clean) else None,
    }


def validated_proof(value: Any, evidence_hash: str, now: int) -> dict[str, Any] | None:
    p = obj(value)
    if safe_hash(evidence_hash) is None:
        return None
    try:
        if canonical_digest(p) != evidence_hash:
            return None
    except (ValueError, TypeError, OverflowError, UnicodeError):
        return None
    mint, pool, side = p.get("mint"), p.get("pool"), p.get("token_side")
    fetched, observed = ms(p.get("fetched_at"), now), ms(p.get("pool_observed_at"), now)
    if (p.get("version") != 1 or p.get("source") != "geckoterminal" or p.get("network") != "solana"
            or p.get("currency") != "usd" or p.get("interval_ms") != INTERVAL
            or not valid_mint(mint) or not valid_mint(pool) or mint == pool
            or side not in ("base", "quote") or not fetched or not observed or observed > fetched):
        return None
    record = obj(p.get("pool_record"))
    attributes = obj(record.get("attributes"))
    rel = obj(record.get("relationships"))
    meta = obj(p.get("ohlcv_meta"))
    if (record.get("type") != "pool" or record.get("id") != "solana_" + pool
            or attributes.get("address") != pool):
        return None
    tokens = {}
    for key in ("base", "quote"):
        relation = obj(obj(rel.get(key + "_token")).get("data"))
        token = relation.get("id")
        if not isinstance(token, str) or not token.startswith("solana_") or relation.get(
            "type") != "token":
            return None
        address = token.removeprefix("solana_")
        if not valid_mint(address) or obj(meta.get(key)).get("address") != address:
            return None
        tokens[key] = address
    if tokens[side] != mint or tokens["base"] == tokens["quote"] or pool in tokens.values():
        return None
    # Provider URLs are immutable metadata only. Validate known identity path;
    # absolutely never fetch them or return arbitrary query credentials to the client.
    if p.get("lookup_url") != ROOT + "/tokens/" + mint + "/pools?page=1":
        return None
    expected_path = ROOT + "/pools/" + pool + "/ohlcv/minute?"
    request_url = p.get("request_url")
    if not isinstance(request_url, str) or len(request_url) > 512 or not request_url.startswith(
        expected_path):
        return None
    fields = parse_qs(urlsplit(request_url).query, keep_blank_values=True)
    defined = {"aggregate": ["5"], "limit": ["1000"], "currency": ["usd"], "token": [side],
               "include_empty_intervals": ["false"]}
    before = fields.pop("before_timestamp", [])
    if fields != defined or len(before) != 1 or not re.fullmatch(r"[0-9]{9,10}",before[0]):
        return None
    if int(before[0]) * 1000 > fetched:
        return None
    candles = arr(p.get("candles"), 1000)
    if not candles:
        return None
    clean = []
    last = -1
    for c in candles:
        if not isinstance(c, list) or len(c) != 6:
            return None
        stamp = ms(c[0], fetched)
        nums = [numeric(v, 0) for v in c[1:]]
        if not stamp or stamp % INTERVAL or stamp <= last or stamp + INTERVAL > fetched:
            return None
        o, high, low, close, volume = nums
        if o is None or high is None or low is None or close is None or volume is None:
            return None
        if min(o, high, low, close) <= 0 or high < max(o, low, close) or low > min(o, high, close):
            return None
        clean.append((stamp, o, high, low, close, volume))
        last = stamp
    # Pool creation can be unknown in the provider metadata; this still proves
    # membership, but is not enough to validate a pool predating publication.
    created = parse_iso(attributes.get("pool_created_at"), fetched)
    return {"mint": mint, "pool": pool, "hash": evidence_hash, "fetched": fetched,
            "created": created, "candles": clean}


def unknown_window(label: str, status: str = "unknown") -> dict[str, Any]:
    return {"label": label, "status": status, "grossPct": None, "netPct": None,
            "mfePct": None, "maePct": None, "entryAt": None, "exitAt": None, "entryUsd": None,
            "exitUsd": None, "entryVolumeUsd": None, "exitVolumeUsd": None, "evidenceHash": None}


def price_windows(p: dict[str, Any], posted: int, cutoff: int) -> list[dict[str, Any]]:
    if p["fetched"] > cutoff or p["created"] is None or p["created"] > posted:
        return [unknown_window(label) for label, _ in WINDOWS]
    candles = p["candles"]
    entry = next((c for c in candles if posted <= c[0] <= posted+INTERVAL and c[5]>0), None)
    if entry is None:
        return [unknown_window(label) for label, _ in WINDOWS]
    results = []
    for label, horizon in WINDOWS:
        target = entry[0] + horizon
        if cutoff < target+INTERVAL:
            results.append(unknown_window(label, "pending"))
            continue
        exit_candle = next((c for c in candles if target <= c[0] <= target+INTERVAL and c[5]>0),
            None)
        if not exit_candle:
            results.append(unknown_window(label))
            continue
        gross = percent((exit_candle[1] / entry[1] - 1) * 100)
        net = percent((exit_candle[1] * .99 / (entry[1] * 1.01) - 1) * 100)
        if gross is None or net is None:
            results.append(unknown_window(label))
            continue
        quality = "thin" if min(entry[5], exit_candle[5]) < 100 else "measured"
        # Include only fully covered candles before the exit open. Missing/nontraded
        # or thin intervals prevent an MFE/MAE or peak multiplier claim.
        intervals = [c for c in candles if entry[0] <= c[0] < exit_candle[0]]
        complete = (len(intervals) == (exit_candle[0]-entry[0])//INTERVAL and intervals
                    and all(c[0] == entry[0] + i*INTERVAL and c[5]>=100
                            for i,c in enumerate(intervals)))
        mfe = percent((max(c[2] for c in intervals)/entry[
            1]-1)*100) if complete and quality=="measured" else None
        mae = percent((min(c[3] for c in intervals)/entry[
            1]-1)*100) if complete and quality=="measured" else None
        results.append({"label": label, "status": quality, "grossPct": gross, "netPct": net,
                        "mfePct": mfe, "maePct": mae, "entryAt": iso(entry[0]),
                        "exitAt": iso(exit_candle[0]), "entryUsd": entry[1], "exitUsd":
                        exit_candle[1],
                        "entryVolumeUsd": entry[5], "exitVolumeUsd": exit_candle[5],
                        "evidenceHash": p["hash"]})
    return results


def unknown_timing() -> dict[str, Any]:
    return {"label":"insufficient_history","preHourPct":None,"preHourPeakPct":None,
            "preHourQuality":None,"prior24hRisePct":None,"prior24hComplete":None,
            "prior24hQuality":None}


def timing(p: dict[str, Any], posted: int, cutoff: int, windows: list[dict[str, Any]]) -> dict[
    str, Any]:
    result = unknown_timing()
    if p["fetched"] > cutoff or p["created"] is None or p["created"] > posted:
        return result
    floor = posted // INTERVAL * INTERVAL
    prior = [c for c in p["candles"] if floor-DAY <= c[0] and c[0]+INTERVAL <= posted and c[5]>0]
    by_time = {c[0]:c for c in prior}
    wanted = list(range(floor-HOUR, floor, INTERVAL))
    if all(t in by_time for t in wanted):
        rows = [by_time[t] for t in wanted]
        baseline = rows[0][1]
        result.update(preHourPct=percent((rows[-1][4]/baseline-1)*100),
                      preHourPeakPct=percent((max(c[2] for c in rows)/baseline-1)*100),
                      preHourQuality="thin_candle" if min(c[5] for c in rows)<100
                      else "observed_price")
    if len(prior)>=2:
        low=prior[0]
        best=(0.0,low,low)
        for c in prior[1:]:
            gain=c[1]/low[1]-1
            if gain>best[0]:
                best=(gain,low,c)
            if c[1]<low[1]:
                low=c
        result.update(prior24hRisePct=percent(best[0]*100),
                      prior24hComplete=len(prior)==288 and all(c[0]==floor-DAY+i*INTERVAL for i,
                      c in enumerate(prior)),
                      prior24hQuality="thin_candle" if min(best[1][5],best[2][5])<100
                      else "observed_price")
    growth=any(w["label"] in ("1h","24h","72h") and w["status"]=="measured" and (w["grossPct"]
        or 0)>=50 for w in windows)
    measured=any(w["label"] in ("1h","24h","72h") and w["status"]=="measured" for w in windows)
    prior_jump=(result["preHourQuality"]=="observed_price" and (result["preHourPeakPct"] or 0)>=50
                or result["prior24hQuality"]=="observed_price" and (result["prior24hRisePct"]
                or 0)>=50)
    if prior_jump:
        result["label"]="after_prior_jump"
    elif result["preHourQuality"]=="observed_price" and growth:
        result["label"]="before_later_growth"
    elif growth:
        result["label"]="later_growth_prior_unknown"
    elif result["preHourQuality"]=="observed_price" and measured:
        result["label"]="no_50pct_event"
    return result


def stored_markout_matches(post: dict[str, Any], proof: dict[str, Any], now: int) -> bool:
    example = post["_example"]
    if example is None:
        return True
    h = example.get("horizon_hours")
    if type(h) is not int or h not in (1,24,72) or example.get("evidence_hash") != proof["hash"]:
        return False
    evaluated = post["_evaluated"]
    if not evaluated or evaluated < proof["fetched"] or evaluated > now:
        return False
    window = next(w for w in price_windows(proof, post["_at"], evaluated) if w["label"]==f"{h}h")
    if window["status"] not in ("measured","thin"):
        return False
    fields = {
        "entry_at": parse_iso(window["entryAt"],now),"exit_at": parse_iso(window["exitAt"],now),
        "entry_usd":window["entryUsd"],"exit_usd":window["exitUsd"],
        "gross_return":window["grossPct"]/100,"net_return":window["netPct"]/100,
    }
    for k, v in fields.items():
        actual = numeric(example.get(k))
        if actual is None or v is None:
            return False
        if k in ("entry_at", "exit_at"):
            if actual != v:
                return False
        else:
            tolerance = (
                max(1e-15, abs(v)*1e-8) if k.endswith("_usd") else max(1e-8, abs(v)*1e-8)
            )
            if abs(actual-v) > tolerance:
                return False
    return True


def annotate(post: dict[str, Any], proofs: dict[str, dict[str, Any]], cutoff: int,
             *, historical: bool = False) -> dict[str, Any] | None:
    choices = []
    for h in post["_hashes"]:
        proof = proofs.get(h)
        if proof is None or proof["mint"] != post["mint"]:
            continue
        if post["_source"]=="example" and not stored_markout_matches(post,proof,cutoff):
            continue
        if proof["fetched"]>cutoff:
            continue
        wins = price_windows(proof,post["_at"],cutoff)
        before = timing(proof,post["_at"],cutoff,wins)
        # Choice by coverage, never by gain/return direction.
        score=(before["preHourPct"] is not None,sum(w["status"] in ("measured","thin")
            for w in wins),
               proof["fetched"],h)
        choices.append((score,proof,wins,before))
    if not choices:
        # A separate verified same-mint pool proof (not a price match for this
        # publication) can establish membership of independent literal evidence.
        if historical or post["_source"]=="example":
            return None
        matching=[p for p in proofs.values() if p["mint"]==post["mint"] and p["fetched"]<=cutoff]
        if not matching:
            return None
        proof=max(matching,key=lambda p:(p["fetched"],p["hash"]))
        wins=[unknown_window(label) for label,_ in WINDOWS]
        before=unknown_timing()
    else:
        _,proof,wins,before=max(choices,key=lambda item:item[0])
    return {**post,"evidenceHash":proof["hash"],"windows":wins,"timing":before}


def projection(p: dict[str, Any]) -> dict[str, Any]:
    return {"id":p["id"],"url":p["url"],"handle":p["handle"],"at":iso(p["_at"]),
            "firstSeenAt":iso(p["_seen"]),"linkedAt":iso(p["_linked"]),"sourceHash":p["sourceHash"],
            "excerpt":p["excerpt"],"mode":p["mode"],"claims":p["claims"],"editedObserved":None,
            "warningObserved":p["warningObserved"],"evidenceHash":p["evidenceHash"],"timing":p[
            "timing"],
            "windows":p["windows"]}


def normalize_tokens(text: str) -> set[str]:
    return {w for w in re.findall(r"[^\W\d_]{4,}",unicodedata.normalize("NFKC",text).casefold())
            if w not in STOP}


def similarity(a: dict[str, Any], b: dict[str, Any]) -> float | None:
    if a["mint"]!=b["mint"] or a["handle"]==b["handle"] or abs(a["_at"]-b["_at"])>15*60_000:
        return None
    left_tokens = normalize_tokens(a["_clean"])
    right_tokens = normalize_tokens(b["_clean"])
    if len(left_tokens) < 5 or len(right_tokens) < 5 or len(left_tokens & right_tokens) < 5:
        return None
    value = len(left_tokens & right_tokens) / len(left_tokens | right_tokens)
    return round(value,4) if value>=.35 else None


def direct_edges(posts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result=[]
    sorted_posts=sorted(posts,key=lambda p:(p["_at"],p["id"]))
    for index,a in enumerate(sorted_posts):
        for b in sorted_posts[index+1:]:
            if b["_at"]-a["_at"]>15*60_000:
                break
            v=similarity(a,b)
            if v is not None:
                result.append({"from":a["handle"],"to":b["handle"],"kind":"text_similarity",
                               "minutes":round((b["_at"]-a["_at"])/60000,4),"similarity":v,
                               "evidence":[a["url"],b["url"]]})
                if len(result)>=40:
                    return result
    return result


def recurrence(posts: list[dict[str, Any]], active_authors: set[str]) -> list[dict[str, Any]]:
    by_mint: dict[str,list[dict[str,Any]]] = defaultdict(list)
    for p in posts:
        if p["handle"] in active_authors:
            by_mint[p["mint"]].append(p)
    pairs: dict[tuple[str,str],dict[str,dict[str,Any]]] = defaultdict(dict)
    for mint,items in by_mint.items():
        ordered=sorted(items,key=lambda p:(p["_at"],p["id"]))
        for index,a in enumerate(ordered):
            for b in ordered[index+1:]:
                if b["_at"]-a["_at"]>15*60_000:
                    break
                v=similarity(a,b)
                if v is None:
                    continue
                pair=tuple(sorted((a["handle"],b["handle"])))
                proof={"mint":mint,"gapSeconds":round((b["_at"]-a["_at"])/1000,3),
                       "similarity":v,"evidence":[a["url"],b["url"]],"_day":a["_at"]//DAY}
                if mint not in pairs[pair] or proof["gapSeconds"]<pairs[pair][mint]["gapSeconds"]:
                    pairs[pair][mint]=proof
    result: list[dict[str, Any]] = []
    for pair,mints in pairs.items():
        if len(mints)<2:
            continue
        support=list(mints.values())
        result.append({"authors":list(pair),"distinctMints":len(mints),
                       "utcDays":len({p["_day"] for p in support}),
                       "support":[{k:v for k,v in p.items() if k!="_day"} for p in support[:6]]})
    return sorted(result,key=lambda r:(-r["distinctMints"],-r["utcDays"],r["authors"]))[:20]


def wilson(success: int,n: int) -> list[float]:
    z=1.959963984540054
    p=success/n
    den=1+z*z/n
    ctr=(p+z*z/(2*n))/den
    half=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/den
    return [round(max(0,ctr-half),6),round(min(1,ctr+half),6)]


def aggregate(posts: list[dict[str, Any]], label: str, horizon: int, cutoff: int) -> dict[str, Any]:
    eligible=[p for p in posts if p["_at"]+horizon+INTERVAL<=cutoff]
    rows=[(p,next(w for w in p["windows"] if w["label"]==label)) for p in eligible]
    usable=[(p,w) for p,w in rows if w["status"]=="measured"]
    thin=sum(w["status"]=="thin" for _,w in rows)
    n=len(usable)
    days=len({p["_at"]//DAY for p,_ in usable})
    qualified=n>=MIN_TOKENS and days>=MIN_DAYS
    ws=[w for _,w in usable]
    positives=sum(w["netPct"]>0 for w in ws)
    complete=qualified and all(w["mfePct"] is not None and w["maePct"] is not None for w in ws)
    return {"label":label,"eligible":len(eligible),"samples":n,"thinSamples":thin,"days":days,
            "qualified":qualified,"medianGrossPct":round(median(w["grossPct"] for w in ws),6)
            if qualified else None,
            "medianNetPct":round(median(w["netPct"] for w in ws),6) if qualified else None,
            "medianMfePct":round(median(w["mfePct"] for w in ws),6) if complete else None,
            "medianMaePct":round(median(w["maePct"] for w in ws),6) if complete else None,
            "positiveNetRate":round(positives/n,6) if qualified else None,
            "twoXRate":round(sum(w["mfePct"]>=100 for w in ws)/n,6) if complete else None,
            "fiveXRate":round(sum(w["mfePct"]>=400 for w in ws)/n,6) if complete else None,
            "confidence95":wilson(positives,n) if qualified else None}


def cohorts(posts: list[dict[str, Any]], cutoff: int) -> list[dict[str, Any]]:
    groups: dict[tuple[str,str],list[dict[str,Any]]] = defaultdict(list)
    for days in (7,30,90):
        groups["period",f"{days}d"]=[p for p in posts if p["_at"]>=cutoff-days*DAY]
    for p in posts:
        date=datetime.fromtimestamp(p["_at"]/1000,UTC)
        groups["weekday",("Пн","Вт","Ср","Чт","Пт","Сб","Вс")[date.weekday()]].append(p)
        groups["utc_hour",("00–05","06–11","12–17","18–23")[date.hour//6]].append(p)
        for topic in p["_topics"]:
            groups["narrative",topic].append(p)
    result=[]
    for (dim,label),rows in groups.items():
        a=aggregate(rows,"24h",DAY,cutoff)
        result.append({"dimension":dim,"label":label,**{k:a[k] for k in ("eligible","samples",
            "days","medianNetPct","positiveNetRate","confidence95","qualified")}})
    return result[:40]


def build_history(handle: str, records: list[dict[str,Any]], proofs: dict[str,dict[str,Any]],
                  target: str, cutoff: int) -> dict[str,Any] | None:
    eligible: dict[str,dict[str,Any]]={}
    for p in sorted(records,key=lambda q:(q["_at"],q["id"])):
        if (p["handle"]!=handle or p["mint"]==target or not p["_first"]
                or not cutoff-90*DAY<=p["_at"]<cutoff or p["_seen"] is None or p["_linked"] is None
                or p["_seen"]>cutoff or p["_linked"]>cutoff):
            continue
        if p["mint"] in eligible:
            continue
        if any(other["handle"]==handle and other["mint"]==p["mint"] and other["_at"]<p["_at"]
            and annotate(other,proofs,cutoff,historical=False) is not None for other in records):
            continue
        v=annotate(p,proofs,cutoff,historical=True)
        if v:
            eligible[p["mint"]]=v
    # Report example sample is bounded and not a complete historic population.
    selected=list(eligible.values())[:HIST_LIMIT]
    if not selected:
        return None
    n=len(selected)
    measured=sum(any(w["status"]=="measured" for w in p["windows"]) for p in selected)
    calls=[]
    for p in sorted(selected,key=lambda p:(p["_at"],p["id"]),reverse=True)[:20]:
        w=next(w for w in p["windows"] if w["label"]=="24h")
        calls.append({"mint":p["mint"],"url":p["url"],"at":iso(p["_at"]),
                      "sourceHash":p["sourceHash"],"mode":p["mode"],
                      "net24hPct":w["netPct"] if w["status"]=="measured" else None,
                      "quality":w["status"],"evidenceHash":w["evidenceHash"]})
    warnings=sum(bool(p["warningObserved"]) for p in selected)
    return {"asOf":iso(cutoff),"uniqueMints":n,"publicationDays":len({p["_at"]//DAY
        for p in selected}),
            "prospective":sum(p["mode"]=="prospective" for p in selected),
            "retrospective":sum(p["mode"]=="retrospective" for p in selected),
            "unknownMode":sum(p["mode"]=="unknown" for p in selected),"measured":measured,
            "pending":n-measured,
            "first":None,"top3":None,"medianLeadMinutes":None,
            "windows":[aggregate(selected,*w,cutoff) for w in WINDOWS],"cohorts":cohorts(
            selected,cutoff),
            "calls":calls,"callsTruncated":True,
            # published examples never certify complete history
            "entry":{"marketCapMedianUsd":None,"liquidityMedianUsd":None,"tokenAgeMedianMinutes":
            None},
            "alpha":{"status":"unavailable","reason":
            "Нет сопоставимого проверенного контрольного ряда.","medianExcessPct":None},
            "integrity":{"editedObserved":None,"deletedObserved":None,"warningObserved":warnings
            if warnings else None},
            "connections":{"status":"unavailable","items":[],"reason":
            "Нет доказанной связи автора с кошельком/DEV и владельцами других аккаунтов."},
            "limitations":list(HISTORY_LIMITS)}


def empty_dossier(mint: str, status: str, reason: str, archive_at: int | None = None,
                  stale: bool = False) -> dict[str, Any]:
    return {"version":1,"mint":mint,"status":status,"scope":"saved_public_x_author_archive",
            "complete":False,"live":False,"asOf":None,
            "coverage":{"posts":0,"authors":0,"pricedPosts":0,"historyTruncated":True,
                        "postTruncated":True,"archiveAt":iso(archive_at),"stale":stale,"reason":
                        reason},
            "token":{"firstMentionAt":None,"firstAuthor":None,"independentEstimate":None,
                     "coordinationRisk":None,"narratives":[],"summary":[reason],"limitations":
                     list(LIMITS)},
            "posts":[],"authors":[],"edges":[],"recurring":[]}


def build_dossier(mint: str, records: list[dict[str,Any]], proofs: dict[str,dict[str,Any]],
                  now: int, archive_at: int, *, truncated: bool = True) -> dict[str,Any]:
    # Deduplicate exact archive identity; prefer versioned first examples over group
    # context but combine proof references from identical same-text rows only.
    groups: dict[tuple[str,str],list[dict[str,Any]]] = defaultdict(list)
    for p in records:
        groups[p["mint"],p["id"]].append(p)
    unique=[]
    for items in groups.values():
        if len({(p["sourceHash"],p["handle"],p["_at"]) for p in items})!=1:
            continue  # inconsistent snapshot/revision, do not resurrect an earlier text
        ordered=sorted(items,key=lambda p:(p["_source"]!="example",not p["_first"],p["_archive"]))
        best=ordered[0]
        # An independently validated first-example stored markout is kept separate
        # from other same-post proofs; evaluate each example to choose by quality.
        examples=[p for p in ordered if p["_source"]=="example"]
        if examples:
            valid=[p for p in examples if annotate(p,proofs,now)]
            if not valid:
                continue
            best=min(valid,key=lambda p:p["_archive"])
        else:
            best={**best,"_hashes":list(dict.fromkeys(h for p in ordered for h in p["_hashes"]))[
                :5]}
        unique.append(best)
    annotated=[]
    for p in unique:
        if (v:=annotate(p,proofs,now)) is not None:
            annotated.append(v)
    current=sorted([p for p in annotated if p["mint"]==mint],key=lambda p:(p["_at"],p["id"]))
    posts=current[:POST_LIMIT]
    stale=now-archive_at>DAY
    if not posts:
        return empty_dossier(mint,"empty",
            'Нет проверенных буквальных mint-публикаций с доказательством пула в доступной '
                'сохранённой выборке; это не нулевой интерес X.',archive_at,stale)
    earliest=posts[0]["_at"]
    handles: dict[str,list[dict[str,Any]]] = defaultdict(list)
    for p in posts:
        handles[p["handle"]].append(p)
    tied={p["handle"] for p in posts if p["_at"]==earliest}
    first=next(iter(tied)) if len(tied)==1 else None
    authors=[]
    for handle,owned in list(handles.items())[:AUTHOR_LIMIT]:
        hist=build_history(handle,unique,proofs,mint,earliest)
        conclusion=["Первый наблюдаемый архивный автор." if handle==first
            else "Наблюдаемое упоминание в доступной выборке."]
        if hist:
            count, measured = hist["uniqueMints"], hist["measured"]
            conclusion.append(
                f"{count} исторических mint в ограниченной выборке; измерено: {measured}."
            )
        else:
            conclusion.append("Подтверждённая до текущего поста история автора недоступна.")
        authors.append({"handle":handle,"label":"@"+handle,"role":"first_observed"
            if handle in tied else "later_observed",
                        "firstAt":iso(owned[0]["_at"]),"mentions":len(owned),"evidence":[
                        projection(p) for p in owned[:12]],
                        "history":hist,"conclusion":conclusion,"limitations":[
                        "Роль только внутри проверенной архивной выборки."]})
    narratives=[]
    for topic in TOPICS:
        matching=[p for p in posts if topic in p["_topics"]]
        if matching:
            narratives.append({"label":topic,"posts":len(matching),"authors":len({p["handle"]
                for p in matching}),
                               "evidence":[p["url"] for p in matching[:5]]})
    edges=direct_edges(posts)
    recurrent=recurrence(annotated,set(handles))
    summary = [
        f"Подтверждённые сохранённые публичные публикации: {len(posts)}; авторы: {len(handles)}."
    ]
    if first:
        summary.append(f"Первый наблюдаемый в этой выборке: @{first}.")
    if stale:
        summary.append("Архив не свежий; текущий X не проверялся.")
    if edges:
        summary.append(
            f"{len(edges)} прямых наблюдаемых связей сходства текста; "
            "это не доказательство сговора."
        )
    return {"version":1,"mint":mint,"status":"evidence","scope":"saved_public_x_author_archive",
        "complete":False,
            "live":False,"asOf":iso(now),
            "coverage":{"posts":len(posts),"authors":len(handles),
                        "pricedPosts":sum(any(w["status"]=="measured" for w in p["windows"])
                        for p in posts),
                        "historyTruncated":True,"postTruncated":truncated or len(
                        current)>POST_LIMIT or len(handles)>AUTHOR_LIMIT,
                        "archiveAt":iso(archive_at),"stale":stale,
                        "reason":"Ограниченный локальный архив доказательств, live X недоступен."},
            "token":{"firstMentionAt":iso(earliest),"firstAuthor":first,"independentEstimate":
            None,"coordinationRisk":None,
                     "narratives":narratives,"summary":summary,"limitations":list(LIMITS)},
            "posts":[projection(p) for p in posts],"authors":authors,"edges":edges,"recurring":
            recurrent}

