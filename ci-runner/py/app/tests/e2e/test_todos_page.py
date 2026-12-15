import time

from playwright.sync_api import Page, expect


def test_add_a_todo_and_mark_it_done(page: Page):
    title = f"e2e {time.time_ns()}"
    page.goto("/")

    page.get_by_label("New todo").fill(title)
    page.get_by_role("button", name="Add").click()
    item = page.get_by_role("listitem").filter(has_text=title)
    expect(item).to_be_visible()

    page.get_by_label(f"Done: {title}").check()
    expect(item).to_have_class("done")


def test_shows_a_validation_error(page: Page):
    page.goto("/")
    page.get_by_role("button", name="Add").click()
    expect(page.get_by_role("alert")).to_have_text("title is required")
