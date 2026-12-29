"""Bounded public-channel Telegram dossier from saved evidence; no I/O."""

from __future__ import annotations

import math
import re
import unicodedata
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from statistics import median
from typing import Any, TypeGuard
from urllib.parse import urlsplit

POST_LIMIT = 100
CHANNEL_LIMIT = 12
CHANNEL_EVIDENCE_LIMIT = 12
HISTORY_LIMIT = 150
PEER_LIMIT = 1500
MIN_SAMPLES = 5
WINDOWS = (("5m", 5, 2), ("15m", 15, 3), ("1h", 60, 10), ("4h", 240, 30), ("24h", 1440, 90), (
    "72h", 4320, 180))
TOPICS = {
    "AI / технология":
    '(?<!\\w)(?:ai|artificial intelligence|нейросет\\w*|искусственн\\w* интеллект|технологи\\'
        'w*|technology)(?!\\w)',
    "Политика": r"(?<!\w)(?:politic\w*|elections?|trump|biden|политик\w*|выбор\w*|трамп)(?!\w)",
    "Игры": r"(?<!\w)(?:gaming|gamefi|videogame\w*|гейминг|игров\w*|видеоигр\w*)(?!\w)",
    "DeFi": r"(?<!\w)(?:defi|yield farming|lending|lending protocol|кредитовани\w*|фарминг)(?!\w)",
    "Животные / мем": r"(?<!\w)(?:frog|cat|dog|animal|кошк\w*|собак\w*|кот\w*|лягуш\w*)(?!\w)",
    "Знаменитости": r"(?<!\w)(?:celebrity|celebrities|знаменитост\w*|селебрити)(?!\w)",
    "Инфраструктура": r"(?<!\w)(?:infrastructure|validator\w*|инфраструктур\w*|валидатор\w*)(?!\w)",
}
ADDRESS = re.compile(
    r"(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}(?![1-9A-HJ-NP-Za-km-z])")
HANDLE = re.compile(r"[a-z][a-z0-9_]{3,31}")
TELEGRAM_POST = re.compile(r"/(?:s/)?([A-Za-z][A-Za-z0-9_]{3,31})/([1-9][0-9]{0,15})/?")
RESERVED = {"joinchat", "addlist", "proxy", "socks", "share", "login", "iv", "addstickers"}
ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
SENSITIVE = re.compile(
    'bot\\d{6,}:[\\w-]{15,}|(?:api[_ -]?key|session[_ -]?(?:string|token)|secret|password|пар'
        'оль)\\s*[:=]'
    '|-----BEGIN |t\\.me/(?:joinchat/|\\+)|[\\w.%+-]+@[\\w.-]+\\.[a-z]{2,}|(?:\\+\\d[\\s().-]'
        '*){1}\\d(?:[\\s().-]*\\d){8,}',
    re.I,
)
URL = re.compile(r"https?://\S+", re.I)
X_LINK = re.compile(
    r"https://(?:www\.)?(?:x|twitter)\.com/([A-Za-z0-9_]{1,15})"
    r"(?:/status/([1-9][0-9]{0,23}))?(?=[\s.,;!?()\]#?]|$)", re.I
)
WARNING = re.compile(
    '(?<!\\w)(?:beware|avoid|warning|scam|rug risk|осторожно|не покупа\\w*|предупреждени\\w*|'
        'скам)(?!\\w)', re.I)
STOP = {"the", "and", "for", "this", "that", "with", "from", "mint", "contract", "address",
    "token", "buy", "ca", "контракт", "токен", "адрес", "для", "это", "вот", "что", "как", "или",
    "при", "уже", "очень", "тут", "покупай"}
WEEKDAYS = ("Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс")
HOURS = ("00–05", "06–11", "12–17", "18–23")
CAPS = ("< $50k", "$50k–$100k", "$100k–$500k", "≥ $500k")
BASE_LIMITS = [
    'Только сохранённые публичные публикации с буквальным точным mint. Отсутствие записей '
        'не означает отсутствие интереса в Telegram.',
    'История считает первое архивное явное упоминание-колл одного mint на канал в пределах '
        '90 дней; метка колла — эвристика, а не подтверждённая покупка.',
    'Досье не доказывает личность автора, связь с DEV/кошельком, оплату рекламы, '
        'независимость или причинность движения цены.',
]
HISTORY_LIMITS = [
    'Срез строго до первого наблюдаемого упоминания текущего mint; текущий mint исключён. '
        'Поздние вычисления либо непроверяемые даты не используются.',
    'Измерения окон — только цена USD с сохранённой проверяемой точкой входа и завершённым '
        'окном; пик и спад от пика доступны только при ценовой базе. Это не фактическая '
        'прибыль, MAE или максимальная просадка.',
    'Агрегаты скрыты при n < 5; интервалы 95% Wilson — для доли положительных закрытий '
        'наблюдаемой выборки, не вероятность будущей прибыли.',
    'Исходы — сохранённая классификация v19 при зрелом 72ч окне: 2x и падение ≥80% от '
        'наблюдаемого пика; rug означает тип падения, не установленный факт '
        'мошенничества. Пиковый мультипликатор MC/цены не смешивается с ценовой '
        'доходностью.',
    'Когорты 24ч, UTC, по дате наблюдаемого колла. Темы — лексические подсказки из точного '
        'поста, могут пересекаться. MC при колле — сохранённый снимок (до 90 минут до '
        'публикации), а не точная цена исполнения.',
    'Метрики исполнения, возраст, ликвидность, время до 2x и максимального падения не '
        'доказаны текущим архивом; нет полной последовательности цен/ликвидности и '
        'проверенного времени создания.',
    'Нет полной истории версий/удалений и доказанной сопоставимой контрольной группы; '
        'отсутствующие наблюдения не считаются нулями.',
]


def valid_mint(value: object) -> TypeGuard[str]:
    if not isinstance(value, str) or not 32 <= len(value) <= 44:
        return False
    try:
        n = 0
        for char in value:
            n = n * 58 + ALPHABET.index(char)
        return (n.bit_length() + 7) // 8 + len(value) - len(value.lstrip("1")) == 32
    except ValueError:
        return False


def mapping(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def dt(value: Any) -> datetime | None:
    try:
        if isinstance(value, str) and len(value) < 80:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if isinstance(value, datetime):
            return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    except (ValueError, OverflowError):
        pass
    return None


def iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def finite(value: Any, *, positive: bool = False) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    try:
        result = float(value)
    except (OverflowError, ValueError):
        return None
    if not math.isfinite(result) or (positive and result <= 0) or abs(result) > 1e15:
        return None
    return result


def canon_handle(value: Any) -> str | None:
    if not isinstance(value, str) or len(value) > 35:
        return None
    handle = value.lower().removeprefix("@")
    return handle if HANDLE.fullmatch(handle) and handle not in RESERVED else None


def public_url(value: Any) -> tuple[str, str] | None:
    if not isinstance(value, str) or len(value) > 200:
        return None
    try:
        url = urlsplit(value)
        if url.scheme != "https" or url.netloc != "t.me" or url.query or url.fragment:
            return None
        match = TELEGRAM_POST.fullmatch(url.path)
        if not match:
            return None
        handle = canon_handle(match[1])
        return (f"https://t.me/{handle}/{match[2]}", handle) if handle else None
    except ValueError:
        return None


def public_forward(value: Any) -> str | None:
    # Public-web forward captions are often display names, not usernames.
    # Require explicit handle/link, never infer from a caption.
    if not isinstance(value, str):
        return None
    if value.startswith("@"):
        return canon_handle(value)
    match = re.fullmatch(r"https://t\.me/([A-Za-z][A-Za-z0-9_]{3,31})/?", value)
    return canon_handle(match[1]) if match else None


def redacted_text(value: str) -> str | None:
    if SENSITIVE.search(value):
        return None
    value = URL.sub(" ", value)
    value = ADDRESS.sub(" ", value)
    value = re.sub(r"0x[0-9a-f]{40}|(?<!\w)@[\w]+|\d{7,}", " ", value, flags=re.I)
    value = "".join(" " if unicodedata.category(char).startswith("C") else char for char in value)
    return re.sub(r"\s+", " ", value).strip(" ,:;–—|.-")


def verified_post(row: dict[str, Any], mint: object, now: datetime) -> dict[str, Any] | None:
    if row.get("mint") != mint or not valid_mint(mint):
        return None
    parsed = public_url(row.get("url"))
    handle = canon_handle(row.get("handle"))
    text = row.get("text")
    if not parsed or handle != parsed[1] or not isinstance(text, str) or len(text) > 16000:
        return None
    mints = set(candidate for candidate in ADDRESS.findall(text) if valid_mint(candidate))
    if mint not in mints:
        return None
    producer = row.get("producer")
    channel = mapping(row.get("channelMeta"))
    raw = mapping(row.get("messageMeta"))
    from_message = row.get("kind") == "message"
    if from_message:
        if row.get("channelType") != "channel":
            return None
        trusted = (channel.get("broadcast") is True and producer == "mtproto") or (
            channel.get("public_web") is True and producer == "public_web"
        )
    else:
        # Legacy events with no versioned message: public-web or one explicitly verified bounded
        # public-broadcast provenance only. Generic mtproto may have come from a private chat.
        trusted = producer in {"public_web", "bounded_public_mtproto_verified"}
    if not trusted:
        return None
    published = dt(row.get("publishedAt"))
    edited = dt(row.get("editedAt"))
    if not published or published > now or (edited and (edited < published or edited > now)):
        return None
    # Current text is not necessarily the original post. A saved edit is not evidence that
    # this mint was present at original publication; historical ranking excludes such rows.
    revised = edited is not None and edited > published
    observed = edited if revised else published
    single = len(mints) == 1
    clean = redacted_text(text) if single else None
    forward = public_forward(raw.get("forwarded_from"))
    forward_known = bool(raw.get("forwarded_from")) or isinstance(raw.get("is_forwarded"), bool)
    if producer == "public_web" and "forwarded_from" in raw:
        forward_known = True
    is_forward = bool(raw.get("forwarded_from")) or raw.get("is_forwarded") is True
    explicit = row.get("explicit") if isinstance(row.get("explicit"), bool) else None
    if revised or not single:
        explicit = None
    return {
        "url": parsed[0], "handle": handle, "at": iso(observed), "explicit": explicit,
        "excerpt": clean[:125] + ("…" if len(clean) > 125 else "") if clean and len(clean) >= 5
        else None,
        "editedAt": iso(edited), "forwardedFrom": forward,
        "_time": observed, "_published": published, "_revised": revised, "_single": single,
        "_text": clean or "", "_topics": [t for t, pattern in TOPICS.items() if clean
        and re.search(pattern, clean, re.I)],
        "_forwardKnown": forward_known, "_isForward": is_forward, "_message": from_message,
        "_channelId": row.get("channelId") if from_message else None,
        "_warning": bool(clean and WARNING.search(clean)),
        "_xlinks": sorted({
            "https://x.com/" + x.lower() + ("/status/" + sid if sid else "")
            for x, sid in X_LINK.findall(text)
            if x.lower() not in {"home", "search", "intent", "i", "share", "explore", "settings"}
        })[:5] if clean else [],
        "_callAt": dt(row.get("callAt")), "_callExplicit": row.get("callExplicit") is True,
        "_meta": mapping(row.get("callMeta")), "_evaluatedAt": dt(row.get("evaluatedAt")),
        "_outcome": row.get("outcome"), "_roi": finite(row.get("roi"), positive=True),
        "_entryPrice": finite(row.get("entryPrice"), positive=True),
        "_entryCap": finite(row.get("entryCap"), positive=True), "_mint": mint,
    }


def post_projection(post: dict[str, Any]) -> dict[str, Any]:
    return {key: post[key] for key in ("url", "handle", "at", "explicit", "excerpt", "editedAt",
        "forwardedFrom")}


def dedupe_posts(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for post in rows:
        prior = result.get(post["url"])
        if prior is None or (post["_message"] and not prior["_message"]):
            result[post["url"]] = post
        elif prior["_message"] == post["_message"] and post["_time"] > prior["_time"]:
            # When duplicate trusted records disagree, keep the latest observed version,
            # never create two posts or select the more favorable outcome.
            result[post["url"]] = post
    return sorted(result.values(), key=lambda p: (p["_time"], p["url"]))


def token_set(text: str) -> set[str]:
    normalized = unicodedata.normalize("NFKC", text).casefold()
    return {word for word in re.findall(r"[^\W\d_]{3,}", normalized) if word not in STOP}


def graph(posts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_handle: dict[str, dict[str, Any]] = {}
    for p in posts:
        by_handle.setdefault(p["handle"], p)
    first = list(by_handle.values())
    result = []
    for index, cur in enumerate(first):
        tokens = token_set(cur["_text"])
        candidate: tuple[dict[str, Any], float, str, float | None] | None = None
        for prev in first[:index]:
            minutes = (cur["_time"] - prev["_time"]).total_seconds() / 60
            if minutes <= 0:
                continue
            if cur["forwardedFrom"] == prev["handle"]:
                candidate = (prev, minutes, "forward_observed", None)
                break
            if minutes > 15 or len(tokens) < 5:
                continue
            other = token_set(prev["_text"])
            overlap = len(tokens & other)
            similarity = overlap / len(tokens | other) if other else 0
            if len(other) >= 5 and overlap >= 4 and similarity >= .72:
                if candidate is None or similarity > (candidate[3] or 0):
                    candidate = (prev, minutes, "text_similarity", similarity)
        if candidate:
            prev, minutes, kind, selected_similarity = candidate
            result.append({
                "from": prev["handle"],
                "to": cur["handle"],
                "kind": kind,
                "minutes": round(minutes, 2),
                "similarity": round(selected_similarity, 3)
                if selected_similarity is not None else None,
                "evidence": [prev["url"], cur["url"]],
            })
    return result[:40]


def window_sample(post: dict[str, Any], label: str, minutes: int, tolerance: int, as_of:
    datetime) -> tuple[float, float | None, float | None] | None:
    called = post["_callAt"]
    if not called or called + timedelta(minutes=minutes) > as_of:
        return None
    meta = post["_meta"]
    written = dt(meta.get("outcome_windows_updated_at"))
    if (meta.get("outcome_windows_version") != 2 or not written or written > as_of
            or (post["_evaluatedAt"] and post["_evaluatedAt"] > as_of)):
        return None
    window = mapping(mapping(meta.get("outcome_windows")).get(label))
    target = dt(window.get("target_at"))
    observed = dt(window.get("observed_at"))
    expected = called + timedelta(minutes=minutes)
    if (window.get("complete") is not True or window.get("minutes") != minutes or not target
        or target != expected
            or not observed or observed < called or observed > target or written < target
            or (target - observed).total_seconds() > tolerance * 60 or type(window.get(
            "samples")) is not int or window["samples"] < 1):
        return None
    base = post["_entryPrice"]
    close_price = finite(window.get("close_price_usd"), positive=True)
    if base is None or close_price is None:
        return None
    close = finite(close_price / base, positive=True)
    if close is None or finite((close - 1) * 100) is None or (close - 1)*100 > 1e9:
        return None
    # The legacy writer prefers market-cap multiples. Price close can be reconstructed
    # from independently stored price snapshots; never reinterpret an MC peak as price.
    peak = finite(window.get("peak_multiple"), positive=True) if window.get(
        "baseline_kind") == "price" else None
    saved_close = finite(window.get("close_multiple"), positive=True)
    if peak is not None and (saved_close is None or abs(saved_close - close) > max(1e-5,
        close * 1e-5) or peak + 1e-5 < close or finite((peak - 1) * 100) is None
        or (peak - 1)*100 > 1e9):
        peak = None
    drawdown = max(-100.0, min(0.0, (close / peak - 1) * 100)) if peak is not None else None
    return ((close - 1) * 100, (peak - 1) * 100 if peak is not None else None, drawdown)


def wilson(success: int, n: int) -> list[float] | None:
    if n < MIN_SAMPLES:
        return None
    p = success / n
    z = 1.959963984540054
    den = 1 + z*z/n
    ctr = (p + z*z/(2*n))/den
    half = z*math.sqrt(p*(1-p)/n + z*z/(4*n*n))/den
    return [round(max(0.0, ctr-half), 6), round(min(1.0, ctr+half), 6)]


def rounded_med(values: list[float]) -> float | None:
    return round(median(values), 4) if len(values) >= MIN_SAMPLES else None


def window_summary(calls: list[dict[str, Any]], label: str, minutes: int, tolerance: int, as_of:
    datetime) -> dict[str, Any]:
    eligible = [p for p in calls if p["_callAt"] + timedelta(minutes=minutes) <= as_of]
    samples = [v for p in eligible if (v := window_sample(p, label, minutes, tolerance,
        as_of)) is not None]
    n = len(samples)
    positives = sum(v[0] > 0 for v in samples)
    peaks = [v[1] for v in samples if v[1] is not None]
    drawdowns = [v[2] for v in samples if v[2] is not None]
    # The denominator in the wire contract is close-price windows; do not report
    # peak statistics using a hidden, different denominator.
    peaks_comparable = n >= MIN_SAMPLES and len(peaks) == n
    return {"label": label, "eligible": len(eligible), "samples": n, "medianReturnPct":
        rounded_med([v[0] for v in samples]),
            "medianPeakPct": rounded_med(peaks) if peaks_comparable else None,
            "medianDrawdownPct": rounded_med(drawdowns) if peaks_comparable else None,
            "positiveRate": round(positives/n, 6) if n >= MIN_SAMPLES else None,
            "twoXRate": round(sum(p >= 100 for p in peaks)/n, 6) if peaks_comparable else None,
            "fiveXRate": round(sum(p >= 400 for p in peaks)/n, 6) if peaks_comparable else None,
            "confidence95": wilson(positives, n)}


def qualified_call(post: dict[str, Any], current_mint: str, as_of: datetime) -> bool:
    at = post["_callAt"]
    return bool(post["_mint"] != current_mint and post["explicit"] is True and post["_callExplicit"]
                and not post["_revised"] and post["_single"] and at and at == post["_published"]
                and as_of - timedelta(days=90) <= at < as_of)


def prior_calls(posts: list[dict[str, Any]], mint: str, as_of: datetime) -> list[dict[str, Any]]:
    unique: dict[tuple[str, str], dict[str, Any]] = {}
    for p in sorted(posts, key=lambda x: (x["_time"], x["url"])):
        if qualified_call(p, mint, as_of):
            unique.setdefault((p["handle"], p["_mint"]), p)
    return list(unique.values())


def evaluation(post: dict[str, Any], as_of: datetime) -> str | None:
    at = post["_callAt"]
    stamp = post["_evaluatedAt"]
    meta = post["_meta"]
    observed = finite(meta.get("observed_hours"))
    collapse = finite(meta.get("final_to_peak"))
    roi = post["_roi"]
    if (not at or at + timedelta(hours=72) > as_of or not stamp or stamp > as_of
        or stamp < at + timedelta(hours=72)
            or meta.get("evaluation_window_hours") != 72 or observed is None or observed < 72
            or observed > 72.01
            or meta.get("causal_call_baseline") is not True or meta.get(
            "loss_requires_full_horizon") is not True
            or roi is None or collapse is None or not 0 <= collapse <= 1):
        return None
    if collapse <= .2:
        derived = "win_then_rug" if roi >= 2 else "rug"
    else:
        derived = "win" if roi >= 2 else "loss"
    return derived if post["_outcome"] == derived else None


def entry_cap(p: dict[str, Any], as_of: datetime) -> float | None:
    updated = dt(p["_meta"].get("outcome_windows_updated_at"))
    evaluated = p["_evaluatedAt"]
    # No separate creation-time snapshot timestamp is archived on a call; require an
    # existing pre-cutoff evaluation or window computation to prove the value was known.
    stamps = [s for s in (updated, evaluated) if s and p["_callAt"] <= s <= as_of]
    # A later evaluator could update the call baseline; without field history do not
    # use a snapshot if any known mutation is after the cutoff.
    if any(s and s > as_of for s in (updated, evaluated)):
        return None
    return p["_entryCap"] if stamps else None


def cap_group(cap: float) -> str:
    return CAPS[0] if cap < 50_000 else CAPS[1] if cap < 100_000 else CAPS[
        2] if cap < 500_000 else CAPS[3]


def cohorts(calls: list[dict[str, Any]], as_of: datetime) -> list[dict[str, Any]]:
    groups: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    for days in (7, 30, 90):
        groups["period", f"{days}d"] = [p for p in calls if p["_callAt"] >= as_of - timedelta(
            days=days)]
    for p in calls:
        at = p["_callAt"]
        groups["weekday", WEEKDAYS[at.weekday()]].append(p)
        groups["utc_hour", HOURS[at.hour // 6]].append(p)
        cap = entry_cap(p, as_of)
        if cap is not None:
            groups["market_cap", cap_group(cap)].append(p)
        for topic in p["_topics"]:
            groups["narrative", topic].append(p)
    result = []
    for (dim, label), rows in groups.items():
        w = window_summary(rows, "24h", 1440, 90, as_of)
        result.append({"dimension": dim, "label": label, **{k: w[k] for k in ("samples",
            "eligible","medianReturnPct","positiveRate","confidence95")}})
    return result[:40]


def build_history(handle: str, rows: list[dict[str, Any]], peers: list[dict[str, Any]], mint: str,
                  as_of: datetime, truncated: bool, peers_truncated: bool) -> dict[str, Any]:
    rows = [p for p in dedupe_posts(rows) if p["handle"] == handle and p["_time"] < as_of and p[
        "_mint"] != mint]
    calls = prior_calls(rows, mint, as_of)
    n = len(calls)
    outcomes = [out for p in calls if (out := evaluation(p, as_of)) is not None]
    evaluated = len(outcomes)
    wins = sum(o in {"win", "win_then_rug"} for o in outcomes)
    rugs = sum(o in {"rug", "win_then_rug"} for o in outcomes)
    limitations = list(HISTORY_LIMITS)
    if truncated:
        limitations.append(
            "История ограничена размером выборки; охват 7/30/90 дней не гарантируется.")
    ranked: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for p in prior_calls(dedupe_posts(rows + peers), mint, as_of):
        ranked[p["_mint"]].append(p)
    comparable = first = top3 = 0
    leads = []
    if not peers_truncated and not truncated:
        for p in calls:
            candidates = sorted(ranked[p["_mint"]], key=lambda q: q["_callAt"])
            if len(candidates) < 2 or sum(q["_callAt"] == p["_callAt"] for q in candidates) != 1:
                continue
            comparable += 1
            rank = 1 + sum(q["_callAt"] < p["_callAt"] for q in candidates)
            top3 += int(rank <= 3)
            if rank == 1:
                first += 1
                leads.append((candidates[1]["_callAt"] - p["_callAt"]).total_seconds() / 60)
    if comparable:
        limitations.append(
            "Первый/топ-3 только среди точных mint с ≥2 наблюдаемыми публичными каналами: "
            f"{comparable} из {n}; не весь Telegram."
        )
    else:
        limitations.append(
            'Нет достаточного сравнительного покрытия других каналов для первого/топ-3 и '
                'опережения.')
    originality_known = [p for p in calls if p["_forwardKnown"]]
    forwarded = sum(p["_isForward"] for p in originality_known)
    edited = sum(bool(p["_revised"]) for p in rows)
    warned = sum(p["_warning"] for p in rows)
    if edited or warned:
        limitations.append(
            'Редактирование и слова-предупреждения считаются только как наблюдаемые '
                'признаки; нет доказательства удаления или факта мошенничества.')
    links: dict[tuple[str, str], list[str]] = defaultdict(list)
    for p in rows:
        if p["forwardedFrom"] and p["forwardedFrom"] != handle:
            links["forward_observed", p["forwardedFrom"]].append(p["url"])
        for x in p["_xlinks"]:
            links["x_link_observed", x].append(p["url"])
    connections = [{"kind": k, "target": h, "evidence": list(dict.fromkeys(urls))[:3]} for (k,h),
        urls in list(links.items())[:10]]
    caps = [c for p in calls if (c := entry_cap(p, as_of)) is not None]
    call_rows = []
    for p in sorted(calls, key=lambda x: (x["_callAt"], x["url"]), reverse=True)[:20]:
        sample = window_sample(p, "24h", 1440, 90, as_of)
        outcome = evaluation(p, as_of)
        if outcome is None and p["_callAt"] + timedelta(hours=72) > as_of:
            outcome = "pending"
        call_rows.append({"mint": p["_mint"], "at": iso(p["_callAt"]), "url": p["url"],
                          "outcome": outcome, "return24hPct": round(sample[0], 4) if sample
                          else None})
    return {"asOf": iso(as_of), "uniqueMints": n, "evaluated": evaluated, "pending": n-evaluated,
            "wins": wins if evaluated else None, "rugs": rugs if evaluated else None,
            "winThenRug": sum(o == "win_then_rug" for o in outcomes) if evaluated else None,
            "winRate": round(wins/evaluated, 6) if evaluated >= MIN_SAMPLES else None,
            "rugRate": round(rugs/evaluated, 6) if evaluated >= MIN_SAMPLES else None,
            "first": first if comparable else None, "top3": top3 if comparable else None,
            "medianLeadMinutes": rounded_med(leads), "originalityKnown": len(originality_known),
            "forwarded": forwarded if originality_known else None,
            "windows": [window_summary(calls, *w, as_of) for w in WINDOWS],
            "calls": call_rows, "callsTruncated": n > len(call_rows) or truncated,
            "cohorts": cohorts(calls, as_of),
            "entry": {"marketCapMedianUsd": rounded_med(caps), "liquidityMedianUsd": None,
                      "tokenAgeMedianMinutes": None, "timeTo2xMedianMinutes": None,
                      "timeToDrawdownMedianMinutes": None},
            "alpha": {"status": "unavailable", "reason":
            'Нет сопоставимой контрольной группы с подтверждёнными ценовыми окнами и '
                'единым временем измерения.', "medianExcessPct": None},
            "integrity": {"editedObserved": edited if edited else None, "deletedObserved": None,
            "warningObserved": warned if warned else None},
            "connections": {"status": "evidence" if connections else "unavailable", "items":
            connections,
                            "reason":
                            'Наблюдаемые прямые публичные ссылки/пересылки; не '
                            'доказательство общей личности.' if connections
                            else 'Нет подтверждённых прямых ссылок/пересылок в наблюдаемой '
                            'истории.'},
            "limitations": limitations}


def build_dossier(mint: str, current_rows: list[dict[str, Any]], history_by_handle: dict[str,
    list[dict[str, Any]]],
                  peers: list[dict[str, Any]], now: datetime, *, post_truncated: bool = False,
                  history_truncated: set[str] | None = None, peers_truncated:
                  bool = False) -> dict[str, Any]:
    history_truncated = history_truncated or set()
    posts_all = dedupe_posts([p for row in current_rows if (p := verified_post(row, mint, now))])
    posts = posts_all[:POST_LIMIT]
    by_handle: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for p in posts:
        by_handle[p["handle"]].append(p)
    as_of = posts[0]["_time"] if posts else None
    explicit_by_channel = [[p for p in ps if p["explicit"] is True] for ps in by_handle.values()]
    first_calls = sorted((ps[0] for ps in explicit_by_channel if ps), key=lambda p: p["_time"])
    first = first_calls[0] if first_calls and (len(first_calls) == 1 or first_calls[1][
        "_time"] != first_calls[0]["_time"]) else None
    edges = graph(posts)
    narratives = []
    for topic in TOPICS:
        matching = [p for p in posts if topic in p["_topics"]]
        if matching:
            narratives.append({"label": topic, "posts": len(matching), "channels": len({p[
                "handle"] for p in matching}), "evidence": [p["url"] for p in matching[:5]]})
    channels = []
    known_peers = [p for row in peers if as_of and (p := verified_post(row, row.get("mint"),
        as_of))]
    for handle, owned in list(by_handle.items())[:CHANNEL_LIMIT]:
        calls = [p for p in owned if p["explicit"] is True]
        role = "first_observed" if first and first[
            "handle"] == handle else "later_observed" if calls else "mention_only"
        history = None
        limits = ["Время и роль относятся только к сохранённой наблюдаемой выборке."]
        if as_of and handle in history_by_handle:
            archived = [p for row in history_by_handle[handle] if (p := verified_post(row,
                row.get("mint"), as_of))]
            history = build_history(handle, archived, known_peers, mint, as_of,
                handle in history_truncated, peers_truncated)
        else:
            limits.append("Нет доказанного связанного публичного архива истории канала.")
        conclusion = ["Первый наблюдаемый явный колл." if role == "first_observed" else
                      "Явные коллы наблюдались после первого либо время первого неоднозначно."
                      if calls else
                      "Сохранённое упоминание; явный колл не подтверждён."]
        if history:
            conclusion.append(
                f"{history['uniqueMints']} уникальных исторических mint в ограниченном архиве; "
                f"{history['evaluated']} зрелых исходов."
            )
            window = next(w for w in history["windows"] if w["label"] == "24h")
            if window["medianReturnPct"] is not None:
                conclusion.append(
                    f"Медиана цены через 24ч по {window['samples']} измеренным прошлым окнам: "
                    f"{window['medianReturnPct']:+.1f}%; не фактическая прибыль."
                )
        channels.append({"handle": handle, "label": f"@{handle}", "role": role, "firstAt": owned[
            0]["at"],
                         "firstCallAt": calls[0]["at"] if calls else None, "mentions": len(
                         owned), "explicitCalls": len(calls),
                         "evidence": [post_projection(p) for p in owned[:
                         CHANNEL_EVIDENCE_LIMIT]], "history": history,
                         "conclusion": conclusion, "limitations": limits})
    if posts:
        explicit_count = sum(p["explicit"] is True for p in posts)
        summary = [
            f"В сохранённой публичной выборке {len(posts)} публикаций, "
            f"{len(by_handle)} каналов, явных коллов: {explicit_count}."
        ]
    else:
        summary = [
            "Нет подтверждённых публичных записей по точному mint в доступной "
            "сохранённой выборке; это не нулевой интерес."
        ]
    if first:
        summary.append(f"Первый наблюдаемый явный колл: @{first['handle']}.")
    if edges:
        summary.append(
            f"Наблюдаемые признаки распространения: {len(edges)} связей по времени и "
            "сходству/пересылке. Не доказывает оплату рекламы."
        )
    limits = list(BASE_LIMITS)
    if any(p["_revised"] for p in posts):
        limits.append(
            'Для отредактированных публикаций используется время наблюдаемой версии; '
                'первоначальное содержание и колл не доказаны.')
    if not posts:
        limits.append(
            'История авторов, нарратив, координация и динамика не вычисляются без '
                'публичного доказательства.')
    limits.append(
        'Цена до/после текущих публикаций, связь с DEV и рыночный alpha здесь не '
            'подтверждены; используйте только доступные независимо измеренные данные.')
    return {"version":1,"mint":mint,"status":"evidence" if posts else "empty","scope":
        "saved_public_channel_archive","complete":False,
            "asOf":iso(now) if posts else None, "coverage":{"posts":len(posts),"channels":len(
            by_handle),
            "explicitCalls":sum(p["explicit"] is True for p in posts),
              "historyTruncated":bool(history_truncated) or peers_truncated,"postTruncated":
              post_truncated or len(posts_all)>POST_LIMIT or len(by_handle)>CHANNEL_LIMIT,
              "reason":"Ограниченный локальный архив, не полное покрытие Telegram." if posts
              else "Нет проверенных точных публичных записей в локальном архиве."},
            "token":{"firstMentionAt":posts[0]["at"] if posts else None,"firstCallAt":
            first_calls[0]["at"] if first_calls else None,
                     "firstChannel":first["handle"] if first else None,"independentEstimate":
                     None,"coordinationRisk":None,
                     "narratives":narratives,"summary":summary,"limitations":limits},
            "channels":channels,"edges":edges,"posts":[post_projection(p) for p in posts]}

