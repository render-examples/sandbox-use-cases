"""Pure input validation, so it can be unit tested without a database."""

import re

MAX_TITLE_LENGTH = 200


class ValidationError(ValueError):
    pass


def parse_title(value: object) -> str:
    if not isinstance(value, str):
        raise ValidationError("title must be a string")
    title = re.sub(r"\s+", " ", value.strip())
    if not title:
        raise ValidationError("title is required")
    if len(title) > MAX_TITLE_LENGTH:
        raise ValidationError(f"title must be at most {MAX_TITLE_LENGTH} characters")
    return title


def parse_id(value: object) -> int:
    if not re.fullmatch(r"[0-9]+", str(value)) or int(str(value)) < 1:
        raise ValidationError("id must be a positive integer")
    return int(str(value))
