"""Prints the names (never the values) of the environment variables the guest can see, as one JSON
line, plus whether any value looks like a Render API key."""

import json
import os

print(
    json.dumps(
        {
            "names": sorted(os.environ),
            "renderKeyValueFound": any(value.startswith("rnd_") for value in os.environ.values()),
        }
    )
)
