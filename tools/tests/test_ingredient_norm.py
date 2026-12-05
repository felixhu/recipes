"""Unit tests for deterministic ingredient parsing and canonicalization."""
import sys
from pathlib import Path

import pytest

TOOLS_DIR = Path(__file__).resolve().parent.parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

from ingredient_norm import canonicalize_name, is_staple_name, parse_ingredient


@pytest.mark.parametrize(
    "raw,exp_canon,exp_qty,exp_unit",
    [
        # Celery variants unify canonical + unit
        ("1 stick celery, finely diced", "celery", 1.0, "stalk"),
        ("1 celery stick, peeled and diced", "celery", 1.0, "stalk"),
        ("2 celery stalks, washed and cut into pieces", "celery", 2.0, "stalk"),
        ("3 celery ribs, chopped", "celery", 3.0, "stalk"),
        # Garlic cloves/heads keep units
        ("3 garlic cloves, halved", "garlic", 3.0, "clove"),
        ("2 garlic cloves, minced, divided", "garlic", 2.0, "clove"),
        ("1 head garlic, separated into cloves, left unpeeled", "garlic", 1.0, "head"),
        ("2 plump garlic cloves", "garlic", 2.0, "clove"),
        # Sage & fresh herbs
        ("3-4 sage leaves", "sage", 3.0, "leaf"),
        (
            "2 tbsp thinly-sliced sage leaves or 1 tsp chopped thyme leaves (optional)",
            "sage",
            2.0,
            "tbsp",
        ),
        ("2 sprigs fresh thyme", "thyme", 2.0, "sprig"),
        ("4 thyme sprigs", "thyme", 4.0, "sprig"),
        ("1 bunch flat-leaf parsley leaves", "parsley", 1.0, "bunch"),
        # Hyphenated qty-unit + or-clause head noun preservation
        (
            "1 1/4-lb (560-grams) butternut or another sturdy winter squash, peeled, seeded, sliced thin",
            "butternut squash",
            1.25,
            "lb",
        ),
        # Compound quantities
        ("1 tbsp plus 1 tsp finely chopped ginger", "ginger", 4 / 3, "tbsp"),
        ("1/2 cup plus 2 tbsp extra virgin olive oil", "olive oil", 0.625, "cup"),
        # Comma after leading adjective
        ("1 lb peeled, crushed tomatoes (fresh or tinned)", "canned tomato", 1.0, "lb"),
        ("2 boneless, skinless chicken breasts, diced", "chicken breast", 2.0, None),
        # Broken or-splits fixed
        ("2 tsp coarse or kosher salt, divided", "salt", 2.0, "tsp"),
        ("1 tsp (5 g) fine sea or table salt", "salt", 1.0, "tsp"),
        ("1 1/2 tbsp coarse kosher or pickling salt", "salt", 1.5, "tbsp"),
        ("0.25 small white or yellow onion finely sliced", "onion", 0.25, None),
        ("1 large or 2 medium Babcock peaches", "peach", 1.0, None),
        ("0.25 red or green pepper finely diced (optional)", "red bell pepper", 0.25, None),
        # Pre-unit modifiers
        ("2 heaped tbsp soft brown muscovado sugar", "muscovado sugar", 2.0, "tbsp"),
        # Package-size container units
        ("1 28-oz can of tomato puree or crushed tomatoes", "tomato puree", 1.0, "can"),
        ("1 28-oz can whole tomatoes", "canned tomato", 1.0, "can"),
        # Citrus juice / zest
        ("Juice of 1 lemon", "lemon", 1.0, None),
        ("Juice of 1/2 lemon", "lemon", 0.5, None),
        ("Finely grated zest of 2 unwaxed lemons", "lemon", 2.0, None),
        # Optional: prefix
        ("Optional: 1 tsp rose water", "rose water", 1.0, "tsp"),
        ("Optional: 2 tsp rosemary, chopped fine", "rosemary", 2.0, "tsp"),
        # Dried fruit preserved (not turned into fresh Produce)
        ("1/2 lb dried apricots", "dried apricot", 0.5, "lb"),
        # Brand prefix stripping
        ("2 cups King Arthur Unbleached All-Purpose Flour", "all-purpose flour", 2.0, "cup"),
        ("1 tsp King Arthur Pure Vanilla Extract", "vanilla extract", 1.0, "tsp"),
        # Trailing "plus extra"
        ("2 cups all-purpose flour, plus extra for dusting", "all-purpose flour", 2.0, "cup"),
        ("2 cups all-purpose flour plus extra to dust", "all-purpose flour", 2.0, "cup"),
        # Hyphenated vinegar & salt+pepper
        ("3 tbsp red-wine vinegar", "red wine vinegar", 3.0, "tbsp"),
        ("Fresh-ground black pepper", "black pepper", None, None),
        ("Salt and freshly ground black pepper", "salt and black pepper", None, None),
        ("Sea salt and freshly ground pepper", "salt and black pepper", None, None),
        # Bay leaves singularized properly (not 'bay leave')
        ("2 imported bay leaves", "bay leaf", 2.0, None),
        # Informal prefixes
        ("Drizzle of extra-virgin olive oil", "olive oil", None, None),
        ("Splash of red wine vinegar", "red wine vinegar", None, None),
        # Grass-fed beef chuck roast matches beef chuck roast
        ("3 lb grass-fed beef chuck roast", "beef chuck roast", 3.0, "lb"),
        ("1 (3 to 3 1/2 lb) boneless beef chuck roast, tied with a string", "beef chuck roast", 1.0, None),
        # Ground meats & spices must NOT lose 'ground' or collapse coriander -> cilantro
        ("1 lb ground beef", "ground beef", 1.0, "lb"),
        ("1 lb ground pork", "ground pork", 1.0, "lb"),
        ("1 lb ground meat (I use a mix of beef and pork)", "ground meat", 1.0, "lb"),
        ("1 tsp ground coriander", "ground coriander", 1.0, "tsp"),
        ("1 tsp ground ginger", "ground ginger", 1.0, "tsp"),
        ("2 sweet potatoes", "sweet potato", 2.0, None),
        ("1 sweet potato", "sweet potato", 1.0, None),
        ("1 cup whole milk", "whole milk", 1.0, "cup"),
        # Diacritics, hot sauce, bare cream/flour, adjective commas, modifier or-clauses, approx/dual measures
        ("1 cup Aïoli", "aioli", 1.0, "cup"),
        ("Hot sauce", "hot sauce", None, None),
        ("4-5 drops hot sauce (I used Sriracha)", "hot sauce", 4.0, "drop"),
        ("1/3 cup cream", "heavy cream", 1 / 3, "cup"),
        ("2 cups double or whipping cream", "heavy cream", 2.0, "cup"),
        ("2 1/2 cups flour", "all-purpose flour", 2.5, "cup"),
        ("2 lb red, ripe tomatoes, peeled and seeded", "tomato", 2.0, "lb"),
        ("3/4 cup dark, heavy honey, such as Greek Mount Hymettus", "dark heavy honey", 0.75, "cup"),
        ("2 large crisp, sweet apples", "sweet apple", 2.0, None),
        ("1 lb green, cracked olives", "green cracked olive", 1.0, "lb"),
        ("1 1/2 packed cups cubed, stale, firm bread, crusts removed", "bread", 1.5, "cup"),
        ("3 cups white or red wine vinegar", "white wine vinegar", 3.0, "cup"),
        ("20 white or green cardamom pods", "white cardamom pod", 20.0, None),
        ("3/4 cup poultry or meat stock", "chicken broth", 0.75, "cup"),
        ("3 cups meat or poultry stock, heated", "beef broth", 3.0, "cup"),
        ("7 1/3 cups / quarts vegetable or canola oil", "vegetable oil", 7 + 1 / 3, "cup"),
        ("1 lb Japanese or other small eggplant", "japanese eggplant", 1.0, "lb"),
        ("6 to 8 slices French or Italian bread, toasted", "bread", 6.0, "slice"),
        ("0.5oz dried, sliced porcini mushrooms", "dried sliced porcini mushroom", 0.5, "oz"),
        ("about 1 tbsp orange juice", "orange", 1.0, "tbsp"),
        ("Scant 1/2 cup whole, blanched almonds (about 5 oz)", "almond", 0.5, "cup"),
        ("A heaped 1/4 tsp fine sea or table salt", "salt", 0.25, "tsp"),
        ("12 oz / 12 oz boneless, skinless chicken thighs (, cut into slices)", "chicken thigh", 12.0, "oz"),
    ],
)
def test_parse_ingredient_cases(raw, exp_canon, exp_qty, exp_unit):
    p = parse_ingredient(raw)
    assert p.canonical == exp_canon, f"{raw!r} -> {p}"
    if exp_qty is None:
        assert p.quantity is None, f"{raw!r} -> {p}"
    else:
        assert p.quantity == pytest.approx(exp_qty, rel=1e-3), f"{raw!r} -> {p}"
    assert p.unit == exp_unit, f"{raw!r} -> {p}"


def test_optional_flag():
    p = parse_ingredient("Optional: 1 tsp rose water")
    assert p.optional is True
    assert p.canonical == "rose water"


def test_staples():
    assert is_staple_name("salt and black pepper")
    assert is_staple_name("garlic")
    assert not is_staple_name("butternut squash")
