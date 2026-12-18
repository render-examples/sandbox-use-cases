"""Tries an HTTPS GET to each host and prints one JSON line per host: {"host", "reachable"}.

Hosts come from argv, or from /in/hosts.txt (one per line) when there are none, because the runner
starts main.py without arguments. "reachable" means any HTTP response came back, even an error
status: the point is whether the network let the request through, not what the server said.
"""

import json
import sys
import urllib.error
import urllib.request

TIMEOUT_SECONDS = 5


def hosts() -> list[str]:
    if len(sys.argv) > 1:
        return sys.argv[1:]
    with open("/in/hosts.txt", encoding="utf-8") as f:
        return [line.strip() for line in f if line.strip()]


def probe(host: str) -> dict:
    try:
        urllib.request.urlopen(f"https://{host}/", timeout=TIMEOUT_SECONDS).close()
        return {"host": host, "reachable": True}
    except urllib.error.HTTPError:
        return {"host": host, "reachable": True}
    except Exception as err:  # noqa: BLE001 - any other failure means the request didn't get through
        return {"host": host, "reachable": False, "error": type(err).__name__}


for host in hosts():
    print(json.dumps(probe(host)), flush=True)
