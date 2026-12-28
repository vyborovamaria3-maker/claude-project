"""Fresh extraction + allowlisted file/hash verification of the private CI package."""
import argparse,hashlib,json,pathlib,re,zipfile
def unpack(archive,out):
    assert not out.exists(),"Refusing to overwrite"
    with zipfile.ZipFile(archive) as z:
        names=z.namelist()
        assert 1<len(names)<=40000 and len(set(names))==len(names)
        assert sum(x.file_size for x in z.infolist())<=1_500_000_000
        manifest=json.loads(z.read("artifact-manifest.json"))
        assert manifest["platform"]=="win32/x64" and manifest["node_version"]=="24.18.0"
        assert set(names)==set(manifest["files"])|{"artifact-manifest.json"}
        for n in names:
            assert not n.startswith(("/", "\\")) and "\\" not in n and ":" not in n
            parts=n.split("/")
            assert all(x not in ("",".","..") for x in parts)
            assert parts[0] in ("frontend","relay","source-manifest.json","artifact-manifest.json")
            assert not re.search(r"(^|/)\.env(?:$|\.)",n,re.I)
            assert not n.lower().endswith((".sqlite",".sqlite3",".db",".session",".pem",".key"))
            if n!="artifact-manifest.json":
                assert hashlib.sha256(z.read(n)).hexdigest()==manifest["files"][n],n
        out.mkdir(parents=True)
        for n in names:
            p=out/n;p.parent.mkdir(parents=True,exist_ok=True)
            assert p.resolve().is_relative_to(out.resolve())
            p.write_bytes(z.read(n))
    print("Archive path and SHA-256 verification OK; smoke required before upload.")
if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--archive",required=True,type=pathlib.Path);p.add_argument("--output",required=True,type=pathlib.Path);a=p.parse_args()
    unpack(a.archive.resolve(strict=True),a.output.resolve())
