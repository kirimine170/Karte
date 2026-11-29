#!/usr/bin/env python3
"""Validate the decision log and member registry fixtures."""

import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker


def verify(root, schema_name, fixture_glob):
    schema = json.loads((root / schema_name).read_bytes())
    Draft202012Validator.check_schema(schema)
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    fixtures = sorted((root / "fixtures").glob(fixture_glob))
    if not fixtures:
        raise SystemExit(f"No fixtures found for {schema_name} in {root.name}")
    for fixture in fixtures:
        data = json.loads(fixture.read_bytes())
        # JSON Schema cannot compare instance values. Go also checks self-references.
        expected_valid = (
            not fixture.name.startswith("invalid-")
            or fixture.name == "invalid-self-replacement.json"
        )
        if validator.is_valid(data) != expected_valid:
            raise SystemExit(f"{root.name}/{fixture.name}: unexpected schema validation result")
    return len(fixtures)


def main():
    root = Path(__file__).resolve().parents[1] / "schemas" / "decision-log"
    count = verify(root / "v0.1", "record.schema.json", "*.json")
    count += verify(root / "v0.2", "record.schema.json", "*-record.json")
    count += verify(root / "v0.2", "members.schema.json", "*-members.json")
    print(f"Validated {count} decision log fixtures")


if __name__ == "__main__":
    main()
