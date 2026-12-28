from contextlib import closing
import sqlite3,sys,tempfile,unittest,random
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor


class StoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from app import test_website_prices_store as p
        from app import telegram_test_demo_store as d
        cls.p,cls.d=p,d
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.volume=Path(self.temp.name)/'ctrl'
        self.d.initialize(self.volume)
    def test_zero_on_read_without_write(self):
        db=self.volume/self.d.NAME
        before=db.read_bytes()
        self.assertEqual(self.p.read_prices(self.volume),(0,0,0))
        self.assertEqual(db.read_bytes(),before)
    def test_exact_precision_and_reopen(self):
        p=self.p
        a=p.set_prices(self.volume,"0.123456789","2.000001",0)
        self.assertEqual((123456789,2000001,1),a)
        self.assertEqual(a,p.read_prices(self.volume))
        self.assertEqual(p.quote(a,"SOL")["amount_units"],"123456789")
        self.assertEqual(p.quote(a,"USDT")["amount"],"2.000001")
        self.assertEqual(p.quote(a,"USDT")["mint"],p.USDT_MINT)
        self.assertIsNone(p.quote(a,"SOL")["mint"])
    def test_currency_precision_codes(self):
        for v,c in [('1e3','SOL'),(' 1','USDT'),('0.0000001','USDT'),('0.0000000001','SOL'),('-1','SOL'),
            ('+2','SOL'),('12345678901234567','SOL'),('0x1','USDT'),('NaN','SOL'),('1,2','USDT'),
            ('','SOL'),(0,'SOL'),('１','SOL'),('1','USD'),('9007199.254740992','SOL')]:
            with self.subTest(v=v,c=c),self.assertRaises(ValueError): self.p.to_units(v,c)
        self.assertEqual(self.p.to_units('9007199.254740991','SOL'),self.p.MAX_UNITS)
        for c in ('SOL','USDT'):
            rng=random.Random(44)
            for x in [0,1,1000,10**9,self.p.MAX_UNITS]+[rng.randint(0,self.p.MAX_UNITS) for _ in range(250)]:
                self.assertEqual(x,self.p.to_units(self.p.from_units(x,c),c))
    def test_snapshotted_amount_is_independent(self):
        a=self.p.set_prices(self.volume,'1','123',0)
        q=self.p.quote(a,'USDT')
        b=self.p.set_prices(self.volume,'2','789',1)
        self.assertEqual(q['amount'],'123');self.assertEqual(q['pricing_revision'],1)
        self.assertEqual(self.p.quote(b,'USDT')['amount'],'789')
    def test_disabled_means_unavailable_for_one_only(self):
        a=self.p.set_prices(self.volume,'0','11',0)
        self.assertEqual(['USDT'],self.p.output(a)['methods'])
        with self.assertRaises(ValueError): self.p.quote(a,'SOL')
        a=self.p.set_prices(self.volume,'1','0',1)
        self.assertEqual(['SOL'],self.p.output(a)['methods'])
        with self.assertRaises(ValueError): self.p.quote(a,'USDT')
    def test_demopolicy_revision_independent(self):
        self.p.set_prices(self.volume,'1','2',0)
        self.assertEqual(self.d.read(self.volume),(False,0))
        self.d.set_enabled(self.volume,True,0)
        self.assertEqual(self.p.read_prices(self.volume).revision,1)
        with self.assertRaises(self.d.StaleRevision): self.p.set_prices(self.volume,'3','4',0)
        self.assertEqual(self.p.read_prices(self.volume),(10**9,2*10**6,1))
        self.assertEqual(self.p.set_prices(self.volume,'1','2',1).revision,1)
    def test_concurrent_compare_and_swap(self):
        def fn(n):
            try: self.p.set_prices(self.volume,str(n),'1',0);return True
            except self.d.StaleRevision: return False
        with ThreadPoolExecutor(2) as ex: self.assertEqual(sorted(ex.map(fn,(1,2))),[False,True])
    def test_wrong_volume_rejected(self):
        (self.volume/self.d.MARKER).write_text('production-like',encoding='ascii')
        with self.assertRaises(self.d.PolicyUnavailable): self.p.read_prices(self.volume)
        with self.assertRaises(self.d.PolicyUnavailable): self.p.set_prices(self.volume,'1','5',0)
    def test_corrupt_rows_fail_closed(self):
        self.p.set_prices(self.volume,'1','5',0)
        with closing(sqlite3.connect(self.volume/self.d.NAME)) as c, c:
            c.execute('DELETE FROM test_website_prices')
        with self.assertRaises(self.d.PolicyUnavailable): self.p.read_prices(self.volume)

if __name__=='__main__': unittest.main(verbosity=2)
