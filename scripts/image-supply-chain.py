"""Read-only Compose image inventory and exact-image vulnerability gate.

No pull/build/run/deploy, no env/config/inspect dump, no automatic exceptions.
All raw Trivy output is temporary; receipts expose only package-level facts.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

SHA = re.compile(r"sha256:[0-9a-f]{64}\Z")
HIGH = {"HIGH", "CRITICAL"}
SEVERITIES = {"UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"}
FIELDS = (
    "image_id",
    "vulnerability_id",
    "target",
    "package",
    "installed_version",
    "severity",
)


class GateError(ValueError):
    pass


def require(value: bool, message: str) -> None:
    if not value:
        raise GateError(message)


def digest(value: Any) -> str:
    require(
        isinstance(value, str) and SHA.fullmatch(value) is not None,
        "Missing immutable image ID",
    )
    return value


def safe_text(value: Any, label: str, *, empty: bool = False) -> str:
    require(
        isinstance(value, str)
        and (empty or bool(value.strip()))
        and len(value) <= 1024
        and all(ord(c) >= 32 and ord(c) != 127 for c in value),
        f"Invalid {label}",
    )
    return value


def read_json(path: Path) -> Any:
    try:
        with path.open(encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as exc:
        raise GateError("Missing or invalid JSON input") from exc


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    with temp.open("x", encoding="utf-8") as f:
        json.dump(value, f, ensure_ascii=False, indent=2)
        f.write("\n")
    temp.replace(path)


def command(
    args: list[str], *, timeout: int = 120, env: dict[str, str] | None = None
) -> str:
    try:
        result = subprocess.run(
            args, check=True, capture_output=True, text=True, timeout=timeout, env=env
        )
    except (OSError, subprocess.SubprocessError) as exc:
        # Never echo command output: Compose and Docker may include secrets.
        raise GateError(f"{args[0]} command failed; inspect privately") from exc
    return result.stdout.strip()


def json_command(args: list[str], **kwargs: Any) -> Any:
    try:
        return json.loads(command(args, **kwargs))
    except ValueError as exc:
        raise GateError("Invalid tool JSON") from exc


def image_info(ref: str) -> dict[str, Any]:
    # Selected fields only: no Config.Env, labels, history or build args.
    fmt = "[{{json .Id}},{{json .RepoDigests}},{{json .Os}},{{json .Architecture}}]"
    x = json_command(["docker", "image", "inspect", "--format", fmt, ref])
    require(isinstance(x, list) and len(x) == 4, "Image metadata incomplete")
    repo_digests = x[1] or []
    require(isinstance(repo_digests, list), "Malformed RepoDigests")
    for item in repo_digests:
        require(isinstance(item, str) and "@" in item, "Malformed registry digest")
        digest(item.rsplit("@", 1)[1])
    return {
        "image_id": digest(x[0]),
        "repo_digests": sorted(set(repo_digests)),
        "os": safe_text(x[2], "OS"),
        "architecture": safe_text(x[3], "architecture"),
    }


def repository(ref: str) -> str:
    # Docker's familiar names and canonical docker.io names are equivalent.
    name = ref.split("@", 1)[0]
    if ":" in name.rsplit("/", 1)[-1]:
        name = name.rsplit(":", 1)[0]
    parts = name.split("/")
    if len(parts) == 1:
        return "docker.io/library/" + name
    if "." not in parts[0] and ":" not in parts[0] and parts[0] != "localhost":
        return "docker.io/" + name
    if parts[0] == "index.docker.io":
        parts[0] = "docker.io"
    if parts[0] == "docker.io" and len(parts) == 2:
        return "docker.io/library/" + parts[1]
    return "/".join(parts)


def registry_binding(ref: str, digests: list[str]) -> bool:
    return any(
        repository(d) == repository(ref)
        and ("@" not in ref or d.rsplit("@", 1)[1] == ref.rsplit("@", 1)[1])
        for d in digests
    )


def exceptions(path: Path, today: dt.date) -> dict[tuple[str, ...], dict[str, Any]]:
    values = read_json(path)
    require(isinstance(values, list), "Exception ledger must be a JSON array")
    out: dict[tuple[str, ...], dict[str, Any]] = {}
    fields = set(FIELDS) | {"owner", "reason", "compensating_control", "expires_on"}
    for item in values:
        require(
            isinstance(item, dict) and set(item) == fields,
            "Exception has missing or extra fields",
        )
        require(
            all(isinstance(item[k], str) for k in fields),
            "Exception field must be text",
        )
        digest(item["image_id"])
        for k in FIELDS[1:]:
            safe_text(item[k], k)
            require(
                not any(c in item[k] for c in "*?[]"), "Wildcard exception forbidden"
            )
        require(
            item["severity"] in HIGH, "Only HIGH/CRITICAL scoped exceptions allowed"
        )
        for k in ("owner", "reason", "compensating_control"):
            safe_text(item[k], k)
        try:
            expiry = dt.date.fromisoformat(item["expires_on"])
        except ValueError as exc:
            raise GateError("Malformed exception expiry") from exc
        max_age = 30 if item["severity"] == "CRITICAL" else 90
        require(
            today < expiry <= today + dt.timedelta(days=max_age),
            "Expired or overlong exception",
        )
        key = tuple(item[k] for k in FIELDS)
        require(key not in out, "Duplicate exception")
        out[key] = {
            k: item[k]
            for k in ("owner", "reason", "compensating_control", "expires_on")
        }
    return out


def report_findings(doc: Any, expected_id: str) -> list[dict[str, Any]]:
    require(
        isinstance(doc, dict) and doc.get("ArtifactType") == "container_image",
        "Not a Trivy image report",
    )
    metadata = doc.get("Metadata")
    require(
        isinstance(metadata, dict) and metadata.get("ImageID") == digest(expected_id),
        "Report image ID does not match local immutable image",
    )
    results = doc.get("Results")
    require(
        isinstance(results, list) and bool(results),
        "No scan results; absence of findings not proven",
    )
    findings: list[dict[str, Any]] = []
    analyzed = 0
    for result in results:
        require(isinstance(result, dict), "Malformed result")
        if result.get("Class") not in {"os-pkgs", "lang-pkgs"}:
            require(not result.get("Vulnerabilities"), "Unexpected vulnerability class")
            continue
        analyzed += 1
        target = safe_text(result.get("Target"), "scan target")
        vulnerabilities = result.get("Vulnerabilities", [])
        if vulnerabilities is None:
            vulnerabilities = []
        require(isinstance(vulnerabilities, list), "Malformed vulnerabilities")
        for v in vulnerabilities:
            require(isinstance(v, dict), "Malformed vulnerability")
            severity = v.get("Severity")
            require(severity in SEVERITIES, "Unknown severity")
            findings.append(
                {
                    "image_id": expected_id,
                    "vulnerability_id": safe_text(
                        v.get("VulnerabilityID"), "vulnerability ID"
                    ),
                    "target": target,
                    "package": safe_text(v.get("PkgName"), "package"),
                    "installed_version": safe_text(
                        v.get("InstalledVersion"), "installed version"
                    ),
                    "severity": severity,
                    "fixed_version": safe_text(
                        v.get("FixedVersion") or "", "fixed version", empty=True
                    ),
                    "status": safe_text(v.get("Status") or "unknown", "status"),
                }
            )
    require(analyzed > 0, "No OS/library vulnerability result")
    return findings


def evaluate(
    info: dict[str, Any], doc: Any, ledger: dict[tuple[str, ...], dict[str, Any]]
) -> dict[str, Any]:
    findings = report_findings(doc, info["image_id"])
    used: set[tuple[str, ...]] = set()
    blocked = 0
    counts = {s: 0 for s in sorted(SEVERITIES)}
    for finding in findings:
        counts[finding["severity"]] += 1
        if finding["severity"] not in HIGH:
            finding["decision"] = "inventory-only"
            continue
        key = tuple(finding[k] for k in FIELDS)
        if key in ledger:
            finding["decision"] = "time-limited-exception"
            finding["exception"] = ledger[key]
            used.add(key)
        else:
            finding["decision"] = "block"
            blocked += 1
    unused = sum(k[0] == info["image_id"] and k not in used for k in ledger)
    return {
        "image": info,
        "counts": counts,
        "high_critical_unfixed": sum(
            f["severity"] in HIGH and not f["fixed_version"] for f in findings
        ),
        "blocked": blocked,
        "unused_scoped_exceptions": unused,
        "pass": blocked == 0 and unused == 0,
        "findings": findings,
    }


def resource_view(service: dict[str, Any]) -> dict[str, Any]:
    # Config is parsed in memory; no environment, command or mounts paths emitted.
    deploy = service.get("deploy") or {}
    limits = (deploy.get("resources") or {}).get("limits") or {}
    ports = service.get("ports") or []
    volumes = service.get("volumes") or []
    return {
        "memory_limit_configured": bool(
            service.get("mem_limit") or limits.get("memory")
        ),
        "cpu_limit_configured": bool(service.get("cpus") or limits.get("cpus")),
        "healthcheck_configured": bool(service.get("healthcheck"))
        and not bool((service.get("healthcheck") or {}).get("disable")),
        "read_only_root": bool(service.get("read_only")),
        "privileged": bool(service.get("privileged")),
        "host_network": service.get("network_mode") == "host",
        "published_port_count": len(ports),
        "docker_socket_mount": any(
            isinstance(v, dict) and str(v.get("source", "")).endswith("docker.sock")
            for v in volumes
        ),
    }


def compose_plan(
    project: str,
    file: Path,
    *,
    env_file: Path | None = None,
    project_dir: Path | None = None,
) -> dict[str, Any]:
    require(
        re.fullmatch(r"[a-z0-9][a-z0-9_-]*", project) is not None,
        "Invalid Compose project name",
    )
    require(file.is_file(), "Compose file missing")
    args = ["docker", "compose", "--project-name", project, "--file", str(file)]
    if env_file is not None:
        require(env_file.is_file(), "Explicit Compose environment file missing")
        args += ["--env-file", str(env_file)]
    if project_dir is not None:
        require(project_dir.is_dir(), "Explicit Compose project directory missing")
        args += ["--project-directory", str(project_dir)]
    doc = json_command(args + ["--profile", "*", "config", "--format", "json"])
    require(
        isinstance(doc, dict)
        and isinstance(doc.get("services"), dict)
        and bool(doc["services"]),
        "Compose plan incomplete",
    )
    plan: dict[str, Any] = {}
    for name, service in doc["services"].items():
        require(isinstance(service, dict), "Malformed Compose service")
        build = bool(service.get("build"))
        ref = service.get("image") or (project + "-" + name if build else None)
        plan[name] = {
            "reference": safe_text(ref, "image reference"),
            "local_build": build,
            "profiles": sorted(service.get("profiles") or []),
            "resource_review": resource_view(service),
        }
    return plan


def runtime_images(project: str) -> list[dict[str, Any]]:
    ids = command(
        [
            "docker",
            "ps",
            "--filter",
            f"label=com.docker.compose.project={project}",
            "--format",
            "{{.ID}}",
            "--no-trunc",
        ]
    ).splitlines()
    rows = []
    fmt = '[{{json .Image}},{{json (index .Config.Labels "com.docker.compose.service")}},{{json .Id}},{{json .HostConfig.Memory}},{{json .HostConfig.NanoCpus}},{{json .HostConfig.Privileged}},{{json .HostConfig.NetworkMode}},{{json .HostConfig.ReadonlyRootfs}},{{if .State.Health}}{{json .State.Health.Status}}{{else}}null{{end}}]'
    for cid in ids:
        require(
            re.fullmatch(r"[0-9a-f]{64}", cid) is not None,
            "Malformed running container ID",
        )
        x = json_command(
            ["docker", "inspect", "--type", "container", "--format", fmt, cid]
        )
        require(
            isinstance(x, list) and len(x) == 9 and x[2] == cid,
            "Running container identity changed",
        )
        rows.append(
            {
                "service": safe_text(x[1], "service"),
                "container_id": cid,
                "image_id": digest(x[0]),
                "resources": {
                    "memory_limit_bytes": x[3],
                    "nano_cpus": x[4],
                    "privileged": x[5],
                    "host_network": x[6] == "host",
                    "read_only_root": x[7],
                    "health": x[8],
                },
            }
        )
    return sorted(rows, key=lambda x: (x["service"], x["container_id"]))


def inventory(
    specs: list[str],
    *,
    runtime: bool,
    scope: dict[str, list[str]],
    source_hashes: dict[str, str] | None = None,
    env_files: dict[str, Path] | None = None,
    project_dirs: dict[str, Path] | None = None,
) -> dict[str, Any]:
    projects: dict[str, Any] = {}
    images: dict[str, Any] = {}
    errors = []
    matched_scope: set[str] = set()
    for spec in specs:
        project, sep, file = spec.partition("=")
        require(
            bool(sep and file) and project not in projects,
            "Compose specs must be unique PROJECT=FILE",
        )
        path = Path(file).resolve()
        keys = [k for k in scope if path.as_posix().endswith("/" + k)]
        if len(keys) != 1 or keys[0] in matched_scope:
            errors.append(
                {
                    "project": project,
                    "error": "Compose file is outside or duplicates the declared audit scope",
                }
            )
        else:
            matched_scope.add(keys[0])
        if (
            len(keys) == 1
            and source_hashes is not None
            and (
                not path.is_file()
                or hashlib.sha256(path.read_bytes()).hexdigest()
                != source_hashes[keys[0]]
            )
        ):
            errors.append(
                {
                    "project": project,
                    "error": "Compose source differs from reviewed source hash",
                }
            )
        try:
            kwargs = {}
            if env_files and project in env_files:
                kwargs["env_file"] = env_files[project]
            if project_dirs and project in project_dirs:
                kwargs["project_dir"] = project_dirs[project]
            plan = compose_plan(project, path, **kwargs)
        except GateError as exc:
            errors.append({"project": project, "error": str(exc)})
            continue
        if len(keys) == 1 and sorted(plan) != sorted(scope[keys[0]]):
            errors.append(
                {
                    "project": project,
                    "error": "Effective service inventory differs from reviewed scope",
                }
            )
        for name, service in plan.items():
            rv = service["resource_review"]
            if any(
                rv[k] for k in ("privileged", "host_network", "docker_socket_mount")
            ):
                errors.append(
                    {
                        "project": project,
                        "service": name,
                        "error": "High-risk resource configuration requires independent review",
                    }
                )
        projects[project] = {"services": plan, "resolved": [], "not_running": []}
        p = projects[project]
        if runtime:
            try:
                rows = runtime_images(project)
            except GateError as exc:
                errors.append({"project": project, "error": str(exc)})
                continue
            p["not_running"] = sorted(set(plan) - {x["service"] for x in rows})
            for row in rows:
                rv = row.get("resources", {})
                if rv.get("privileged") or rv.get("host_network"):
                    errors.append(
                        {
                            "project": project,
                            "service": row["service"],
                            "error": "High-risk actual container configuration",
                        }
                    )
                if row["service"] not in plan:
                    errors.append(
                        {
                            "project": project,
                            "service": row["service"],
                            "error": "undeclared running service",
                        }
                    )
                try:
                    info = image_info(row["image_id"])
                    require(
                        info["image_id"] == row["image_id"], "Container image changed"
                    )
                    images[info["image_id"]] = info
                    p["resolved"].append(row)
                except GateError as exc:
                    errors.append(
                        {
                            "project": project,
                            "service": row["service"],
                            "error": str(exc),
                        }
                    )
            if not rows:
                errors.append(
                    {"project": project, "error": "No running containers observed"}
                )
        else:
            for name, item in plan.items():
                try:
                    info = image_info(item["reference"])
                    require(
                        item["local_build"]
                        or registry_binding(item["reference"], info["repo_digests"]),
                        "Registry image has no matching immutable repository digest",
                    )
                    images[info["image_id"]] = info
                    p["resolved"].append(
                        {"service": name, "image_id": info["image_id"]}
                    )
                except GateError as exc:
                    errors.append(
                        {"project": project, "service": name, "error": str(exc)}
                    )
    for missing in sorted(set(scope) - matched_scope):
        errors.append(
            {"compose_file": missing, "error": "Required Compose project not supplied"}
        )
    return {
        "scope": "running-containers" if runtime else "all-declared-compose-profiles",
        "projects": projects,
        "images": images,
        "errors": errors,
        "complete_scan_input": bool(images) and not errors,
        "runtime_deployment_complete": None,
        "resource_acceptance": "requires separate measured staging resource/SLA verification",
    }


def load_scope(path: Path) -> tuple[dict[str, list[str]], dict[str, str]]:
    doc = read_json(path)
    require(
        isinstance(doc, dict)
        and doc.get("schema") == 1
        and isinstance(doc.get("compose_files"), dict),
        "Invalid image scope manifest",
    )
    scope = doc["compose_files"]
    require(bool(scope), "Empty image scope manifest")
    for key, names in scope.items():
        require(
            isinstance(key, str)
            and not key.startswith("/")
            and ".." not in Path(key).parts,
            "Invalid Compose scope path",
        )
        require(
            isinstance(names, list)
            and bool(names)
            and all(isinstance(n, str) for n in names)
            and len(set(names)) == len(names),
            "Invalid Compose service scope",
        )
    hashes = doc.get("source_sha256")
    require(
        isinstance(hashes, dict)
        and set(hashes) == set(scope)
        and all(
            isinstance(h, str) and re.fullmatch(r"[0-9a-f]{64}", h)
            for h in hashes.values()
        ),
        "Missing reviewed Compose source hashes",
    )
    return scope, hashes


def project_paths(values: list[str] | None) -> dict[str, Path]:
    result = {}
    for value in values or []:
        name, sep, path = value.partition("=")
        require(
            bool(name and sep and path) and name not in result,
            "Path mappings must be unique PROJECT=PATH",
        )
        result[name] = Path(path).resolve()
    return result


def same_snapshot(before: dict[str, Any], after: dict[str, Any]) -> bool:
    # Ignore no part of active container identity, effective config or image metadata.
    return all(before[k] == after[k] for k in ("projects", "images", "errors"))


def sanitize_sbom(doc: Any, image_id: str) -> dict[str, Any]:
    require(
        isinstance(doc, dict) and doc.get("bomFormat") == "CycloneDX",
        "Invalid CycloneDX SBOM",
    )
    components = doc.get("components")
    require(isinstance(components, list) and bool(components), "SBOM has no components")
    require(all(isinstance(c, dict) for c in components), "Malformed SBOM component")
    # Keep package identity, not arbitrary image metadata/properties or environment.
    clean = []
    for c in components:
        d = {
            k: safe_text(c[k], k)
            for k in ("type", "name", "version", "purl", "bom-ref")
            if isinstance(c.get(k), str) and c[k]
        }
        require(
            bool(d.get("type") and d.get("name")), "SBOM component identity incomplete"
        )
        clean.append(d)
    return {
        "bomFormat": "CycloneDX",
        "specVersion": safe_text(doc.get("specVersion"), "SBOM spec"),
        "version": 1,
        "metadata": {"component": {"type": "container", "name": image_id}},
        "components": clean,
    }


def scan(
    info: dict[str, Any], out: Path, ledger: dict[tuple[str, ...], dict[str, Any]]
) -> dict[str, Any]:
    iid = digest(info["image_id"])
    stem = iid.replace(":", "-")
    # A default config/ignore path can silently omit vulnerabilities; explicitly neutralize it.
    env = {k: v for k, v in os.environ.items() if not k.startswith("TRIVY_")}
    with tempfile.TemporaryDirectory() as tmp:
        base = Path(tmp)
        config = base / "config.yaml"
        ignore = base / "ignore"
        raw = base / "report.json"
        sbom = base / "sbom.json"
        config.write_text("{}\n", encoding="utf-8")
        ignore.write_text("", encoding="utf-8")
        common = [
            "trivy",
            "--config",
            str(config),
            "image",
            "--image-src",
            "docker",
            "--ignorefile",
            str(ignore),
            "--ignore-unfixed=false",
        ]
        command(
            common
            + [
                "--scanners",
                "vuln",
                "--severity",
                "UNKNOWN,LOW,MEDIUM,HIGH,CRITICAL",
                "--format",
                "json",
                "--exit-code",
                "0",
                "--output",
                str(raw),
                iid,
            ],
            timeout=900,
            env=env,
        )
        result = evaluate(info, read_json(raw), ledger)
        receipt = out / (stem + ".vulnerabilities.json")
        result["sbom_status"] = "pending"
        write_json(receipt, result)
        try:
            command(
                common + ["--format", "cyclonedx", "--output", str(sbom), iid],
                timeout=900,
                env=env,
            )
            clean = sanitize_sbom(read_json(sbom), iid)
            sb = out / (stem + ".cdx.json")
            write_json(sb, clean)
            result["sbom_sha256"] = hashlib.sha256(sb.read_bytes()).hexdigest()
            require(image_info(iid)["image_id"] == iid, "Image disappeared during scan")
            result["sbom_status"] = "verified"
        except GateError as exc:
            result["sbom_status"] = "failed"
            result["sbom_error"] = str(exc)
            result["sbom_sha256"] = None
            result["pass"] = False
        write_json(receipt, result)
        return {
            k: result[k]
            for k in (
                "counts",
                "high_critical_unfixed",
                "blocked",
                "unused_scoped_exceptions",
                "pass",
                "sbom_sha256",
            )
        }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="mode", required=True)
    one = subs.add_parser(
        "verify-report", help="Validate a CI Trivy JSON receipt by exact local image ID"
    )
    one.add_argument("--image", required=True)
    one.add_argument("--report", type=Path, required=True)
    one.add_argument("--receipt", type=Path, required=True)
    full = subs.add_parser(
        "inventory",
        help="Inventory and scan all explicit Compose project images; no pulls/builds",
    )
    full.add_argument(
        "--compose", action="append", required=True, metavar="PROJECT=FILE"
    )
    full.add_argument("--runtime", action="store_true")
    full.add_argument("--out", type=Path, required=True)
    full.add_argument("--scope-manifest", type=Path, required=True)
    full.add_argument("--env-file", action="append", metavar="PROJECT=FILE")
    full.add_argument("--project-directory", action="append", metavar="PROJECT=DIR")
    for p in (one, full):
        p.add_argument("--exceptions", type=Path, required=True)
        p.add_argument("--report-only", action="store_true")
    args = parser.parse_args(argv)
    ledger = exceptions(args.exceptions, dt.datetime.now(dt.UTC).date())
    if args.mode == "verify-report":
        info = image_info(args.image)
        result = evaluate(info, read_json(args.report), ledger)
        require(
            image_info(args.image)["image_id"] == info["image_id"],
            "Image tag changed during gate",
        )
        write_json(args.receipt, result)
        print(
            f"Image {info['image_id']}: {result['blocked']} blocked HIGH/CRITICAL; {result['high_critical_unfixed']} unfixed; pass={result['pass']}"
        )
        return 0 if args.report_only or result["pass"] else 1
    require(not args.out.exists(), "Use a new empty output directory")
    args.out.mkdir(parents=True)
    scope, source_hashes = load_scope(args.scope_manifest)
    env_files = project_paths(args.env_file)
    project_dirs = project_paths(args.project_directory)
    projects = {s.partition("=")[0] for s in args.compose}
    require(
        set(env_files) <= projects and set(project_dirs) <= projects,
        "Path mapping for unknown project",
    )
    kwargs = {
        "runtime": args.runtime,
        "scope": scope,
        "source_hashes": source_hashes,
        "env_files": env_files,
        "project_dirs": project_dirs,
    }
    result = inventory(args.compose, **kwargs)
    scans: dict[str, Any] = {}
    for iid, info in sorted(result["images"].items()):
        try:
            scans[iid] = scan(info, args.out, ledger)
        except GateError as exc:
            scans[iid] = {"pass": False, "error": str(exc)}
    result["scans"] = scans
    result["snapshot_unchanged"] = same_snapshot(
        result, inventory(args.compose, **kwargs)
    )
    result["unused_image_exceptions"] = sum(
        k[0] not in result["images"] for k in ledger
    )
    result["pass"] = (
        result["complete_scan_input"]
        and result["snapshot_unchanged"]
        and len(scans) == len(result["images"])
        and all(x["pass"] for x in scans.values())
        and result["unused_image_exceptions"] == 0
    )
    # Runtime scan is proof of observed image coverage only, never a deployment acceptance receipt.
    write_json(args.out / "inventory.json", result)
    print(
        f"Inventory: {len(result['projects'])} projects, {len(scans)} unique immutable images, pass={result['pass']}"
    )
    return 0 if args.report_only or result["pass"] else 1


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except GateError as error:
        print(f"Image security gate failed: {error}", file=sys.stderr)
        raise SystemExit(2)
