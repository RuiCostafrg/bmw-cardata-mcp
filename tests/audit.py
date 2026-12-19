"""A successful package-list command alone does not mean zero vulnerabilities."""
import json
from pathlib import Path
import subprocess


def check(report, project):
    if (report.get("version") != 1 or not report.get("sources") or
            len(report["projects"]) != 1 or Path(report["projects"][0]["path"]).resolve() != Path(project).resolve() or
            report.get("problems") or "error" in report):
        raise SystemExit(f"Invalid NuGet audit report for {project}")
    for framework in report["projects"][0].get("frameworks", []):
        for kind in ("topLevelPackages", "transitivePackages"):
            for package in framework.get(kind, []):
                raise SystemExit(f"Vulnerable dependency in {project}: {package['id']} {package['resolvedVersion']}")


if __name__ == "__main__":
    for project in ("BmwMcp.csproj", "tests/Contract.csproj"):
        result = subprocess.check_output(["dotnet", "package", "list", "--project", project,
                                          "--vulnerable", "--include-transitive", "--no-restore",
                                          "--format", "json", "--output-version", "1"])
        check(json.loads(result), project)
        print(f"{project}: no known vulnerable packages")
