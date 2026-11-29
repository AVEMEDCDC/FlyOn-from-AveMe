"""Тести отримання координат і публікованих даних.
Запуск з кореня проєкту: python -m unittest discover -s tests -v"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import fetch_forecast as ff  # noqa: E402

CONFIG = [{"id": "a", "name": "A"}, {"id": "b", "name": "B"}, {"id": "c", "name": "C"}]


class Coordinates(unittest.TestCase):
    def test_coordinates_are_merged_by_id(self):
        loc, skipped = ff.resolve_locations(CONFIG, {"a": [50.1, 37.2], "b": [50.5, 36.9]})
        self.assertEqual([l["id"] for l in loc], ["a", "b"])
        self.assertEqual((loc[0]["lat"], loc[0]["lon"]), (50.1, 37.2))
        self.assertEqual(skipped, ["C"])

    def test_bad_values_are_skipped(self):
        loc, skipped = ff.resolve_locations(CONFIG, {"a": [50.1], "b": "x", "c": ["1", "2"]})
        self.assertEqual(loc, [])
        self.assertEqual(skipped, ["A", "B", "C"])

    def test_old_format_with_inline_coordinates_still_works(self):
        loc, _ = ff.resolve_locations([{"id": "a", "name": "A", "lat": 1.5, "lon": 2.5}], {})
        self.assertEqual((loc[0]["lat"], loc[0]["lon"]), (1.5, 2.5))

    def test_env_variable_is_read(self):
        old = os.environ.get("LOCATIONS_JSON")
        try:
            os.environ["LOCATIONS_JSON"] = '{"a": [1, 2]}'
            self.assertEqual(ff.load_coordinates(), {"a": [1, 2]})
            os.environ["LOCATIONS_JSON"] = "not json"
            with self.assertRaises(ValueError):
                ff.load_coordinates()
        finally:
            if old is None:
                os.environ.pop("LOCATIONS_JSON", None)
            else:
                os.environ["LOCATIONS_JSON"] = old

    def test_repo_config_has_no_coordinates(self):
        data = json.loads((ROOT / "config/locations.json").read_text(encoding="utf-8"))
        for loc in data["locations"]:
            self.assertNotIn("lat", loc, "координати не повинні лежати в репозиторії")
            self.assertNotIn("lon", loc, "координати не повинні лежати в репозиторії")


class PublishedData(unittest.TestCase):
    def test_published_forecast_has_no_coordinates_or_elevation(self):
        ids = [l["id"] for l in json.loads((ROOT / "config/locations.json").read_text(encoding="utf-8"))["locations"]]
        coords = {i: [50.0 + n, 37.0 + n] for n, i in enumerate(ids)}
        hourly = {"time": [f"2026-11-13T{h:02d}:00" for h in range(24)]}
        response = [{"elevation": 170.0, "latitude": 50.0, "longitude": 37.0, "hourly": hourly} for _ in ids]
        with tempfile.TemporaryDirectory() as tmp:
            src, dst = Path(tmp) / "resp.json", Path(tmp) / "forecast.json"
            src.write_text(json.dumps(response), encoding="utf-8")
            env = {**os.environ, "LOCATIONS_JSON": json.dumps(coords)}
            subprocess.run([sys.executable, "-I", str(ROOT / "scripts/fetch_forecast.py"),
                            "--input", str(src), "--output", str(dst)],
                           check=True, env=env, cwd=tmp, capture_output=True)
            text = dst.read_text(encoding="utf-8")
        data = json.loads(text)
        self.assertEqual([l["id"] for l in data["locations"]], ids)
        for loc in data["locations"]:
            self.assertEqual(set(loc), {"id", "name", "hours"})
        for forbidden in ('"lat"', '"lon"', "elevation", "50.0", "37.0"):
            self.assertNotIn(forbidden, text)


if __name__ == "__main__":
    unittest.main()
