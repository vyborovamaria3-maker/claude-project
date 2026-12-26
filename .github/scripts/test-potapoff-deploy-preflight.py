"""Rehearse release plumbing without a network, Docker, real env files, or a service rollout."""
import os
import re
import shutil
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = "solana-launcher/scripts"
GUARD = "check-postgres-migrator-ownership.sql"
ROLE_FILES = (GUARD, "postgres-role-restoration-fingerprint.sql",
              "grant-postgres-large-object-backup-access.sql", "provision-postgres-roles.sql")


class DeployPreflight(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.repo = self.tmp / "source"
        self.deploy = self.tmp / "release"
        self.bin = self.tmp / "bin"
        for d in (self.repo, self.deploy / "scripts", self.bin):
            d.mkdir(parents=True)
        self.env = {
            "PATH": str(self.bin) + os.pathsep + os.defpath, "HOME": str(self.tmp),
            "GIT_CONFIG_NOSYSTEM": "1", "GIT_ALLOW_PROTOCOL": "file",
            "POTAPOFF_SOURCE_ROOT": str(self.repo), "DEPLOY_DIR": str(self.deploy),
            "GIT_AUTHOR_NAME": "Fixture", "GIT_COMMITTER_NAME": "Fixture",
            "GIT_AUTHOR_EMAIL": "ci@example.invalid", "GIT_COMMITTER_EMAIL": "ci@example.invalid",
        }
        self.cmd("git", "init", "-q", "-b", "main", self.repo)
        for f in (*ROLE_FILES, "potapoff-deploy", "deploy-production-local.sh", "deploy-production.sh",
                  "backup-production.sh", "verify-backup-restore.sh", "healthcheck-production.sh"):
            self.copy(f"{SCRIPTS}/{f}")
        for f in ("docker-compose.production.yml", "docker-compose.local-build.yml", "nginx/nginx.conf",
                  "prometheus/prometheus.yml"):
            self.copy("solana-launcher/" + f)
        # Reproduce the tracked 0644 mode on clean checkouts instead of inheriting a server chmod.
        (self.repo / SCRIPTS / "deploy-production-local.sh").chmod(0o644)
        self.git("add", ".")
        self.git("commit", "-qm", "approved release")
        self.sha = self.git("rev-parse", "HEAD")
        origin = self.tmp / "origin.git"
        self.cmd("git", "clone", "-q", "--bare", self.repo, origin)
        self.git("remote", "add", "origin", str(origin))
        self.write(self.deploy / ".env.server", "BACKEND_API_KEY=fixture-only\n"
                   + "INTERNAL_SERVICE_API_KEY=" + "a" * 64 + "\n"
                   + "KOL_INTERNAL_KEY=" + "b" * 32 + "\n"
                   + "POSTGRES_APP_PASSWORD=fixture-only\nREDIS_PASSWORD=fixture-only\n"
                   + "PUBLIC_SETTING=preserve-me\n")
        self.write(self.deploy / "backend.env", "")
        self.shim("docker", '''case "$*" in
  "compose version"|*"nginx -t") exit 0 ;;
  *"config --quiet") echo FIXTURE_STOP_BEFORE_BUILD >&2; exit 72 ;;
  *) echo UNEXPECTED_DOCKER_OPERATION >&2; exit 77 ;;
esac
''')

    def cmd(self, *args, check=True, env=None):
        return subprocess.run([str(x) for x in args], cwd=self.tmp, env=self.env | (env or {}),
                              capture_output=True, text=True, timeout=60, check=check)

    def git(self, *args):
        return self.cmd("git", "-C", self.repo, *args).stdout.strip()

    def copy(self, rel):
        dest = self.repo / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / rel, dest)

    @staticmethod
    def write(path, content):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")

    def shim(self, name, script):
        dest = self.bin / name
        self.write(dest, "#!/bin/sh\nset -eu\n" + script)
        dest.chmod(0o700)

    def run_local(self, through_wrapper=True):
        if through_wrapper:
            return self.cmd(self.repo / SCRIPTS / "potapoff-deploy", check=False)
        return self.cmd("bash", self.repo / SCRIPTS / "deploy-production-local.sh",
                        env={"POTAPOFF_DEPLOY_WRAPPER": "1"}, check=False)

    def no_change(self, tag):
        self.write(self.deploy / ".current-image-tag", tag + "\n")
        hook = self.deploy / "scripts/healthcheck-production.sh"
        self.write(hook, '#!/bin/sh\nprintf "%s" "$IMAGE_TAG" > "$DEPLOY_DIR/probed"\n')
        hook.chmod(0o700)

    def test_installed_wrapper_can_run_checked_in_nonexecutable_helper(self):
        self.no_change(self.sha)
        r = self.run_local()
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("NO_CHANGES tag=" + self.sha, r.stdout)
        self.assertEqual((self.deploy / "probed").read_text(), self.sha)

    def test_reviewed_fast_forward_is_still_deployed_at_the_exact_fetched_tip(self):
        origin, publisher = self.tmp / "origin.git", self.tmp / "publisher"
        self.cmd("git", "clone", "-q", origin, publisher)
        self.write(publisher / "approved.txt", "second approved release\n")
        self.cmd("git", "-C", publisher, "add", "approved.txt")
        self.cmd("git", "-C", publisher, "commit", "-qm", "approved update")
        new = self.cmd("git", "-C", publisher, "rev-parse", "HEAD").stdout.strip()
        self.cmd("git", "-C", origin, "fetch", "-q", publisher, "refs/heads/main:refs/heads/main")
        self.no_change(new)
        r = self.run_local(through_wrapper=False)
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.git("rev-parse", "HEAD"), new)
        self.assertEqual((self.deploy / "probed").read_text(), new)

    def test_clean_unpublished_head_is_rejected_before_health_or_build(self):
        self.write(self.repo / "unpublished.txt", "not present on release branch\n")
        self.git("add", "unpublished.txt")
        self.git("commit", "-qm", "local only")
        self.no_change(self.git("rev-parse", "HEAD"))
        r = self.run_local(through_wrapper=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("not on fetched origin/main", r.stderr)
        self.assertFalse((self.deploy / "probed").exists())
        self.assertFalse((self.deploy / "docker-compose.production.yml").exists())

    def stage_until_compose(self):
        self.write(self.deploy / "scripts" / GUARD, "-- stale guard from previous release\n")
        r = self.run_local(through_wrapper=False)
        self.assertEqual(r.returncode, 72, r.stderr)
        self.assertIn("FIXTURE_STOP_BEFORE_BUILD", r.stderr)

    def test_local_bundle_replaces_every_required_role_sql_with_this_releases_bytes(self):
        self.stage_until_compose()
        for name in ROLE_FILES:
            with self.subTest(name=name):
                self.assertEqual((self.deploy / "scripts" / name).read_bytes(),
                                 (self.repo / SCRIPTS / name).read_bytes())

    def test_first_compose_preflight_never_writes_scoped_keys_to_shared_env(self):
        self.stage_until_compose()
        runtime = self.deploy / ".env.runtime"
        keys = {line.partition("=")[0] for line in runtime.read_text().splitlines()}
        self.assertEqual(stat.S_IMODE(runtime.stat().st_mode), 0o600)
        self.assertTrue({"REDIS_PASSWORD", "INTERNAL_SERVICE_API_KEY", "POSTGRES_APP_PASSWORD"}.isdisjoint(keys))
        self.assertIn("PUBLIC_SETTING=preserve-me", runtime.read_text().splitlines())

    def test_actions_scp_bundle_includes_required_sql_at_the_same_destination(self):
        # Restrict to the SCP block for the remote scripts directory, not comments
        # or SQL referenced elsewhere in the workflow.
        workflow = (ROOT / ".github/workflows/potapoff-production.yml").read_text()
        blocks = workflow.split('"${SCP[@]}"')
        matches = [b.split("\n\n", 1)[0] for b in blocks[1:]]
        block, = [b for b in matches if "/opt/potapoff-deploy/scripts/" in b]
        filenames = set(re.findall(r"^\s+solana-launcher/scripts/(\S+\.sql)\s+\\$", block, re.M))
        self.assertTrue(set(ROLE_FILES) <= filenames, set(ROLE_FILES) - filenames)

    def canonical_files(self):
        for name in ("docker-compose.production.yml", "prometheus/prometheus.yml",
                     "subscription-admin.env", "scripts/backup-production.sh", "scripts/healthcheck-production.sh",
                     "scripts/" + GUARD):
            self.write(self.deploy / name, "# fixture\n")
        self.write(self.deploy / ".env.server", "POSTGRES_APP_PASSWORD=" + "a" * 64 + "\n")

    def canonical(self, active, rollback):
        return self.cmd("bash", self.repo / SCRIPTS / "deploy-production.sh", self.sha, check=False,
                        env={"ADMIN_DIR": str(active), "ADMIN_ROLLBACK_DIR": str(rollback),
                             "ADMIN_ROOT": str(self.tmp), "ADMIN_STAGE_DIR": str(self.tmp / "stage")})

    def test_failed_preflight_restores_the_copy_created_by_this_run(self):
        active, rollback = self.tmp / "admin", self.tmp / "previous-admin"
        self.write(active / "fixture-state", "serving")
        self.write(active / "docker-compose.yml", "services: {}\n")
        self.write(active / ".env", "")
        staged = self.tmp / "stage/admin-site"
        self.write(staged / "fixture-state", "candidate")
        self.write(staged / "docker-compose.yml", "services: {}\n")
        self.canonical_files()
        with (self.deploy / ".env.server").open("a") as f:
            f.write("TWITTER_CRAWLER_ADMIN_KEY=invalid-fixture-location\n")
        self.shim("docker", '''case "$*" in "manifest inspect "*) exit 0 ;; *) exit 77 ;; esac
''')
        r = self.canonical(active, rollback)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("ADMIN_SOURCE_ACTIVATED", r.stdout)
        self.assertIn("ADMIN_SOURCE_ROLLBACK_OK", r.stdout)
        self.assertIn("PREFLIGHT_ROLLBACK_OK", r.stderr)
        self.assertEqual((active / "fixture-state").read_text(), "serving")
        self.assertFalse(rollback.exists())

    def test_stale_recovery_and_active_admin_are_preserved_before_preflight(self):
        active, rollback = self.tmp / "admin", self.tmp / "previous-admin"
        for d, marker in ((active, "serving"), (rollback, "old recovery")):
            self.write(d / "fixture-state", marker)
            self.write(d / "docker-compose.yml", "services: {}\n")
            self.write(d / ".env", "")
        self.canonical_files()
        self.shim("docker", "exit 1\n")
        before_env = (self.deploy / ".env.server").read_bytes()
        r = self.canonical(active, rollback)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual((active / "fixture-state").read_text(), "serving")
        self.assertEqual((rollback / "fixture-state").read_text(), "old recovery")
        self.assertEqual((self.deploy / ".env.server").read_bytes(), before_env)
        self.assertIn("rollback directory already exists", r.stderr)

    def health(self, fail_build_info=False):
        self.shim("sleep", "exit 0\n")
        self.shim("docker", '''case "$*" in
  *" ps -q "*) echo fixture-container ;;
  *"State.Health"*) echo healthy ;;
  *"State.Status"*) echo running ;;
  *) exit 0 ;;
esac
''')
        self.shim("curl", '''case " $* " in
  *" --connect-timeout 3 --max-time 8 "*) ;;
  *) echo unbounded >> "$DEPLOY_DIR/probe-options"; exit 91 ;;
esac
case "$*" in
  *"/api/build-info"*) [ "$FAIL_BUILD" = 0 ] || exit 28; printf '{"buildSha":"%s"}' "$IMAGE_TAG" ;;
  *"/api/miniapp/config"*) printf '{"monthlyPriceSol":1}' ;;
  *"/api/internal/health/wallet-summary"*) printf 200 ;;
esac
''')
        return self.cmd("bash", self.repo / SCRIPTS / "healthcheck-production.sh", check=False,
                        env={"IMAGE_TAG": self.sha, "FAIL_BUILD": str(int(fail_build_info)),
                             "SKIP_TWITTER_DISCOVERY_HEALTH": "1"})

    def test_all_http_checks_have_connection_and_response_deadlines(self):
        r = self.health()
        self.assertFalse((self.deploy / "probe-options").exists(), "an HTTP request bypassed the timeout")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("HEALTHCHECK_OK", r.stdout)

    def test_timed_out_build_info_never_certifies_an_image(self):
        r = self.health(fail_build_info=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("HEALTHCHECK_FAILED", r.stderr)
        self.assertNotIn("HEALTHCHECK_OK", r.stdout)


if __name__ == "__main__":
    unittest.main()
