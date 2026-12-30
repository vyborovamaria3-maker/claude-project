
"""Prepare new ephemeral checkout fixture stage (never the actual project)."""
from __future__ import annotations
import argparse,hashlib,json
from pathlib import Path
from apply_isolated_runtime_overlays import patch_checkout
HERE=Path(__file__).parent
CHECKOUT_SHA="da528245418cfc4f6c42271bffc888d9d0841ed07f691ab4d7781314e9440aca"
PACKAGE_BLOBS={"package.json":"1a811764754d63c9a82d209740b69b36d23095ca","package-lock.json":"9303e06a3fd7288b345664f3cafb8a98cf0aeb6e"}
def sha(b):return hashlib.sha256(b).hexdigest()
def blob(b):return hashlib.sha1(b"blob "+str(len(b)).encode()+b"\0"+b).hexdigest()
def main():
    p=argparse.ArgumentParser();p.add_argument("--launcher",type=Path,required=True);p.add_argument("--out",type=Path,required=True);a=p.parse_args()
    launcher=a.launcher.resolve(strict=True);out=a.out.resolve()
    if out.exists():raise RuntimeError("new stage required")
    files={}
    for name,h in PACKAGE_BLOBS.items():
        b=(launcher/name).read_bytes().replace(b"\r\n",b"\n");assert blob(b)==h,name;files[name]=b
    exact=(HERE/"fixture/create-invoice.route.ts.source").read_bytes().replace(b"\r\n",b"\n")
    assert sha(exact)==CHECKOUT_SHA
    files["app/api/miniapp/create-invoice/route.ts"]=patch_checkout(exact.decode()).encode()
    for f in (HERE/"fixture/next-lib").glob("*.ts.source"):
        files["lib/telegram/"+f.name.removesuffix(".source")]=f.read_bytes()
    files["app/layout.tsx"]=b'export default function RootLayout({children}:{children:React.ReactNode}) { return <html lang="en"><body>{children}</body></html>; }\n'
    files["app/page.tsx"]=b'export default function Page(){return <p>Isolated checkout fixture only</p>}\n'
    files["next.config.js"]=b'module.exports={output:"standalone",experimental:{cpus:1,webpackMemoryOptimizations:true,webpackBuildWorker:false,parallelServerCompiles:false,parallelServerBuildTraces:false}};\n'
    files["tsconfig.json"]=json.dumps({"compilerOptions":{"target":"ES2020","lib":["dom","dom.iterable","esnext"],"allowJs":True,"skipLibCheck":True,"strict":True,"noEmit":True,"esModuleInterop":True,"module":"esnext","moduleResolution":"bundler","resolveJsonModule":True,"isolatedModules":True,"jsx":"react-jsx","incremental":True,"plugins":[{"name":"next"}],"paths":{"@/*":["./*"]}},"include":["next-env.d.ts","**/*.ts","**/*.tsx",".next/types/**/*.ts"],"exclude":["node_modules"]},indent=2).encode()
    out.mkdir(parents=True)
    for path,b in files.items():
        target=out/path;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(b)
    (out/"source-manifest.json").write_text(json.dumps({"scope":"checkout-ci-fixture-only","base_checkout_sha256":CHECKOUT_SHA,"files":{k:sha(v) for k,v in sorted(files.items())}},indent=2))
    print("Prepared exact checkout overlay + explicit synthetic fixture adapters")
if __name__=="__main__":main()

