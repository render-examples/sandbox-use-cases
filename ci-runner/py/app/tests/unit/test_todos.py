import pytest

from app.todos import MAX_TITLE_LENGTH, ValidationError, parse_id, parse_title


def test_trims_and_collapses_whitespace():
    assert parse_title("  buy   milk ") == "buy milk"


@pytest.mark.parametrize(
    ("value", "error"),
    [("   ", "title is required"), (42, "title must be a string"), (None, "title must be a string")],
)
def test_rejects_empty_and_non_string_titles(value, error):
    with pytest.raises(ValidationError, match=error):
        parse_title(value)


def test_rejects_titles_over_the_limit():
    assert parse_title("x" * MAX_TITLE_LENGTH)
    with pytest.raises(ValidationError):
        parse_title("x" * (MAX_TITLE_LENGTH + 1))


def test_accepts_positive_integer_ids():
    assert parse_id("7") == 7


@pytest.mark.parametrize("value", ["0", "-1", "1.5", "abc", ""])
def test_rejects_other_ids(value):
    with pytest.raises(ValidationError):
        parse_id(value)
