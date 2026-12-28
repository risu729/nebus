"""Change the bridge's example configuration in place, as the design needs it."""

import sys
from pathlib import Path

import yaml

path = Path(sys.argv[1])
config = yaml.safe_load(path.read_text())
config["bridge"]["permissions"] = {
    "@owner:matrix.test": {
        "send_events": True,
        "commands": False,
        "login": True,
        "double_puppet": True,
    }
}
config["database"].update(
    type="sqlite3-fk-wal", uri="file:/data/slack.db?_txlock=immediate"
)
config["homeserver"].update(
    address="http://127.0.0.1:8008",
    domain="matrix.test",
    status_endpoint="http://localhost:9100/",
)
config["appservice"].update(
    address="http://127.0.0.1:29335", hostname="127.0.0.1", port=29335
)
config["provisioning"].update(
    shared_secret="synthetic-shared-secret", allow_matrix_auth=False
)
# Two workspaces can have channels or people with the same name. A direct message
# takes the name of the person.
for name in ("channel_name_template", "displayname_template"):
    config["network"][name] += " ({{.Team.Name}})"
config["backfill"]["enabled"] = True
config["logging"] = {
    "min_level": "debug",
    "writers": [{"type": "stdout", "format": "json"}],
}
path.write_text(yaml.safe_dump(config, allow_unicode=True))
