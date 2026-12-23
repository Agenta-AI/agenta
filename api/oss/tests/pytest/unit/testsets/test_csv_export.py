import csv

import pytest

from oss.src.apis.fastapi.testsets.utils import json_array_to_csv_file


@pytest.mark.parametrize(
    "prefix",
    [
        "=",
        "+",
        "-",
        "@",
        "\t",
        "\r",
        "  =",
        "\n+",
        " -",
        "\u00a0@",
        " \t",
        " \r",
        "＝",
        "＋",
        "－",
        "＠",
        "\ufeff=",
        " \ufeff＋",
    ],
)
def test_csv_export_quotes_text(tmp_path, prefix):
    path = tmp_path / "test.csv"
    key = prefix + "column"
    value = prefix + '1,"two"'
    rows = [{key: value}, {"number": -2, "text": "'=ok"}]

    json_array_to_csv_file(rows, path)

    with path.open(newline="", encoding="utf-8") as file:
        assert list(csv.DictReader(file)) == [
            {"'" + key: "'" + value, "number": "", "text": ""},
            {"'" + key: "", "number": "-2", "text": "'=ok"},
        ]
