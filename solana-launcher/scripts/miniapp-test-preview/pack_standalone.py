"""Package only the self-contained Windows Next standalone runtime; no local credentials."""
import argparse,hashlib,json,os,pathlib,re,shutil,subprocess,zipfile
ROOT=pathlib.Path(__file__).resolve().parent
def sha(b):return hashlib.sha256(b).hexdigest()
def verify_runtime(root):
    assert root.is_dir()
    assert (root/"server.js").is_file() and (root/"package.json").is_file()
    assert (root/"node_modules"/"next"/"package.json").is_file()
    assert (root/".next/BUILD_ID").is_file()
    package=json.loads((root/"node_modules/next/package.json").read_text(encoding="utf-8"))
    return package["version"]
def safe_path(root,p):
    assert p.resolve().is_relative_to(root.resolve()),"Escaped artifact root"
    # Refuse filesystem indirections from build outputs rather than archive arbitrary
    # runner paths. GitHub Windows runner must produce a flat portable runtime.
    assert not p.is_symlink() and not (getattr(p,"is_junction",lambda:False)()),"Unexpected indirection"
def walk(root):
    for base,dirs,files in os.walk(root,followlinks=False):
        for d in dirs:safe_path(root,pathlib.Path(base)/d)
        for f in files:
            p=pathlib.Path(base)/f;safe_path(root,p)
            rel=p.relative_to(root).as_posix()
            lower=rel.lower()
            if ".git" in lower.split("/") or lower.startswith(".next/cache/"):
                continue
            # Next runtime dependencies may contain benign data directories, but
            # no checked-out database or personal session is ever staged.
            if re.search(r"(^|/)\.env(?:$|\.)",lower) or lower.endswith((".sqlite",".sqlite3",".db",".session",".pem",".key")):
                raise RuntimeError("Unexpected secret/data-like runtime file: "+rel)
            yield rel,p
def pack(stage,out):
    runtime=stage/".next/standalone"
    source=json.loads((stage/"source-manifest.json").read_text(encoding="utf-8"))
    assert re.fullmatch(r"[a-f0-9]{40}",source.get("source_commit") or ""),"CI head receipt required"
    assert subprocess.check_output(["node","-v"],text=True).strip()=="v24.18.0","Node runtime mismatch"
    for rel,digest in source["files"].items():
        if rel in ("next-env.d.ts","tsconfig.json"):
            continue  # Next generates these type-reference files during build.
        assert sha((stage/rel).read_bytes())==digest,"Source drift after build: "+rel
    for rel,digest in source["review_tools"].items():
        assert sha((stage/"review-tools"/rel).read_bytes())==digest,"Review-tool drift: "+rel
    version=verify_runtime(runtime)
    expected=json.loads((stage/"package-lock.json").read_text(encoding="utf8"))["packages"]["node_modules/next"]["version"]
    assert version==expected,"Traced runtime Next version mismatches lock"
    routes=json.loads((stage/".next/server/app-paths-manifest.json").read_text(encoding="utf8"))
    assert "/miniapp/page" in routes and all(x in {"/miniapp/page","/_not-found/page","/_global-error/page"} for x in routes),routes
    assert not (runtime/".next/static").exists(),"Unexpected previously copied static assets"
    shutil.copytree(stage/".next/static",runtime/".next/static")
    manifests={}
    with zipfile.ZipFile(out,"x",compression=zipfile.ZIP_DEFLATED,compresslevel=5) as z:
        for rel,p in walk(runtime):
            raw=p.read_bytes()
            manifests["frontend/"+rel]=sha(raw);z.writestr("frontend/"+rel,raw)
        # Exact safe relay only. Its default mode rejects handoff, paid and any
        # generic forwarding; SSO requires a separately reviewed BFF artifact.
        for rel in ("relay/relay.cjs","relay/relay.test.cjs"):
            raw=(stage/"review-tools"/rel).read_bytes();manifests[rel]=sha(raw);z.writestr(rel,raw)
        raw=(stage/"source-manifest.json").read_bytes()
        manifests["source-manifest.json"]=sha(raw);z.writestr("source-manifest.json",raw)
        manifest={"scope":"TEST visual preview; no real auth/payment/SSO","source_commit":source["source_commit"],"node_version":"24.18.0","platform":"win32/x64","next_version":version,"files":manifests}
        z.writestr("artifact-manifest.json",json.dumps(manifest,indent=2))
    print("Portable package created; independent extraction + browser smoke still required.")
if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--stage",required=True,type=pathlib.Path);p.add_argument("--out",required=True,type=pathlib.Path);a=p.parse_args()
    assert os.name=="nt","Windows artifact must be built and verified on Windows"
    pack(a.stage.resolve(strict=True),a.out.resolve())
