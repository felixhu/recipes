"""Deterministic ingredient line parser and canonicalizer for fridge matching & shopping."""
from dataclasses import dataclass
import json
from pathlib import Path
import re
import unicodedata

UNICODE_FRACTIONS = {
    "¼": 0.25, "½": 0.5, "¾": 0.75,
    "⅓": 1 / 3, "⅔": 2 / 3,
    "⅕": 0.2, "⅖": 0.4, "⅗": 0.6, "⅘": 0.8,
    "⅙": 1 / 6, "⅚": 5 / 6,
    "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875,
}

UNITS = {
    "tsp", "tsps", "teaspoon", "teaspoons",
    "tbsp", "tbsps", "tbs", "tablespoon", "tablespoons",
    "cup", "cups", "c",
    "oz", "ounce", "ounces", "fl oz", "fluid ounce", "fluid ounces",
    "lb", "lbs", "pound", "pounds",
    "g", "gm", "gms", "gram", "grams",
    "kg", "kgs", "kilogram", "kilograms",
    "ml", "mls", "milliliter", "milliliters", "millilitre", "millilitres",
    "l", "liter", "liters", "litre", "litres",
    "pt", "pint", "pints", "qt", "quart", "quarts", "gal", "gallon", "gallons",
    "pinch", "pinches", "dash", "dashes", "drop", "drops",
    "clove", "cloves", "head", "heads", "bulb", "bulbs",
    "bunch", "bunches", "sprig", "sprigs", "stalk", "stalks", "rib", "ribs",
    "slice", "slices", "piece", "pieces", "strip", "strips", "wedge", "wedges",
    "can", "cans", "tin", "tins", "jar", "jars", "bottle", "bottles",
    "package", "packages", "pkg", "packet", "packets", "pack", "packs", "box", "boxes",
    "bag", "bags", "handful", "handfuls", "knob", "knobs", "thumb", "inch", "inches", "cm",
    "stick", "sticks", "sheet", "sheets", "leaf", "leaves", "ear", "ears", "fillet", "fillets",
    "rasher", "rashers", "link", "links", "pod", "pods",
}

UNIT_CANON = {
    "teaspoon": "tsp", "teaspoons": "tsp", "tsps": "tsp",
    "tablespoon": "tbsp", "tablespoons": "tbsp", "tbsps": "tbsp", "tbs": "tbsp",
    "cups": "cup", "c": "cup",
    "ounce": "oz", "ounces": "oz",
    "pound": "lb", "pounds": "lb", "lbs": "lb",
    "gram": "g", "grams": "g", "gm": "g", "gms": "g",
    "kilogram": "kg", "kilograms": "kg", "kgs": "kg",
    "milliliter": "ml", "milliliters": "ml", "millilitre": "ml", "millilitres": "ml", "mls": "ml",
    "liter": "l", "liters": "l", "litre": "l", "litres": "l",
    "pints": "pint", "pt": "pint",
    "quarts": "quart", "qt": "quart",
    "gallons": "gallon", "gal": "gallon",
    "cloves": "clove", "heads": "head", "bulbs": "bulb",
    "bunches": "bunch", "sprigs": "sprig", "stalks": "stalk", "ribs": "rib",
    "slices": "slice", "pieces": "piece", "strips": "strip", "wedges": "wedge",
    "cans": "can", "tins": "tin", "jars": "jar", "bottles": "bottle",
    "packages": "package", "pkg": "package", "packets": "packet", "packs": "pack",
    "boxes": "box", "bags": "bag", "handfuls": "handful", "knobs": "knob",
    "inches": "inch", "sticks": "stick", "sheets": "sheet", "leaves": "leaf",
    "ears": "ear", "fillets": "fillet", "rashers": "rasher", "links": "link",
    "pods": "pod", "pinches": "pinch", "dashes": "dash", "drops": "drop",
}

# Modifiers that can appear between a quantity and a unit ("2 heaped tbsp", "1 large clove")
PRE_UNIT_MODIFIERS = {
    "heaped", "heaping", "level", "scant", "generous", "rounded", "packed",
    "loosely", "lightly", "firmly", "large", "medium", "small", "tiny", "big",
    "extra-large", "medium-sized", "fat", "plump", "thin", "thick", "good",
    "fresh", "whole", "about", "approx", "approximately", "around", "roughly",
    "just", "only", "full", "overflowing",
}

CONTAINER_UNITS = {
    "can", "cans", "tin", "tins", "jar", "jars", "bottle", "bottles",
    "package", "packages", "pkg", "packet", "packets", "pack", "packs",
    "box", "boxes", "bag", "bags", "carton", "cartons", "tub", "tubs",
}

SIZE_UNITS = {"oz", "ounce", "ounces", "g", "gm", "gram", "grams", "kg", "lb", "lbs", "ml", "l", "fl oz"}

# Compatible unit conversions for summing compound quantities ("1 tbsp plus 1 tsp")
VOL_TO_TSP = {"tsp": 1.0, "tbsp": 3.0, "cup": 48.0, "pint": 96.0, "quart": 192.0}
WT_TO_OZ = {"oz": 1.0, "lb": 16.0, "g": 1.0 / 28.3495, "kg": 35.274}

LEADING_ADJECTIVES = {
    "fresh", "freshly", "dry", "ground", "whole", "raw", "cooked", "uncooked",
    "large", "medium", "small", "tiny", "big", "extra-large", "medium-sized", "good-quality",
    "best-quality", "good", "quality", "best", "fine", "finely", "coarse", "coarsely",
    "rough", "roughly", "thin", "thinly", "thick", "thickly", "chopped", "diced", "minced",
    "sliced", "grated", "shredded", "crushed", "peeled", "pitted", "seeded", "halved",
    "quartered", "cubed", "trimmed", "washed", "rinsed", "drained", "packed", "loosely",
    "lightly", "firmly", "unsalted", "salted", "plain",
    "pure", "organic", "free-range", "pasture-raised", "grass-fed", "wild-caught",
    "cold", "warm", "hot", "boiling", "chilled", "well-chilled", "ice-cold",
    "thawed", "softened", "melted", "toasted", "roasted", "blanched", "ripe", "unripe",
    "red-ripe", "vine-ripened", "boneless", "skinless", "bone-in", "skin-on", "lean", "fatty",
    "cured", "heaped", "heaping", "level", "scant", "generous", "rounded", "about", "approx",
    "approximately", "around", "just", "only", "plus", "extra", "more", "unwaxed",
    "unbleached", "bleached", "fat", "plump", "juicy", "tender", "young", "baby-sized",
    "hard-cooked", "hard-boiled", "soft-boiled", "lightly-beaten", "well-beaten", "beaten",
    "thinly-sliced", "finely-chopped", "finely-diced", "finely-grated", "finely-minced",
    "coarsely-chopped", "roughly-chopped", "freshly-ground", "fresh-ground", "freshly-grated",
    "fresh-grated", "freshly-squeezed", "fresh-squeezed", "deveined", "cored", "stemmed",
    "hulled", "shelled", "deseeded", "sifted", "crumbled", "torn", "snipped", "bruised",
    "smashed", "mashed", "whipped", "stiff", "soft", "firm", "full-fat", "full-bodied",
    "fruity", "imported", "artisan", "homemade", "store-bought", "crisp", "crispy", "stale", "day-old",
    "a", "an", "the", "of", "some", "few", "couple", "several",
}

# Single-word adjectives/modifiers that must NEVER stand alone as an ingredient after a comma or " or " split
OR_MODIFIER_WORDS = LEADING_ADJECTIVES | {
    "red", "green", "yellow", "white", "black", "brown", "purple", "orange", "pink", "dark", "light",
    "golden", "sweet", "tart", "sour", "bitter", "spicy", "hot", "mild", "sharp", "aged", "young",
    "sea", "kosher", "table", "flaky", "rock", "pickling", "maldon",
    "dried", "frozen", "canned", "tinned", "bottled", "jarred", "smoked",
    "butternut", "acorn", "kabocha", "delicata", "hubbard",
    "lamb", "beef", "chicken", "pork", "veal", "duck", "turkey", "vegetable", "fish", "mushroom",
    "poultry", "meat", "canola", "olive", "sunflower",
    "double", "single", "heavy", "whipping", "unsweetened", "sweetened",
    "crisp", "crispy", "stale", "well-toasted", "day-old",
    "grilled", "broiled", "baked", "fried", "braised", "steamed", "boiled",
    "french", "italian", "japanese", "greek", "spanish", "mexican", "chinese", "thai", "indian",
    "pinto", "navy", "kidney", "cannellini", "other", "another", "any", "similar",
}

# Modifiers where the right side of "A or B" is preferred wholesale (e.g. "double or whipping cream", "stale or well-toasted rye bread")
OR_DROP_LEFT_WORDS = LEADING_ADJECTIVES | {
    "double", "single", "stale", "well-toasted", "unsweetened", "sweetened",
    "crisp", "crispy", "grilled", "broiled", "dried", "frozen",
}

# Leading approximation words before a numeric quantity ("about 1 tbsp", "scant 1/2 cup", "a heaped 1/4 tsp")
LEADING_APPROX_RE = re.compile(
    r"^(?:(?:a|an)\s+)?(?:about|approx\.?|approximately|around|roughly|scant|heaped|heaping|generous|rounded|level|just|only)\s+(?=(?:\d|[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]))",
    re.IGNORECASE,
)

# Duplicate metric/US conversion directly after parsed qty+unit ("/ 12 oz", "–11 oz / 8 - 10 oz", "/ quarts")
DUAL_MEASURE_RE = re.compile(
    r"^(?:[-–—/]\s*(?:(?:(?:\d+\s+)?\d+/\d+|\d+(?:\.\d+)?|[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|\d+\s*[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])"
    r"(?:\s*(?:[-–—]|to)\s*(?:(?:\d+\s+)?\d+/\d+|\d+(?:\.\d+)?|[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]))?\s*[-]?\s*)?"
    r"(?:oz|ounces?|lbs?|pounds?|g|gm|gms|grams?|kg|ml|l|cups?|tbsp|tsp|quarts?|pints?)\.?\s*)+",
    re.IGNORECASE,
)

FRESH_HERBS = {
    "basil", "thai basil", "parsley", "flat-leaf parsley", "italian parsley", "curly parsley",
    "cilantro", "coriander", "mint", "thyme", "lemon thyme", "sage", "rosemary", "oregano",
    "marjoram", "tarragon", "dill", "chervil", "chive", "chives", "sorrel", "lovage", "savory",
}

# Brand prefixes that show up verbatim in scraped recipes
BRAND_PREFIX_RE = re.compile(
    r"^(?:king\s+arthur(?:\s+(?:unbleached|organic|pure))?\s+|"
    r"freshlay\s+farms(?:\s+golden\s+yolker)?\s+|"
    r"doves\s+farm(?:\s+organic)?\s+|"
    r"maldon\s+)",
    re.IGNORECASE,
)

# Informal leading measures without numeric quantities ("drizzle of olive oil", "splash of vinegar")
INFORMAL_PREFIX_RE = re.compile(
    r"^(?:(?:a|the)\s+)?(?:good\s+|small\s+|large\s+|generous\s+|big\s+|little\s+)?"
    r"(?:drizzle|splash|glug|squeeze|sprinkle|scatter|scattering|handful|pinch|pinches|"
    r"dash|dashes|drop|drops|few\s+drops|couple\s+of|few|knob|sliver|touch|hint|grinding|grinds)\s+(?:of\s+)?",
    re.IGNORECASE,
)

# Citrus zest/juice phrasing ("Juice of 1 lemon", "Finely grated zest and juice of 1/2 unwaxed lemon")
CITRUS_ZEST_JUICE_RE = re.compile(
    r"^(?:(?:finely\s+|freshly\s+)?(?:grated|squeezed|strained|pared)\s+)*"
    r"(?:zest|juice|rind)(?:\s+and\s+(?:(?:finely\s+|freshly\s+)?(?:grated|squeezed|strained)\s+)*(?:zest|juice|rind))?"
    r"\s+(?:of|from)\s+(?:about\s+)?",
    re.IGNORECASE,
)

# UK <-> US and common culinary aliases -> canonical name
ALIASES = {
    "aubergine": "eggplant",
    "aubergines": "eggplant",
    "courgette": "zucchini",
    "courgettes": "zucchini",
    "coriander": "cilantro",
    "coriander leaf": "cilantro",
    "coriander leaves": "cilantro",
    "fresh coriander": "cilantro",
    "spring onion": "scallion",
    "spring onions": "scallion",
    "green onion": "scallion",
    "green onions": "scallion",
    "salad onion": "scallion",
    "rocket": "arugula",
    "wild rocket": "arugula",
    "caster sugar": "sugar",
    "superfine sugar": "sugar",
    "granulated sugar": "sugar",
    "white sugar": "sugar",
    "icing sugar": "powdered sugar",
    "confectioners sugar": "powdered sugar",
    "confectioners' sugar": "powdered sugar",
    "plain flour": "all-purpose flour",
    "plain white flour": "all-purpose flour",
    "all purpose flour": "all-purpose flour",
    "white flour": "all-purpose flour",
    "flour": "all-purpose flour",
    "self raising flour": "self-rising flour",
    "self-raising flour": "self-rising flour",
    "strong white bread flour": "bread flour",
    "strong bread flour": "bread flour",
    "whole-wheat flour": "whole wheat flour",
    "wholemeal flour": "whole wheat flour",
    "cream": "heavy cream",
    "whipped cream": "whipped cream",
    "double cream": "heavy cream",
    "whipping cream": "heavy cream",
    "heavy whipping cream": "heavy cream",
    "thickened cream": "heavy cream",
    "thickened cream heavy cream": "heavy cream",
    "single cream": "light cream",
    "hot sauce": "hot sauce",
    "hot sauces": "hot sauce",
    "hot paprika": "hot paprika",
    "poultry stock": "chicken broth",
    "meat stock": "beef broth",
    "prawn": "shrimp",
    "prawns": "shrimp",
    "king prawn": "shrimp",
    "king prawns": "shrimp",
    "tiger prawn": "shrimp",
    "tiger prawns": "shrimp",
    "beef mince": "ground beef",
    "minced beef": "ground beef",
    "ground beef": "ground beef",
    "lamb mince": "ground lamb",
    "minced lamb": "ground lamb",
    "ground lamb": "ground lamb",
    "pork mince": "ground pork",
    "minced pork": "ground pork",
    "ground pork": "ground pork",
    "ground turkey": "ground turkey",
    "ground chicken": "ground chicken",
    "ground veal": "ground veal",
    "ground meat": "ground meat",
    "ground coriander": "ground coriander",
    "ground ginger": "ground ginger",
    "sweet butter": "butter",
    "sweet potato": "sweet potato",
    "sweet potatoes": "sweet potato",
    "dry white wine": "white wine",
    "dry red wine": "red wine",
    "dry sherry": "dry sherry",
    "dry vermouth": "dry vermouth",
    "dry mustard": "mustard powder",
    "whole milk": "whole milk",
    "whole wheat flour": "whole wheat flour",
    "bicarbonate of soda": "baking soda",
    "bicarb": "baking soda",
    "double-acting baking powder": "baking powder",
    "cornflour": "cornstarch",
    "rapeseed oil": "canola oil",
    "groundnut oil": "peanut oil",
    "extra virgin olive oil": "olive oil",
    "extra-virgin olive oil": "olive oil",
    "light olive oil": "olive oil",
    "red-wine vinegar": "red wine vinegar",
    "white-wine vinegar": "white wine vinegar",
    "kosher salt": "salt",
    "sea salt": "salt",
    "flaky sea salt": "salt",
    "flaky salt": "salt",
    "fine sea salt": "salt",
    "table salt": "salt",
    "maldon salt": "salt",
    "black peppercorn": "black pepper",
    "black peppercorns": "black pepper",
    "peppercorn": "black pepper",
    "peppercorns": "black pepper",
    "cracked black pepper": "black pepper",
    "ground black pepper": "black pepper",
    "fresh-ground black pepper": "black pepper",
    "freshly ground black pepper": "black pepper",
    "freshly ground pepper": "black pepper",
    "salt and pepper": "salt and black pepper",
    "salt and black pepper": "salt and black pepper",
    "salt and freshly ground black pepper": "salt and black pepper",
    "salt and freshly ground pepper": "salt and black pepper",
    "salt and fresh-ground black pepper": "salt and black pepper",
    "sea salt and freshly ground black pepper": "salt and black pepper",
    "sea salt and freshly ground pepper": "salt and black pepper",
    "flaky sea salt and freshly ground black pepper": "salt and black pepper",
    "kosher salt and freshly ground black pepper": "salt and black pepper",
    "kosher salt and freshly ground pepper": "salt and black pepper",
    "garlic clove": "garlic",
    "garlic cloves": "garlic",
    "clove garlic": "garlic",
    "cloves garlic": "garlic",
    "garlic bulb": "garlic",
    "garlic bulbs": "garlic",
    "celery stick": "celery",
    "celery sticks": "celery",
    "celery stalk": "celery",
    "celery stalks": "celery",
    "celery rib": "celery",
    "celery ribs": "celery",
    "fennel bulb": "fennel",
    "fennel bulbs": "fennel",
    "lemongrass stalk": "lemongrass",
    "lemongrass stalks": "lemongrass",
    "root ginger": "ginger",
    "ginger root": "ginger",
    "fresh ginger root": "ginger",
    "yellow onion": "onion",
    "brown onion": "onion",
    "white onion": "onion",
    "spanish onion": "onion",
    "tinned tomato": "canned tomato",
    "tinned tomatoes": "canned tomato",
    "canned tomatoes": "canned tomato",
    "chopped tomatoes": "canned tomato",
    "crushed tomatoes": "canned tomato",
    "plum tomatoes": "canned tomato",
    "san marzano tomatoes": "canned tomato",
    "whole tomato": "canned tomato",
    "whole tomatoes": "canned tomato",
    "passata": "tomato puree",
    "tomato passata": "tomato puree",
    "tomato purée": "tomato puree",
    "parmigiano reggiano": "parmesan",
    "parmigiano-reggiano": "parmesan",
    "parmigiano-reggiano cheese": "parmesan",
    "parmigiano": "parmesan",
    "parmesan cheese": "parmesan",
    "pecorino romano": "pecorino",
    "pecorino romano cheese": "pecorino",
    "fontina cheese": "fontina",
    "ricotta cheese": "ricotta",
    "chicken stock": "chicken broth",
    "vegetable stock": "vegetable broth",
    "veg stock": "vegetable broth",
    "beef stock": "beef broth",
    "broad bean": "fava bean",
    "broad beans": "fava bean",
    "french bean": "green bean",
    "french beans": "green bean",
    "runner bean": "green bean",
    "runner beans": "green bean",
    "mangetout": "snow pea",
    "swede": "rutabaga",
    "gammon": "ham",
    "streaky bacon": "bacon",
    "back bacon": "bacon",
    "pancetta": "pancetta",
    "flat-leaf parsley": "parsley",
    "flat leaf parsley": "parsley",
    "italian parsley": "parsley",
    "curly parsley": "parsley",
    "red chilli": "red chile",
    "red chillies": "red chile",
    "chilli": "chile",
    "chillies": "chile",
    "chilli flakes": "red pepper flakes",
    "chili flakes": "red pepper flakes",
    "crushed red pepper": "red pepper flakes",
    "crushed red pepper flakes": "red pepper flakes",
    "dried chilli flakes": "red pepper flakes",
    "dried chili flakes": "red pepper flakes",
    "dried red pepper flakes": "red pepper flakes",
    "garbanzo bean": "chickpea",
    "garbanzo beans": "chickpea",
    "chick-pea": "chickpea",
    "chick-peas": "chickpea",
    "bell pepper": "bell pepper",
    "red pepper": "red bell pepper",
    "green pepper": "green bell pepper",
    "yellow pepper": "yellow bell pepper",
    "capsicum": "bell pepper",
    "scallions": "scallion",
    "shallots": "shallot",
    "carrots": "carrot",
    "onions": "onion",
    "lemons": "lemon",
    "limes": "lime",
    "oranges": "orange",
    "eggs": "egg",
    "egg yolks": "egg yolk",
    "egg whites": "egg white",
    "tomatoes": "tomato",
    "cherry tomatoes": "cherry tomato",
    "potatoes": "potato",
    "new potatoes": "potato",
    "mushrooms": "mushroom",
    "chickpeas": "chickpea",
    "lentils": "lentil",
    "anchovies": "anchovy",
    "anchovy fillet": "anchovy",
    "anchovy fillets": "anchovy",
    "salt-packed anchovy": "anchovy",
    "salt-packed anchovy fillet": "anchovy",
    "capers": "caper",
    "olives": "olive",
    "black olives": "olive",
    "green olives": "olive",
    "kalamata olives": "olive",
    "chicken thighs": "chicken thigh",
    "chicken breasts": "chicken breast",
    "chicken legs": "chicken leg",
    "chicken wings": "chicken wing",
    "pork chops": "pork chop",
    "lamb shanks": "lamb shank",
    "bay leaves": "bay leaf",
    "bay leave": "bay leaf",
    "thyme sprigs": "thyme",
    "rosemary sprigs": "rosemary",
    "sage leaves": "sage",
    "basil leaves": "basil",
    "mint leaves": "mint",
    "spinach leaves": "spinach",
    "spinach leaf": "spinach",
    "lemon juice": "lemon",
    "lemon zest": "lemon",
    "lemon wedge": "lemon",
    "lime juice": "lime",
    "lime zest": "lime",
    "lime wedge": "lime",
    "orange juice": "orange",
    "orange zest": "orange",
    "natural yogurt": "yogurt",
    "greek yoghurt": "greek yogurt",
    "yoghurt": "yogurt",
    "dried pasta": "pasta",
    "breadcrumbs": "bread crumbs",
    "dried bread crumbs": "bread crumbs",
    "dried breadcrumbs": "bread crumbs",
    "gelatine leaf": "gelatin sheet",
    "gelatine leaves": "gelatin sheet",
    "gelatin leaf": "gelatin sheet",
    "gelatin leaves": "gelatin sheet",
    "vanilla pod": "vanilla bean",
    "vanilla pods": "vanilla bean",
}

STAPLES = {
    "salt", "black pepper", "pepper", "salt and black pepper",
    "water", "ice", "ice water", "warm water", "hot water",
    "olive oil", "vegetable oil", "canola oil", "neutral oil", "sunflower oil", "cooking oil",
    "butter", "sugar", "brown sugar", "all-purpose flour", "flour", "garlic", "onion",
    "bay leaf", "red pepper flakes", "baking powder", "baking soda", "vanilla extract", "vanilla",
    "soy sauce", "white wine vinegar", "red wine vinegar", "apple cider vinegar", "vinegar",
    "cornstarch", "honey", "dijon mustard", "mustard",
}

# Optional external alias map generated by tools/normalize_db_ingredients.py
_EXTRA_ALIASES_PATH = Path(__file__).resolve().parent / "ingredient_aliases.json"
_EXTRA_ALIASES: dict[str, str] | None = None


def _get_extra_aliases() -> dict[str, str]:
    global _EXTRA_ALIASES
    if _EXTRA_ALIASES is None:
        if _EXTRA_ALIASES_PATH.is_file():
            try:
                data = json.loads(_EXTRA_ALIASES_PATH.read_text(encoding="utf-8"))
                _EXTRA_ALIASES = {str(k).lower(): str(v).lower() for k, v in data.items() if k and v}
            except Exception:
                _EXTRA_ALIASES = {}
        else:
            _EXTRA_ALIASES = {}
    return _EXTRA_ALIASES


def reload_extra_aliases() -> None:
    global _EXTRA_ALIASES
    _EXTRA_ALIASES = None


_NUM_ATOM = r"(?:\d+\s+)?\d+/\d+|\d+(?:\.\d+)?|[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|\d+\s*[¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]"

QTY_RE = re.compile(
    rf"^\s*(?P<qty>{_NUM_ATOM})"
    rf"(?:\s*(?:[-–—]|to)\s*(?:{_NUM_ATOM}))?",
    re.IGNORECASE,
)

# Container size like "28-oz can" or "14 oz tin"
PKG_CONTAINER_RE = re.compile(
    rf"^(?:{_NUM_ATOM})\s*[-]?\s*(?:oz|ounces?|g|gm|grams?|kg|lbs?|ml|l|fl\s+oz)\.?\s+"
    r"(?P<container>cans?|tins?|jars?|bottles?|packages?|pkg|packets?|packs?|boxes?|bags?|cartons?|tubs?)\b\.?\s*",
    re.IGNORECASE,
)

# Compound secondary quantity like "plus 1 tsp" or "+ 2 tbsp"
COMPOUND_QTY_RE = re.compile(
    rf"^(?:plus|\+|and)\s+(?P<qty2>{_NUM_ATOM})\s*[-]?\s*(?P<unit2>[a-zA-Z]+)\.?\b\s*",
    re.IGNORECASE,
)

PAREN_RE = re.compile(r"\([^()]*\)")
SPLIT_PREP_RE = re.compile(r"[,;]\s*|\s+[-–—]\s+")
TRAILING_PHRASE_RE = re.compile(
    r"\b(?:to taste|for serving|for garnish|for frying|for dusting|for greasing|for brushing|"
    r"for rolling|for coating|to serve|to garnish|to dust|as needed|if needed|"
    r"plus more.*|plus extra.*|or more.*|or to taste|divided|optional|"
    r"at room temperature|room temperature|cut into.*|sliced into.*|chopped into.*|"
    r"peeled and.*|washed and.*|trimmed and.*|drained and.*|rinsed and.*|patted dry)\b.*$",
    re.IGNORECASE,
)

# Trailing unpunctuated prep phrases ("red or green pepper finely diced", "onion thinly sliced")
TRAILING_PREP_RE = re.compile(
    r"\s+(?:(?:very\s+)?(?:finely|thinly|thickly|coarsely|roughly|lightly|freshly)\s+)?"
    r"(?:chopped|diced|minced|sliced|grated|shredded|crushed|peeled|pitted|seeded|"
    r"halved|quartered|cubed|trimmed|washed|rinsed|drained|deveined|cored|stemmed|julienned)\s*$",
    re.IGNORECASE,
)


@dataclass
class ParsedIngredient:
    raw_text: str
    canonical: str | None
    quantity: float | None
    unit: str | None
    prep: str | None
    optional: bool


def _parse_num(s: str) -> float | None:
    s = s.strip()
    total = 0.0
    for ch, val in UNICODE_FRACTIONS.items():
        if ch in s:
            s = s.replace(ch, "").strip()
            total += val
    if not s:
        return total or None
    parts = s.split()
    for p in parts:
        if "/" in p:
            a, b = p.split("/", 1)
            try:
                total += float(a) / float(b)
            except (ValueError, ZeroDivisionError):
                return None
        else:
            try:
                total += float(p)
            except ValueError:
                return None
    return total


def _strip_parens(text: str) -> str:
    prev = None
    cur = text
    for _ in range(4):
        if cur == prev:
            break
        prev = cur
        cur = PAREN_RE.sub(" ", cur)
    return re.sub(r"\s+", " ", cur).strip()


def _lookup_alias(name: str) -> str | None:
    if name in ALIASES:
        return ALIASES[name]
    extra = _get_extra_aliases()
    if name in extra:
        return extra[name]
    return None


def _singularize(name: str) -> str:
    hit = _lookup_alias(name)
    if hit:
        return hit
    # Handle "... leaves" -> "... leaf" cleanly before generic -s stripping
    if name.endswith(" leaves"):
        cand = name[:-6] + "leaf"
        return _lookup_alias(cand) or cand
    if name.endswith(" leave"):
        cand = name[:-5] + "leaf"
        return _lookup_alias(cand) or cand
    if name.endswith(" halves"):
        cand = name[:-6] + "half"
        return _lookup_alias(cand) or cand
    if len(name) > 4 and name.endswith("ies"):
        cand = name[:-3] + "y"
        return _lookup_alias(cand) or cand
    if len(name) > 4 and name.endswith("es") and not name.endswith(("cheese", "sauce", "paste", "puree", "chives", "leaves")):
        if name.endswith(("oes", "ches", "shes", "xes")):
            cand = name[:-2]
            return _lookup_alias(cand) or cand
    if len(name) > 3 and name.endswith("s") and not name.endswith((
        "ss", "us", "is", "as", "os", "cous", "humus", "molasses", "oats",
        "greens", "beans", "peas", "berries", "noodles", "flakes", "crumbs",
        "lentils", "chives", "cress",
    )):
        cand = name[:-1]
        return _lookup_alias(cand) or cand
    return name


def _fold_diacritics(text: str) -> str:
    """Fold Latin diacritics (e.g. aïoli -> aioli, crème fraîche -> creme fraiche) to ASCII."""
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode("ascii")


def _resolve_or_clause(s: str) -> str:
    """Resolve 'X or Y' without leaving dangling adjectives like 'coarse', 'red', 'butternut', 'double'."""
    if " or " not in s:
        return s
    left, right = s.split(" or ", 1)
    left = left.strip()
    right = right.strip()
    if not left:
        return right

    left_words = left.split()
    # Clean leading qty and trailing prep words from right for head-noun inspection
    right_clean = re.sub(rf"^(?:{_NUM_ATOM})\s+", "", right).strip()
    for _ in range(3):
        prev = right_clean
        right_clean = TRAILING_PREP_RE.sub("", right_clean).strip()
        if right_clean == prev:
            break
    right_words = right_clean.split()

    # If left is purely generic leading/style adjectives (e.g. "large or 2 medium peaches",
    # "fresh or frozen cherries", "coarse or kosher salt", "double or whipping cream"), prefer right
    if all(w in OR_DROP_LEFT_WORDS for w in left_words):
        return right_clean or left

    # If left consists solely of modifiers/varieties (e.g. "butternut or another sturdy winter squash",
    # "white or red wine vinegar", "white or green cardamom pods", "French or Italian garlic sausage",
    # "poultry or meat stock", "vegetable or canola oil", "Japanese or other small eggplant"),
    # attach the trailing noun phrase from right.
    if all(w in OR_MODIFIER_WORDS for w in left_words) and len(right_words) >= 2:
        last_two = " ".join(right_words[-2:])
        if (
            right_words[-1] in UNITS
            or last_two in (
                "wine vinegar", "bell pepper", "bell peppers", "garlic sausage",
                "rye bread", "olive oil", "chile pepper", "chili pepper", "cardamom pod",
                "cardamom pods", "chili peppers", "chile peppers",
            )
        ):
            head_phrase = last_two
        else:
            head_phrase = right_words[-1]
        if head_phrase and head_phrase not in LEADING_ADJECTIVES and len(head_phrase) >= 3:
            kept_left = [w for w in left_words if w not in OR_DROP_LEFT_WORDS] or left_words[-1:]
            first_head = head_phrase.split()[0]
            if kept_left[-1] == first_head:
                return head_phrase
            return f"{' '.join(kept_left)} {head_phrase}"

    return left


def _strip_post_noun_unit(name: str, existing_unit: str | None) -> tuple[str, str | None]:
    """Extract trailing count units from canonical names like 'garlic cloves', 'celery sticks', 'sage leaves'."""
    words = name.split()
    if len(words) < 2:
        return name, existing_unit

    last = words[-1]
    last_unit = UNIT_CANON.get(last, last) if last in UNITS else None
    if last == "leave":
        last_unit = "leaf"

    if not last_unit:
        return name, existing_unit

    base = " ".join(words[:-1])
    base_canon = _lookup_alias(base) or _singularize(base)

    # Garlic cloves / bulbs
    if base_canon == "garlic" and last_unit in ("clove", "bulb", "head"):
        return "garlic", existing_unit or last_unit

    # Celery sticks / stalks / ribs -> unify unit to 'stalk'
    if base_canon == "celery" and last_unit in ("stick", "stalk", "rib"):
        return "celery", existing_unit or "stalk"

    # Lemongrass stalks, fennel bulbs
    if base_canon == "lemongrass" and last_unit == "stalk":
        return "lemongrass", existing_unit or "stalk"
    if base_canon == "fennel" and last_unit == "bulb":
        return "fennel", existing_unit or "bulb"

    # Fresh herbs + leaf/sprig/stalk/bunch
    if base_canon in FRESH_HERBS and last_unit in ("leaf", "sprig", "stalk", "bunch"):
        herb = _lookup_alias(base_canon) or base_canon
        return herb, existing_unit or last_unit

    # Citrus wedges / slices
    if base_canon in ("lemon", "lime", "orange") and last_unit in ("wedge", "slice"):
        return base_canon, existing_unit or last_unit

    # Spinach leaves
    if base_canon in ("spinach", "baby spinach") and last_unit == "leaf":
        return base_canon, existing_unit

    return name, existing_unit


def canonicalize_name(text: str, *, _return_post_unit: bool = False):
    s = _fold_diacritics(text.lower().strip())
    s = _strip_parens(s)
    s = TRAILING_PHRASE_RE.sub("", s)
    s = INFORMAL_PREFIX_RE.sub("", s)
    s = _resolve_or_clause(s)
    for _ in range(3):
        prev = s
        s = TRAILING_PREP_RE.sub("", s).strip()
        if s == prev:
            break
    s = re.sub(r"[^a-z0-9\s'-]", " ", s)
    s = re.sub(r"\s+", " ", s).strip(" '-")
    if not s:
        return (None, None) if _return_post_unit else None

    s = BRAND_PREFIX_RE.sub("", s).strip()
    if not s:
        return (None, None) if _return_post_unit else None

    # Extract post-noun units BEFORE alias lookup so '3 garlic cloves' / '1 celery stick' keep their unit
    s, post_unit = _strip_post_noun_unit(s, None)

    hit = _lookup_alias(s)
    if hit:
        return (hit, post_unit) if _return_post_unit else hit

    # Strip leading adjectives/units/fillers
    words = s.split()
    while len(words) > 1 and (words[0] in LEADING_ADJECTIVES or words[0] in UNITS):
        cand = " ".join(words)
        cand_post, pu = _strip_post_noun_unit(cand, post_unit)
        if pu is not None or cand_post != cand:
            cand = cand_post
            post_unit = pu
        hit = _lookup_alias(cand)
        if hit:
            return (hit, post_unit) if _return_post_unit else hit
        words.pop(0)
    # Strip leading articles/prepositions again if exposed
    while len(words) > 1 and words[0] in ("of", "a", "an", "the"):
        words.pop(0)
    if not words:
        return (None, None) if _return_post_unit else None

    cleaned = " ".join(words)
    # Re-check brand prefix after stripping leading words
    cleaned = BRAND_PREFIX_RE.sub("", cleaned).strip()

    # Check post-noun units BEFORE final alias/singularize
    cleaned_post, post_unit = _strip_post_noun_unit(cleaned, post_unit)
    if post_unit is not None or cleaned_post != cleaned:
        cleaned = cleaned_post

    hit = _lookup_alias(cleaned)
    if hit:
        return (hit, post_unit) if _return_post_unit else hit

    cleaned = _singularize(cleaned)
    # Check post-noun units once more after singularizing (e.g. "flat-leaf parsley leaf")
    cleaned_post2, post_unit2 = _strip_post_noun_unit(cleaned, post_unit)
    cleaned = cleaned_post2
    post_unit = post_unit or post_unit2

    # Final alias pass (including LLM-learned extra aliases)
    hit = _lookup_alias(cleaned)
    if hit:
        cleaned = hit

    if len(cleaned) < 2 or len(cleaned) > 60:
        return (None, None) if _return_post_unit else None
    return (cleaned, post_unit) if _return_post_unit else cleaned


def _split_main_and_prep(rest: str) -> tuple[str, str | None]:
    """Split ingredient name from trailing prep notes without stranding leading adjectives like 'peeled, crushed tomatoes'."""
    segments = SPLIT_PREP_RE.split(rest)
    if len(segments) <= 1:
        return rest.strip(), None

    main_parts = [segments[0].strip()]
    idx = 1
    while idx < len(segments):
        cur_words = re.sub(r"[^a-z0-9\s'-]", " ", _fold_diacritics(" ".join(main_parts).lower())).split()
        # Keep merging while main_parts has no actual noun (only modifiers/adjectives/colors/units)
        if not cur_words or all(w in OR_MODIFIER_WORDS or w in UNITS for w in cur_words):
            main_parts.append(segments[idx].strip())
            idx += 1
        else:
            break

    main_part = " ".join(p for p in main_parts if p).strip()
    prep_parts = [p.strip() for p in segments[idx:] if p.strip()]
    prep = ", ".join(prep_parts) if prep_parts else None
    return main_part, prep


def _combine_compound_qty(qty1: float | None, unit1: str | None, qty2: float | None, unit2: str | None) -> tuple[float | None, str | None]:
    if qty1 is None or qty2 is None:
        return qty1, unit1
    if unit1 == unit2:
        return qty1 + qty2, unit1
    if unit1 in VOL_TO_TSP and unit2 in VOL_TO_TSP:
        total_tsp = qty1 * VOL_TO_TSP[unit1] + qty2 * VOL_TO_TSP[unit2]
        return total_tsp / VOL_TO_TSP[unit1], unit1
    if unit1 in WT_TO_OZ and unit2 in WT_TO_OZ:
        total_oz = qty1 * WT_TO_OZ[unit1] + qty2 * WT_TO_OZ[unit2]
        return total_oz / WT_TO_OZ[unit1], unit1
    return qty1, unit1


def parse_ingredient(raw: str) -> ParsedIngredient:
    raw_clean = " ".join(str(raw).split())
    optional = "optional" in raw_clean.lower()

    work = raw_clean
    # Remove leading bullets/dashes
    work = re.sub(r"^[\-\*\u2022]+\s*", "", work)
    # Strip leading "Optional:" / "Optional -"
    work = re.sub(r"^optional\s*[:\-–—]\s*", "", work, flags=re.IGNORECASE)
    # Strip parenthetical conversions/notes like "(250g)" or "(I use...)"
    work_noparen = _strip_parens(work)

    # Handle leading "Juice of 1 lemon" / "Finely grated zest of 1/2 orange"
    citrus_prep = None
    m_citrus = CITRUS_ZEST_JUICE_RE.match(work_noparen)
    if m_citrus:
        citrus_prep = m_citrus.group(0).strip()
        work_noparen = work_noparen[m_citrus.end():].strip()

    # Strip leading approximation words before a numeric quantity ("about 1 tbsp", "scant 1/2 cup")
    work_noparen = LEADING_APPROX_RE.sub("", work_noparen).strip()

    # Strip leading informal phrases when there is no numeric quantity at start
    if not QTY_RE.match(work_noparen):
        m_inf = INFORMAL_PREFIX_RE.match(work_noparen)
        if m_inf:
            work_noparen = work_noparen[m_inf.end():].strip()

    qty = None
    m = QTY_RE.match(work_noparen)
    if m:
        qty = _parse_num(m.group("qty"))
        after_qty = work_noparen[m.end():]
        # Allow hyphen or whitespace between qty and unit ("1 1/4-lb", "200g", "1-inch")
        if after_qty.startswith("-"):
            after_qty = after_qty[1:]
        elif after_qty and after_qty[0].isalpha():
            # Glued unit like "200g flour" or "0.25tsp salt"
            m_glued = re.match(r"^([a-zA-Z]+)\.?\s+(.*)$", after_qty)
            if m_glued and m_glued.group(1).lower() in UNITS:
                after_qty = f"{m_glued.group(1)} {m_glued.group(2)}"
            else:
                # Don't accidentally split a hyphenless word if it wasn't a unit
                pass
        work_noparen = after_qty.strip()

    unit = None
    # Check package-size + container unit first ("28-oz can of tomato puree")
    m_pkg = PKG_CONTAINER_RE.match(work_noparen)
    if m_pkg:
        c_tok = m_pkg.group("container").lower()
        unit = UNIT_CANON.get(c_tok, c_tok)
        work_noparen = work_noparen[m_pkg.end():].strip()
        if work_noparen.lower().startswith("of "):
            work_noparen = work_noparen[3:].strip()
    else:
        tokens = work_noparen.split()
        if tokens:
            t0 = tokens[0].rstrip(".").lower()
            if t0 in UNITS:
                unit = UNIT_CANON.get(t0, t0)
                tokens = tokens[1:]
            elif len(tokens) >= 2 and t0 in PRE_UNIT_MODIFIERS:
                t1 = tokens[1].rstrip(".").lower()
                if t1 in UNITS:
                    unit = UNIT_CANON.get(t1, t1)
                    tokens = tokens[2:]
                elif len(tokens) >= 3 and t1 in PRE_UNIT_MODIFIERS:
                    t2 = tokens[2].rstrip(".").lower()
                    if t2 in UNITS:
                        unit = UNIT_CANON.get(t2, t2)
                        tokens = tokens[3:]
            if unit and tokens and tokens[0].lower() == "of":
                tokens = tokens[1:]
        work_noparen = " ".join(tokens).strip()

    # Strip duplicate slash/range alternative units right after parsed qty+unit ("/ 12 oz", "–11 oz / 8 - 10 oz")
    if qty is not None and unit is not None:
        work_noparen = DUAL_MEASURE_RE.sub("", work_noparen).strip()

    # Check compound second quantity ("1 tbsp plus 1 tsp finely chopped ginger")
    if qty is not None and unit is not None:
        m_comp = COMPOUND_QTY_RE.match(work_noparen)
        if m_comp:
            u2_raw = m_comp.group("unit2").lower()
            if u2_raw in UNITS:
                qty2 = _parse_num(m_comp.group("qty2"))
                unit2 = UNIT_CANON.get(u2_raw, u2_raw)
                qty, unit = _combine_compound_qty(qty, unit, qty2, unit2)
                work_noparen = work_noparen[m_comp.end():].strip()
                if work_noparen.lower().startswith("of "):
                    work_noparen = work_noparen[3:].strip()

    main_part, prep = _split_main_and_prep(work_noparen)
    if citrus_prep:
        prep = f"{citrus_prep}, {prep}" if prep else citrus_prep

    canonical, post_unit = canonicalize_name(main_part, _return_post_unit=True)
    if unit is None and post_unit is not None:
        unit = post_unit
    # Unify celery stick/rib -> stalk so '1 stick celery' and '1 celery stick' sum together
    if canonical == "celery" and unit in ("stick", "rib"):
        unit = "stalk"

    return ParsedIngredient(
        raw_text=raw_clean,
        canonical=canonical,
        quantity=qty,
        unit=unit,
        prep=prep,
        optional=optional,
    )


def is_staple_name(canonical: str) -> bool:
    return canonical in STAPLES
