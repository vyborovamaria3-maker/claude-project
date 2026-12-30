"""Stage the exact allowlisted TEST frontend into a fresh non-project directory."""
import argparse,hashlib,json,pathlib,re
ROOT=pathlib.Path(__file__).resolve().parent
# Blob IDs verified against #395 fa84d2cd, normalizing Windows checkouts to LF.
COMMON={
  "package.json": "1a811764754d63c9a82d209740b69b36d23095ca",
  "package-lock.json": "9303e06a3fd7288b345664f3cafb8a98cf0aeb6e",
  "next-env.d.ts": "ce4e94a6b10f160ee021fe18939af160d2927dcf",
  "tailwind.config.ts": "c6508de6d94e8cd4580197c475640e16db634436",
  "postcss.config.js": "12a703d900da8159c30e75acbd2c4d87ae177f62",
  "app/globals.css": "c49aaab88b614acfb648d433abfff9435b40494c",
  "app/adaptive-theme.css": "3d402633e792f199b2752312f4810b0edbead455",
  "app/chart-theme.css": "779c0917b881ae3d17c6dbf9c76bc7a3464f0a1f",
  "app/responsive.css": "e8adfb15132e7368a2596a77213e875c258cec11",
  "app/landing-responsive.css": "f5efaa668ec0f17aafc4f35c1e23877ed2f1b651",
  "lib/i18n/locales.ts": "62308cdcae274bc9fc931f9a78a27278ef0210ca"
}
OVERLAY={"app/layout.tsx","app/miniapp/layout.tsx","app/miniapp/MiniApp.module.css","app/miniapp/page.tsx","app/miniapp/locale.tsx","app/miniapp/messages.ts","app/miniapp/policy.ts","app/miniapp/use-policy.ts","app/miniapp/handoff.ts","next.config.js","proxy.ts","tsconfig.json"}
def git_blob(b):
    return hashlib.sha1(b"blob "+str(len(b)).encode()+b"\x00"+b).hexdigest()
def sha(b):return hashlib.sha256(b).hexdigest()
def read_text(root,rel):
    path=root/rel
    assert path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(root.resolve()),rel
    b=path.read_bytes().replace(b"\r\n",b"\n")
    b.decode("utf-8")
    return b
def build(launcher,output,source_commit):
    assert not output.exists(),"Refusing to overwrite an existing stage"
    assert (launcher/"package-lock.json").is_file()
    assert {p.relative_to(ROOT/"overlay").as_posix() for p in (ROOT/"overlay").rglob("*") if p.is_file()}=={q+".source" for q in OVERLAY}
    files={}
    for rel,expected in COMMON.items():
        b=read_text(launcher,rel)
        assert git_blob(b)==expected, f"Tracked input drift: {rel}; review before updating the manifest"
        files[rel]=b
    for rel in OVERLAY:files[rel]=read_text(ROOT/"overlay",rel+".source")
    # No local .env, API routes, databases, dependency cache, token, or runner
    # state ever enters this stage. All UI paths are explicit.
    output.mkdir(parents=True)
    for rel,b in files.items():
        dst=output/rel;dst.parent.mkdir(parents=True,exist_ok=True);dst.write_bytes(b)
    # Keep TEST templates out of the production TypeScript/lint glob. Materialize
    # review-only JS fixtures in the isolated CI staging tree, not the app graph.
    review_tools={}
    for rel in ("relay/relay.cjs","relay/relay.test.cjs","test_browser.cjs"):
        dst=output/"review-tools"/rel;dst.parent.mkdir(parents=True,exist_ok=True)
        b=read_text(ROOT,rel+".source");dst.write_bytes(b);review_tools[rel]=sha(b)
    assert source_commit is None or re.fullmatch(r"[a-f0-9]{40}",source_commit)
    receipt={"scope":"visual-test-only","base":"fa84d2cd37b724806327285fb806c695566a68df","source_commit":source_commit,"files":{rel:sha(b) for rel,b in sorted(files.items())},"review_tools":review_tools,"lockfile":sha(files["package-lock.json"]),"handoff":False}
    (output/"source-manifest.json").write_text(json.dumps(receipt,indent=2),encoding="utf-8")
    print(f"Prepared {len(files)} verified portable source files (TEST UI only).")
if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--launcher",required=True,type=pathlib.Path)
    p.add_argument("--output",required=True,type=pathlib.Path)
    p.add_argument("--source-commit")
    a=p.parse_args();build(a.launcher.resolve(strict=True),a.output.resolve(),a.source_commit)
