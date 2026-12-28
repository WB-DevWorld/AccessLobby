#!/usr/bin/env python3
"""The three-server production files stay in step with compose.dokploy.yaml (HOST-002)."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
CA = "/opt/accesslobby/private-ca.crt"
NODE = "10.77.0.11"
SERVERS = {f"SERVER_{number}_PRIVATE_IP": f"10.77.0.1{number}" for number in (1, 2, 3)}
# What the application servers may do differently, per service. Everything else must be equal.
DIFFERENT = {
    "iam": {"environment", "volumes", "ports", "depends_on"},
    "migrate": {"environment", "volumes", "depends_on"},
    "api": {"environment", "volumes", "depends_on"}, "web": {"environment", "volumes"},
    "iam-gateway": {"environment"}, "activation-worker": {"volumes"}, "description-writer": {"volumes"}, "mail-worker": {"volumes"},
}


def render(name):
    text = (ROOT / name).read_text(encoding="utf-8")
    values = {key: "x" for key in re.findall(r"\$\{(\w+):\?", text)}
    values.update(NODE_PRIVATE_IP=NODE, NODE_NAME="server-2", **SERVERS, IAM_PUBLIC_HOST="accounts.example.test")
    result = subprocess.run(["docker", "compose", "-f", str(ROOT / name), "config", "--format", "json"], capture_output=True,
                            text=True, timeout=60, env={"PATH": os.environ["PATH"], "HOME": os.environ.get("HOME", "/"), **values})
    if result.returncode:
        raise AssertionError(result.stderr)
    return json.loads(result.stdout)


@unittest.skipUnless(shutil.which("docker"), "needs Docker Compose")
class ProductionTopologyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.single, cls.app, cls.database, cls.voter = (render(name) for name in (
            "compose.dokploy.yaml", "compose.production-app.yaml", "compose.production-database.yaml",
            "compose.production-voter.yaml"))
        cls.patroni, cls.route = ((ROOT / "infra/production" / name).read_text(encoding="utf-8")
                                  for name in ("database/patroni.yml", "database-route.cfg"))

    def test_shared_services_are_the_same_as_the_single_server_file(self):
        single, app = self.single["services"], self.app["services"]
        self.assertEqual(set(single) - {"iam-db", "identity-db"}, set(app) - {"database-route", "sign-in-route", "node-health"})
        for name in set(single) & set(app):
            for key in set(single[name]) | set(app[name]):
                if key not in DIFFERENT.get(name, set()):
                    with self.subTest(service=name, setting=key):
                        self.assertEqual(single[name].get(key), app[name].get(key))

    def test_changed_environment_is_exactly_the_reviewed_one(self):
        def changed(name):
            before, after = (stack["services"][name]["environment"] for stack in (self.single, self.app))
            return {key for key in set(before) | set(after) if before.get(key) != after.get(key)}
        self.assertEqual(changed("iam"), {"KC_DB_URL", "KC_CACHE_EMBEDDED_NETWORK_BIND_ADDRESS",
                                          "KC_CACHE_EMBEDDED_NETWORK_EXTERNAL_ADDRESS"})
        self.assertEqual(changed("migrate"), {"DATABASE_URL", "RUNTIME_DATABASE_PASSWORD", "ACTIVATION_WORKER_SECRET"})
        self.assertEqual(changed("api"), {"NODE_EXTRA_CA_CERTS", "API_COPIES"})
        self.assertEqual(changed("web"), {"NODE_EXTRA_CA_CERTS"})
        copies = {name: self.app["services"][name]["environment"]["API_COPIES"] for name in ("api", "iam-gateway")}
        self.assertEqual(copies, {"api": "2", "iam-gateway": "2"})

    def test_two_gateways_together_allow_no_more_than_one(self):
        source = (ROOT / "infra/iam-gateway/default.conf").read_text(encoding="utf-8")

        def limits(text):
            return ([int(value) for value in re.findall(r"^\s*limit_req_zone .* rate=(\d+)r/m;", text, re.M)],
                    [int(value) for value in re.findall(r"^\s*limit_req zone=\S+ burst=(\d+) nodelay;", text, re.M)])
        rates, bursts = limits(source)
        self.assertEqual((len(rates), len(bursts)), (source.count("rate="), source.count("burst=")))
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder, "default.conf")
            file.write_text(source, encoding="utf-8")

            def start(copies):
                return subprocess.run(["sh", str(ROOT / "infra/iam-gateway/40-share-limits.sh"), str(file)], capture_output=True, text=True,
                                      env={"PATH": os.environ["PATH"], **({"API_COPIES": copies} if copies else {})}).returncode
            self.assertEqual(start(None), 0)
            self.assertEqual(file.read_text(encoding="utf-8"), source)
            for _ in range(2):  # A restart divides the original, not the half.
                self.assertEqual(start("2"), 0)
                half_rates, half_bursts = limits(file.read_text(encoding="utf-8"))
                self.assertTrue(all(0 < 2 * half <= whole for half, whole in zip(half_rates, rates, strict=True)))
                self.assertTrue(all(0 < 2 * (half + 1) <= whole + 1 for half, whole in zip(half_bursts, bursts, strict=True)))
            for wrong in ("0", "10", "two"):
                self.assertNotEqual(start(wrong), 0)

    def test_website_and_api_reach_sign_in_on_their_own_server(self):
        """Otherwise neither server could start while the other is down."""
        route = self.app["services"]["sign-in-route"]["networks"]
        self.assertEqual(set(route), {"backend", "iam-edge"})
        self.assertEqual(route["backend"]["aliases"], ["accounts.example.test"])
        for name in ("api", "web"):
            self.assertEqual(self.app["services"][name]["environment"]["NODE_EXTRA_CA_CERTS"], CA)
            self.assertIn("backend", self.app["services"][name]["networks"])

    def test_every_database_connection_is_encrypted_and_checked(self):
        services = self.app["services"]
        for url in (services["iam"]["environment"]["KC_DB_URL"], services["migrate"]["environment"]["DATABASE_URL"]):
            self.assertTrue(url.endswith(f"?sslmode=verify-full&sslrootcert={CA}"))
        for name in ("iam", "migrate", "api", "activation-worker", "mail-worker", "description-writer"):
            self.assertTrue([mount for mount in services[name]["volumes"] if mount["target"] == CA and mount["read_only"]], name)
        rules = re.findall(r"^    - (local|host\w*) ", self.patroni, re.M)
        self.assertEqual(rules, ["local", "local", "host", "host", "hostssl", "hostssl"])
        # Without encryption or a password only inside the container, for Dokploy's backup.
        self.assertEqual(re.findall(r"^    - host all all (\S+) trust$", self.patroni, re.M), ["127.0.0.1/32", "::1/128"])
        for name in ("iam-db", "identity-db"):
            settings = self.database["services"][name]["environment"]
            self.assertEqual({settings["PATRONI_REPLICATION_SSLMODE"], settings["PATRONI_SUPERUSER_SSLMODE"]}, {"verify-full"})

    def test_only_a_certificate_can_give_the_voters_or_databases_orders(self):
        voter = self.voter["services"]["voter"]["environment"]
        self.assertEqual((voter["ETCD_CLIENT_CERT_AUTH"], voter["ETCD_PEER_CLIENT_CERT_AUTH"]), ("true", "true"))
        self.assertIn("\n  verify_client: optional\n", self.patroni)
        self.assertEqual(self.route.count("verify required ca-file /etc/accesslobby/private-ca.crt"), 1)

    def test_a_takeover_never_loses_a_saved_change(self):
        """Every change is on both copies before it counts, and only a complete copy may take over."""
        self.assertIn("\n    synchronous_mode: true\n", self.patroni)
        self.assertNotIn("synchronous_commit", self.patroni)
        ttl, wait, retry = (int(re.search(rf"^    {key}: (\d+)$", self.patroni, re.M)[1]) for key in ("ttl", "loop_wait", "retry_timeout"))
        self.assertLessEqual(wait + 2 * retry, ttl)
        # Three voters, one per server: with two, losing either would stop every takeover.
        self.assertEqual(len(self.voter["services"]["voter"]["environment"]["ETCD_INITIAL_CLUSTER"].split(",")), 3)

    def test_the_archive_is_off_until_its_storage_is_set_and_both_copies_send(self):
        for service in self.database["services"].values():
            environment = service["environment"]
            self.assertEqual({environment[name] for name in environment if name.startswith("ARCHIVE_S3") or name == "ARCHIVE_ENCRYPTION_KEY"}, {""})
            self.assertEqual((environment["ARCHIVE_FOLDER"], environment["ARCHIVE_USER"]),
                             (environment["PATRONI_SCOPE"], environment["PATRONI_SUPERUSER_USERNAME"]))
        self.assertIn("\n    archive_mode: always\n", self.patroni)

    def test_the_route_asks_the_port_each_database_answers_on(self):
        for name, port, state in (("iam-db", 5432, 8432), ("identity-db", 5433, 8433)):
            published = {int(item["published"]): item["target"] for item in self.database["services"][name]["ports"]}
            self.assertEqual(published, {port: 5432, state: 8008})
            for number in (2, 3):
                self.assertIn(f'server server-{number} "${{SERVER_{number}_PRIVATE_IP}}:{port}" check port {state} verifyhost {name}\n', self.route)

    def test_ports_open_only_on_the_private_address(self):
        ports = {}
        for stack in (self.app, self.database, self.voter):
            for name, service in stack["services"].items():
                for port in service.get("ports", []):
                    self.assertEqual(port.get("host_ip"), NODE, name)
                    ports.setdefault(name, []).append(int(port["published"]))
        self.assertEqual(ports, {"iam": [7800, 57800], "node-health": [8081], "iam-db": [5432, 8432], "identity-db": [5433, 8433], "voter": [2379, 2380]})

    def test_keycloak_binds_its_cluster_port_to_its_fixed_network(self):
        subnet = self.app["networks"]["iam-egress"]["ipam"]["config"][0]["subnet"]
        bind = self.app["services"]["iam"]["environment"]["KC_CACHE_EMBEDDED_NETWORK_BIND_ADDRESS"]
        self.assertEqual(bind, "match-address:" + subnet.rsplit(".", 1)[0] + ".*")

    def test_only_the_route_leaves_for_the_databases(self):
        self.assertTrue(self.app["networks"]["backend"]["internal"])
        self.assertEqual([name for name, service in self.app["services"].items() if "database-egress" in service["networks"]],
                         ["database-route"])

    def test_database_services_match_the_single_server_file(self):
        for name in ("iam-db", "identity-db"):
            single, database = self.single["services"][name], self.database["services"][name]
            self.assertEqual((single["cpus"], single["restart"]), (database["cpus"], database["restart"]))
            # Patroni runs beside PostgreSQL.
            self.assertEqual(int(single["mem_limit"]) + 128 * 1024 ** 2, int(database["mem_limit"]))
            self.assertIn(f"\nFROM {single['image']}\n", (ROOT / "infra/production/database/Dockerfile").read_text(encoding="utf-8"))

    def test_each_server_has_memory_to_spare(self):
        def total(stack):
            return sum(int(service["mem_limit"]) for service in stack["services"].values() if service.get("restart") != "no") / 1024 ** 2
        # Server 2 is the fullest: everything server 1 runs plus the live copy. The 512 is
        # for iam-config, which runs during an install. A d2-8 has about 7600 MiB.
        self.assertLessEqual(total(self.app) + total(self.database) + total(self.voter) + 512, 6208)


if __name__ == "__main__":
    unittest.main()
