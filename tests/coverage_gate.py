"""Require hits in each core source file, excluding SDK and test code."""
import xml.etree.ElementTree as ET

classes = ET.parse("coverage.xml").findall(".//class")
for source in ("Program.cs", "Session.cs", "Bmw.cs", "Broker.cs", "PipeIdentity.cs", "Vault.cs", "ManagedKey.cs", "Quota.cs"):
    lines = {}
    for cls in classes:
        if cls.get("filename", "").split("/")[-1] == source:
            for line in cls.findall("./lines/line"):
                number = line.get("number")
                lines[number] = lines.get(number, False) or int(line.get("hits")) > 0
    hits = sum(lines.values())
    print(f"{source} covered {hits}/{len(lines)}")
    if not lines or hits / len(lines) < 0.50:
        raise SystemExit(f"{source} requires 50% line coverage")
