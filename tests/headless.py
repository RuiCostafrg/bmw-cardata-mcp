"""Never contact BMW or open the developer's vault during this check."""
import os
import pathlib
import subprocess
import tempfile

with tempfile.TemporaryDirectory() as home:
    env = dict(os.environ, HOME=home, XDG_DATA_HOME=home, BMW_MCP_VAULT_KEY="synthetic-invalid")
    command = ["dotnet", "bin/Debug/net11.0/bmw-mcp.dll", "connect", "--headless"]
    for flags in ([], ["--stream"]):
        result = subprocess.run(command + flags, env=env, stdin=subprocess.DEVNULL, capture_output=True, timeout=30)
        assert result.returncode == 1 and not result.stdout
        assert result.stderr.strip() == b"Run login --managed first."
        assert not list(pathlib.Path(home).rglob("login.vault"))
