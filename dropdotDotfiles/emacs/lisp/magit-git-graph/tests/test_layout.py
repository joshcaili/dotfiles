"""Protocol and visual parity tests; all Git writes stay in TemporaryDirectory."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "helper/target/release/magit-git-graph-layout"
ANSI = re.compile(r"\x1b\[[0-9;]*m")
HASH = re.compile(r"[a-f0-9]{40}")


def colored_characters(raw):
    "Read xterm foreground roles from CLI graph cells without terminal I/O."
    result, color, start = [], None, 0
    for match in ANSI.finditer(raw):
        result.extend((char, color) for char in raw[start:match.start()])
        code = match.group()[2:-1]
        if code.startswith("38;5;"):
            color = int(code[5:])
        elif code in ["", "0", "39"]:
            color = None
        # Commit metadata has additional formatting; comparison stops before it.
        start = match.end()
    result.extend((char, color) for char in raw[start:])
    return result


class LayoutTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="magit-git-graph-")
        self.repo = self.tmp.name
        self.env = dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_AUTHOR_NAME="Graph Test", GIT_AUTHOR_EMAIL="graph@example.test",
                        GIT_COMMITTER_NAME="Graph Test", GIT_COMMITTER_EMAIL="graph@example.test")
        self.git("init", "-q", "-b", "main")
        self.tree = self.git("mktree", input="")
        self.clock = 0
        self.base = self.commit("root")
        self.main1 = self.commit("main work", self.base)
        self.dev = self.commit("develop work", self.main1)
        self.feature1 = self.commit("feature one", self.dev)
        self.feature2 = self.commit("feature two", self.feature1)
        self.parallel = self.commit("parallel develop", self.dev)
        self.merge = self.commit("Merge branch 'feature/example' into develop", self.parallel, self.feature2)
        self.tip = self.commit("Merge branch 'develop'", self.main1, self.merge)
        self.git("update-ref", "refs/heads/main", self.tip)
        self.git("update-ref", "refs/heads/develop", self.merge)
        self.git("update-ref", "refs/heads/feature/example", self.feature2)
        self.git("update-ref", "refs/remotes/origin/main", self.tip)
        self.git("update-ref", "refs/tags/v1", self.base)

    def tearDown(self):
        self.tmp.cleanup()

    def git(self, *args, input=None):
        return subprocess.check_output(["git", *args], cwd=self.repo, env=self.env,
                                       input=input, text=True).strip()

    def commit(self, subject, *parents):
        self.clock += 1
        self.env["GIT_AUTHOR_DATE"] = self.env["GIT_COMMITTER_DATE"] = f"{1600000000+self.clock} +0000"
        args = ["commit-tree", self.tree, "-m", subject]
        for parent in parents:
            args += ["-p", parent]
        return self.git(*args)

    def request(self, ids=None, **settings):
        ids = ids or self.git("rev-list", "--topo-order", "--all").splitlines()
        commits = []
        for oid in ids:
            full, parents, summary = self.git("show", "-s", "--format=%H%x00%P%x00%s", oid).split("\0")
            commits.append(dict(id=full, parents=parents.split(), summary=summary))
        refs = []
        for line in self.git("for-each-ref", "--format=%(objectname) %(refname)").splitlines():
            oid, name = line.split()
            if name.startswith("refs/heads/"):
                refs.append(dict(id=oid, name=name[11:], kind="local"))
            elif name.startswith("refs/remotes/"):
                refs.append(dict(id=oid, name=name[13:], kind="remote"))
            else:
                refs.append(dict(id=oid, name="tags/" + name[10:], kind="tag"))
        return dict(version=1, commits=commits, refs=refs, **settings)

    def run_helper(self, request):
        proc = subprocess.run([HELPER], input=json.dumps(request), capture_output=True, text=True,
                              cwd=self.repo, env=self.env, timeout=15, check=True)
        return json.loads(proc.stdout)

    def test_protocol_keeps_ids_and_order(self):
        req = self.request()
        response = self.run_helper(req)
        self.assertEqual(response["status"], "ok", response)
        self.assertEqual([c["id"] for c in req["commits"]], [r["id"] for r in response["rows"]])

    def test_invalid_and_unsupported(self):
        for change in [dict(version=2), dict(style="invalid"), dict(model="invalid"),
                       dict(model_toml="invalid"), dict(commits=[dict(id="bad", parents=[], summary="")])]:
            with self.subTest(change=change):
                req = self.request()
                req.update(change)
                self.assertEqual(self.run_helper(req)["status"], "unsupported")
        req = self.request()
        req["commits"].reverse()
        self.assertEqual(self.run_helper(req)["status"], "unsupported")
        req = self.request()
        req["commits"].append(req["commits"][0])
        self.assertEqual(self.run_helper(req)["status"], "unsupported")

    def test_empty_and_detached_and_octopus(self):
        self.assertEqual(self.run_helper(dict(version=1, commits=[]))["rows"], [])
        orphan = self.commit("unreferenced", self.tip)
        req = self.request([orphan, self.tip, self.main1])
        req["refs"] = []
        self.assertEqual(self.run_helper(req)["status"], "ok")
        octopus = self.commit("Merge branches 'a' and 'b'", self.main1, self.parallel, self.feature2)
        req = self.request([octopus, self.parallel, self.feature2, self.feature1, self.dev, self.main1, self.base])
        # Either an explicit unsupported result or a complete graph is safe.
        response = self.run_helper(req)
        self.assertIn(response["status"], ["ok", "unsupported"])
        if response["status"] == "ok":
            self.assertEqual(len(response["rows"]), len(req["commits"]))

    @unittest.skipUnless(shutil.which("git-graph"), "git-graph CLI is needed for differential tests")
    def test_cli_parity(self):
        for delete in [False, True]:
            if delete:
                self.git("update-ref", "-d", "refs/heads/feature/example")
            for style in ["normal", "round", "bold", "double", "ascii"]:
                for model in ["git-flow", "simple", "none"]:
                    for limit in [3, 256]:
                        with self.subTest(deleted=delete, style=style, model=model, limit=limit):
                            cli = subprocess.check_output(
                                ["git-graph", "--style", style, "--model", model, "--format", "%H",
                                 "--color", "always", "--wrap", "none", "-n", str(limit)],
                                cwd=self.repo, env=self.env, text=True)
                            # CLI chooses its own order. Supply that exact order to
                            # the helper to compare geometry, not history traversal.
                            graph_lines, graph_colors, ids = [], [], []
                            for raw in cli.splitlines():
                                line = ANSI.sub("", raw)
                                match = HASH.search(line)
                                if match:
                                    ids.append(match.group())
                                    # The CLI adds one outer padding column.
                                    self.assertTrue(line.startswith(" "))
                                    graph_lines.append(line[1:match.start()].rstrip())
                                    graph_colors.append(colored_characters(raw)[1:match.start()])
                                elif ids:
                                    self.assertTrue(line.startswith(" "))
                                    graph_lines.append(line[1:].rstrip())
                                    graph_colors.append(colored_characters(raw)[1:])
                            self.assertTrue(ids, cli)
                            response = self.run_helper(self.request(ids, style=style, model=model))
                            self.assertEqual(response["status"], "ok", response)
                            rendered = ["".join(cell["text"] for cell in line).rstrip()
                                        for row in response["rows"] for line in row["lines"]]
                            self.assertEqual(rendered, graph_lines)
                            rendered_colors = [[(char, cell["color"]) for cell in line for char in cell["text"]]
                                               for row in response["rows"] for line in row["lines"]]
                            # Padding is uncolored in the library and immaterial.
                            self.assertEqual(
                                [[item for item in line if item[0] != " "] for line in rendered_colors],
                                [[item for item in line if item[0] != " "] for line in graph_colors])


if __name__ == "__main__":
    unittest.main()
