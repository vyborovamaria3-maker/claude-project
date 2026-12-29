"""Only mock MTProto objects, no client session or provider calls."""
import asyncio
import datetime
import unittest
from types import SimpleNamespace as NS

from telegram_global_free import global_exact, quota_state, ticker_candidates

MINT = "E6LZCrWqJTCG9ap3hFe956PRNkMgZ2Jyx2Btx3fBpump"
NOW = datetime.datetime.now(datetime.timezone.utc)


class Channel:
    def __init__(self, ident, handle, broadcast=True, megagroup=False):
        self.id, self.username, self.broadcast, self.megagroup = ident, handle, broadcast, megagroup


class RPCError(Exception):
    pass


class FloodWaitError(Exception):
    seconds = 90


class PrivateMessage:
    peer_id = NS(channel_id=2)
    @property
    def message(self):
        raise AssertionError("private message must not be read")


class Reader:
    Channel = Channel
    RPCError = RPCError
    FloodWaitError = FloodWaitError

    @staticmethod
    def exact_mint(text, mint):
        return mint in (text or "").split()

    @staticmethod
    def safe_rows(messages, mint, channel, channel_id):
        return [{"source_url":f"https://t.me/{channel}/{m.id}", "occurred_at":NOW.isoformat(),
                 "platform":"telegram", "evidence_kind":"exact_public_text"}
                for m in messages if Reader.exact_mint(m.message,mint)]


def quota(remains=1, free=None, wait=None):
    return NS(total_daily=3, remains=remains, stars_amount=10, query_is_free=free, wait_till=wait)


def check(**kw):
    return ("check", kw)


def search(**kw):
    return ("search", kw)


def peer():
    return "empty"


def message(ident=1, channel=1, text=MINT):
    return NS(id=ident, peer_id=NS(channel_id=channel), message=text, date=NOW)


class Client:
    def __init__(self, preflight, response):
        self.preflight, self.response, self.calls = preflight,response,[]
    async def __call__(self, request):
        self.calls.append(request)
        if request[0]=="check":
            return self.preflight
        if isinstance(self.response,Exception):
            raise self.response
        return self.response


class GlobalTests(unittest.TestCase):
    def execute(self, q, *, enabled=True, response=None):
        default=NS(chats=[Channel(1,"publicauth"),Channel(2,None),Channel(3,"privategroup",False,True)],
                   messages=[message(),PrivateMessage(),message(3,3)],search_flood=None)
        client=Client(q, response if response is not None else default)
        result=asyncio.run(global_exact(client,MINT,Reader,enabled=enabled,api=(check,search,peer)))
        return client,result

    def test_free_remaining_slots_and_public_only(self):
        c,r=self.execute(quota())
        self.assertEqual(len(c.calls),2)
        self.assertEqual(c.calls[1][1]["allow_paid_stars"],0)
        self.assertEqual(c.calls[1][1]["limit"],10)
        self.assertEqual(r["status"],"checked_bounded")
        self.assertEqual(len(r["rows"]),1)
        self.assertTrue(r["rows"][0]["public_broadcast_verified"])

    def test_cached_free_even_no_slots(self):
        c,r=self.execute(quota(0,True))
        self.assertEqual(len(c.calls),2)
        self.assertEqual(r["status"],"checked_bounded")

    def test_quota_blocked_invalid_and_disabled(self):
        for q in (quota(0),quota(1,None,4100000000)):
            c,r=self.execute(q)
            self.assertEqual(len(c.calls),1)
            self.assertEqual(r["status"],"free_quota_unavailable")
        c,r=self.execute(quota(-1))
        self.assertEqual(len(c.calls),1)
        self.assertEqual(r["status"],"quota_unavailable")
        c,r=self.execute(quota(),enabled=False)
        self.assertEqual(c.calls,[])
        self.assertEqual(r["status"],"disabled")

    def test_race_payment_or_flood_never_retried(self):
        for error,status in [(RPCError(),"telegram_rejected"),(FloodWaitError(),"rate_limited")]:
            c,r=self.execute(quota(),response=error)
            self.assertEqual(len(c.calls),2)
            self.assertEqual(r["status"],status)
            self.assertEqual(r["rows"],[])

    def test_ticker_is_ambiguous_only(self):
        values=[message(1,text="$ZC nice"),message(2,text="$ZCA"),message(3,text="ZC"),
                message(4,text=MINT+" $ZC"),message(5,channel=2,text="$ZC")]
        found=ticker_candidates(values,MINT,"ZC","publicauth",1,Reader)
        self.assertEqual(len(found),1)
        self.assertEqual(found[0]["evidence_kind"],"ambiguous_verified_ticker")


if __name__=="__main__":
    unittest.main()

