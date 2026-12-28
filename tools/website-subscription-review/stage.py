from pathlib import Path
import tempfile, shutil, os, sys
from contextlib import contextmanager
REPO=Path(__file__).resolve().parents[2]
@contextmanager
def staging():
    with tempfile.TemporaryDirectory(prefix="potapoff-canonical-web-test-") as name:
        d=Path(name)
        backend=d/'src/solana-launcher/backend'
        backend.mkdir(parents=True)
        for folder in ('app','alembic'):
            shutil.copytree(REPO/'solana-launcher/backend'/folder,backend/folder,
                ignore=shutil.ignore_patterns('__pycache__','*.pyc','.env','*.sqlite*','*.db'))
        shutil.copyfile(REPO/'solana-launcher/backend/alembic.ini',backend/'alembic.ini')
        cfg=d/'shared-policy';cfg.mkdir()
        for n in ('test_website_prices_store.py','telegram_test_demo_store.py'):
            shutil.copyfile(REPO/'admin-site/app'/n,cfg/n)
        sys.path[:0]=[str(backend),str(cfg)]
        old=os.getcwd();os.chdir(d)
        try:yield backend,d
        finally:
            os.chdir(old)
            sys.path[:2]=[]
