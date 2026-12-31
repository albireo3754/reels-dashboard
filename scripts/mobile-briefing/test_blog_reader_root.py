"""Offline checks for blog root moves. No bridge requests."""
import runpy
import unittest
from pathlib import Path

reader = runpy.run_path(str(Path(__file__).with_name("blog-reader-sync.py")))


class BlogRootTests(unittest.TestCase):
    def test_workspace_depth(self):
        vault = Path("/sample")
        blog = vault / "side/blog"
        for root in [blog, blog / "project"]:
            self.assertEqual(reader["vault_root"](root), vault)
        with self.assertRaises(ValueError):
            reader["vault_root"](vault / "elsewhere/blog")

    def test_stale_registry_cannot_clear_mobile_index(self):
        registry = {"objects": [], "snapshot": {"assets": [], "contents": [
            {"id": "one", "title": "Example", "date": "2026-01-01", "workflow": True}
        ]}}
        with self.assertRaisesRegex(ValueError, "check blog list"):
            reader["collect"](registry, Path("/sample/side/blog"))


if __name__ == "__main__":
    unittest.main()
