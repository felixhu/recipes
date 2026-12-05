from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from clean_normalized import (
    clean_nested_parens_ingredient,
    clean_recipe,
    extract_leaked_notes,
    fix_glued_temp,
    split_blob_step,
    strip_html_clean,
    title_case_all_caps,
)
from norm_md import NormalizedRecipe
import us_normalize as us


def test_us_normalize_gas_mark_keeps_following_space():
    assert us.normalize_temperatures("Preheat the oven to 180°C/gas 4 and line a tin") == (
        "Preheat the oven to 350°F and line a tin"
    )
    assert us.normalize_temperatures("Bake at 150°C/gas mark 2 for 1 hour") == (
        "Bake at 300°F for 1 hour"
    )
    assert us.normalize_temperatures("Preheat to 180°C (gas 4) before baking") == (
        "Preheat to 350°F before baking"
    )


def test_us_normalize_does_not_nest_gram_parens():
    line = "1/4 cup (30 grams) cornstarch"
    out = us.normalize_ingredient_line(line, baking=True)
    assert "((" not in out
    assert "1/4 cup (1/4 cup" not in out

    line2 = "200-250g flour"
    out2 = us.normalize_ingredient_line(line2, baking=True)
    assert out2.count("(") == 1
    assert "(200–250 g)" in out2


def test_title_case_all_caps():
    assert title_case_all_caps("CHARD GRATIN") == "Chard Gratin"
    assert title_case_all_caps("CATHERINE’S LOQUAT SAUCE") == "Catherine’s Loquat Sauce"
    assert (
        title_case_all_caps("CLEMENTINE SHERBET IN ITS SHELL À LA NORVÉGIENNE")
        == "Clementine Sherbet in Its Shell à la Norvégienne"
    )
    assert (
        title_case_all_caps("WHOLE-WHEAT PASTA WITH CAULIFLOWER, WALNUTS, AND RICOTTA SALATA")
        == "Whole-Wheat Pasta with Cauliflower, Walnuts, and Ricotta Salata"
    )
    assert title_case_all_caps("BRAIN SALAD II (MOKH)") == "Brain Salad II (Mokh)"
    # Mixed-case titles are untouched
    assert title_case_all_caps("Oven-Braised Beef with Tomatoes and Garlic") == (
        "Oven-Braised Beef with Tomatoes and Garlic"
    )


def test_strip_html_clean():
    assert strip_html_clean('<p dir="ltr">Mix well</p>') == "Mix well"
    assert (
        strip_html_clean('In a <a href="/foo">sterilised</a> jar<br /><br />Seal tightly.')
        == "In a sterilised jar Seal tightly."
    )


def test_fix_glued_temp():
    assert fix_glued_temp("Preheat an oven to 350°Fand line a pan") == (
        "Preheat an oven to 350°F and line a pan"
    )
    assert fix_glued_temp("Heat the oven to 325°FAnd mix") == "Heat the oven to 325°F and mix"
    assert fix_glued_temp("Bake at 300°Ffor 2 hours") == "Bake at 300°F for 2 hours"


def test_clean_nested_parens_ingredient():
    assert (
        clean_nested_parens_ingredient("1/4 cup (1/4 cup (30 g)) cornstarch")
        == "1/4 cup (30 g) cornstarch"
    )
    assert (
        clean_nested_parens_ingredient("3/4 cup (6oz, 3/4 cup (170 g)) unsalted butter")
        == "3/4 cup (6oz, 170 g) unsalted butter"
    )
    assert (
        clean_nested_parens_ingredient("1 3/4-2 lb (1 3/4 lb–2 lb (2 lb (900 g))) apples")
        == "1 3/4-2 lb (900 g) apples"
    )
    assert (
        clean_nested_parens_ingredient("2 ripe Hass avocados ((1-lb, 1 lb (450 g)))")
        == "2 ripe Hass avocados (1-lb, 450 g)"
    )


def test_extract_leaked_notes_preserves_mid_recipe_do_ahead():
    mid = [{"heading": None, "steps": ["Make base.", "Do ahead: Chill overnight.", "Bake at 450°F."]}]
    groups, notes, moved = extract_leaked_notes(mid, [])
    assert moved == 0
    assert len(groups[0]["steps"]) == 3
    assert notes == []


def test_extract_leaked_notes_moves_trailing_and_notes_block():
    instr = [
        {
            "heading": None,
            "steps": [
                "Mix everything.",
                "Bake for 30 minutes.",
                "Do ahead: Keeps 5 days in fridge.",
                "Notes:",
                "Toast your almonds.",
                "Can use pecans too.",
            ],
        }
    ]
    groups, notes, moved = extract_leaked_notes(instr, ["Original note."])
    assert moved == 3
    assert groups[0]["steps"] == ["Mix everything.", "Bake for 30 minutes."]
    assert notes == [
        "Original note.",
        "Do ahead: Keeps 5 days in fridge.",
        "Toast your almonds.",
        "Can use pecans too.",
    ]


def test_split_blob_step_preserves_all_words():
    blob = (
        "Preheat the oven to 375°F. Wash the chard and cut off the thick ends of the stems. "
        "Parboil the chard for 1 1/2 minutes in boiling salted water, then drain and refresh in cold water. "
        "Squeeze out excess water and chop coarsely. Melt 2 tbsp. butter in a heavy skillet over medium heat. "
        "Add the chard and garlic, cooking slowly uncovered for 8 minutes until tender. "
        "Gradually stir in the milk and simmer until absorbed. Season with salt, pepper, and nutmeg. "
        "Transfer to a buttered gratin dish, scatter Parmesan over top, and bake for 25 minutes until golden. "
        "Let rest 5 minutes before serving hot alongside crusty country bread."
    )
    chunks = split_blob_step(blob)
    assert len(chunks) >= 2
    assert " ".join(chunks) == blob


def test_clean_recipe_is_idempotent():
    r = NormalizedRecipe(
        id="test/sample#0",
        title="CHARD GRATIN",
        kind="book",
        source="Test Book",
        source_id="test-book",
        source_path="library/test",
        extraction_method="kindle-ax-llm",
        ingredient_groups=[{"heading": None, "items": ["1/4 cup (1/4 cup (30 g)) flour"]}],
        instruction_groups=[
            {
                "heading": None,
                "steps": [
                    "1. <p>Preheat oven to 350°Fand mix.</p>",
                    "2. Bake until golden.",
                    "Do ahead: Keeps 3 days.",
                ],
            }
        ],
        notes=[],
    )
    changed1, _ = clean_recipe(r)
    assert changed1
    assert r.title == "Chard Gratin"
    assert r.ingredient_groups[0]["items"] == ["1/4 cup (30 g) flour"]
    assert r.instruction_groups[0]["steps"] == [
        "Preheat oven to 350°F and mix.",
        "Bake until golden.",
    ]
    assert r.notes == ["Do ahead: Keeps 3 days."]

    changed2, _ = clean_recipe(r)
    assert not changed2
