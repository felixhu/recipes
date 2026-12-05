"""Deterministic US measurement, temperature, fraction, and culinary term normalizer.

Rules:
- Temperatures: C, C fan (+20C offset), and Gas Mark -> US °F (rounded to kitchen temps).
- Baking/pastry recipes: keep grams in parens alongside US volume/weight, e.g. '1 cup (120 g)'.
- Savory recipes: convert metric g/kg/ml/l/cm/mm to clean US kitchen units and fractions.
- UK/AU culinary terms -> US equivalents (preserving coriander seed/ground coriander vs fresh cilantro).
- Unicode fractions -> clean ASCII fractions ('1 1/2', '3/4').
"""
from __future__ import annotations

import math
import re

UNICODE_FRAC_MAP = {
    "¼": "1/4", "½": "1/2", "¾": "3/4",
    "⅓": "1/3", "⅔": "2/3",
    "⅕": "1/5", "⅖": "2/5", "⅗": "3/5", "⅘": "4/5",
    "⅙": "1/6", "⅚": "5/6",
    "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8",
}

GAS_MARK_F = {
    "1/4": 225, "1/2": 250, "1": 275, "2": 300, "3": 325,
    "4": 350, "5": 375, "6": 400, "7": 425, "8": 450, "9": 475, "10": 500,
}

BAKING_TITLE_RE = re.compile(
    r"\b(?:cakes?|cupcakes?|tarts?|tartlets?|pies?|galettes?|crostatas?|cookies?|biscuits?|scones?|muffins?|"
    r"brownies?|blondies?|breads?|brioches?|focaccias?|loaves?|loaf|rolls?|buns?|doughs?|pastr(?:y|ies)|pâte|pate|"
    r"puff pastry|shortbreads?|biscotti|macarons?|meringues?|souffl[eé]s?|clafoutis|flans?|"
    r"custards?|cr[eè]mes?|cr[eè]ma|puddings?|pancakes?|waffles?|cr[eê]pes?|doughnuts?|donuts?|"
    r"cobblers?|crisps?|crumbles?|strudels?|profiteroles?|choux|eclairs?|frostings?|icings?|ganaches?|"
    r"curds?|ice creams?|sorbets?|sherbets?|gelatos?|semifreddos?|parfaits?|panforte|flaugnarde|"
    r"cheesecakes?|tortes?|babkas?|challah|sourdough|baguettes?|ciabattas?|naan|flatbreads?|pitas?)\b",
    re.I,
)

# Approximate grams per US cup for common baking ingredients (used when metric-only baking weight -> cup + (g))
GRAMS_PER_CUP = [
    (re.compile(r"\b(?:all-purpose|plain|bread|cake|pastry|whole[- ]?wheat|self[- ]?rising|rye|spelt|semolina|00)\s+flour\b|\bflour\b", re.I), 120.0),
    (re.compile(r"\b(?:powdered|icing|confectioners'?)\s+sugar\b", re.I), 120.0),
    (re.compile(r"\b(?:brown|muscovado|demerara)\s+sugar\b", re.I), 215.0),
    (re.compile(r"\b(?:caster|superfine|granulated|white)?\s*sugar\b", re.I), 200.0),
    (re.compile(r"\b(?:unsalted\s+|salted\s+)?butter\b", re.I), 227.0),
    (re.compile(r"\b(?:cocoa\s+powder|cocoa)\b", re.I), 85.0),
    (re.compile(r"\b(?:almond\s+(?:flour|meal)|ground\s+almonds?)\b", re.I), 96.0),
    (re.compile(r"\b(?:rolled\s+oats|oats)\b", re.I), 90.0),
    (re.compile(r"\b(?:cornmeal|polenta)\b", re.I), 150.0),
    (re.compile(r"\b(?:cornstarch|cornflour)\b", re.I), 128.0),
    (re.compile(r"\b(?:honey|maple\s+syrup|molasses|golden\s+syrup)\b", re.I), 340.0),
    (re.compile(r"\b(?:milk|buttermilk|cream|water|yogurt)\b", re.I), 240.0),
    (re.compile(r"\b(?:oil|olive\s+oil)\b", re.I), 218.0),
]

KITCHEN_FRACS = [
    (0.0, ""),
    (0.125, "1/8"),
    (0.25, "1/4"),
    (1 / 3, "1/3"),
    (0.5, "1/2"),
    (2 / 3, "2/3"),
    (0.75, "3/4"),
    (1.0, "1"),
]


def format_kitchen_number(val: float, allow_eighths: bool = False) -> str:
    """Round a positive number to a clean kitchen fraction string."""
    if val <= 0:
        return "0"
    if val >= 10:
        return str(int(round(val)))
    whole = int(math.floor(val))
    rem = val - whole
    fracs = KITCHEN_FRACS if allow_eighths else [f for f in KITCHEN_FRACS if f[1] != "1/8"]
    best_f, best_str = min(fracs, key=lambda x: abs(x[0] - rem))
    if best_str == "1":
        whole += 1
        best_str = ""
    if whole == 0:
        return best_str or ("1/8" if allow_eighths else "1/4")
    return f"{whole} {best_str}".strip()


def normalize_fractions(text: str) -> str:
    """Convert Unicode fractions to clean ASCII fractions with spacing."""
    # Digit directly followed by unicode fraction: 1½ -> 1 1/2
    def _rep_attached(m):
        return f"{m.group(1)} {UNICODE_FRAC_MAP[m.group(2)]}"

    text = re.sub(r"(\d)\s*([¼½¾⅓⅔⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])", _rep_attached, text)
    for uf, af in UNICODE_FRAC_MAP.items():
        text = text.replace(uf, af)
    return text


def c_to_f(c: float, is_fan: bool = False) -> int:
    if is_fan:
        c += 20.0
    f = c * 9.0 / 5.0 + 32.0
    if c >= 100:
        # Standard US oven temps are multiples of 25°F (or 325/350/375/400/425/450/475/500)
        return int(round(f / 25.0) * 25)
    return int(round(f / 5.0) * 5)


def normalize_temperatures(text: str) -> str:
    """Convert Celsius, Celsius fan, and Gas Mark temperatures to US °F."""
    # 1. Dual F + C already present: '350°F (180°C)' or '350°F/180°C' -> '350°F'
    text = re.sub(
        r"(\d{2,3})\s*°?\s*F\s*(?:\(\s*\d{2,3}\s*°?\s*C(?:\s*fan)?(?:\s*/\s*gas(?:\s*mark)?\s*[\d/]+)?\s*\)|/\s*\d{2,3}\s*°?\s*C(?:\s*fan)?(?:\s*/\s*gas(?:\s*mark)?\s*[\d/]+)?)",
        r"\1°F",
        text,
        flags=re.I,
    )
    # 2. Dual C + F: '180°C/350°F/Gas 4' or '180°C (350°F)' or '180°C/160°C fan/gas 4'
    text = re.sub(
        r"\d{2,3}\s*°?\s*C(?:\s*fan)?\s*(?:/\s*\d{2,3}\s*°?\s*C(?:\s*fan)?\s*)?(?:\(\s*(\d{2,3})\s*°?\s*F\s*\)|/\s*(\d{2,3})\s*°?\s*F)(?:\s*/\s*gas(?:\s*mark)?\s*[\d/]+)?",
        lambda m: f"{m.group(1) or m.group(2)}°F",
        text,
        flags=re.I,
    )
    # 3. UK combo: '180°C/160°C fan/gas mark 4' or '200C / fan 180C / gas 6' -> use primary non-fan C
    def _uk_combo(m):
        c1 = float(m.group(1))
        is_fan1 = bool(m.group(2))
        return f"{c_to_f(c1, is_fan=is_fan1)}°F"

    text = re.sub(
        r"(\d{2,3})\s*°?\s*C(\s*fan)?\s*(?:/\s*(?:fan\s*)?\d{2,3}\s*°?\s*C(?:\s*fan)?)+(?:\s*/\s*gas(?:\s*mark)?\s*[\d/]+)?",
        _uk_combo,
        text,
        flags=re.I,
    )
    # 4. C + Gas Mark combo: '180°C / gas mark 4' or '180°C (gas 4)'
    text = re.sub(
        r"(\d{2,3})\s*°?\s*C(\s*fan)?\s*(?:/\s*gas(?:\s*mark)?\s*[\d/]+|\(\s*gas(?:\s*mark)?\s*[\d/]+\s*\))",
        lambda m: f"{c_to_f(float(m.group(1)), bool(m.group(2)))}°F",
        text,
        flags=re.I,
    )
    # 5. Range in C: '180–200°C' or '180-200°C' or '180 to 200°C'
    def _c_range(m):
        f1 = c_to_f(float(m.group(1)), bool(m.group(3)))
        f2 = c_to_f(float(m.group(2)), bool(m.group(3)))
        return f"{f1}–{f2}°F"

    text = re.sub(
        r"(\d{2,3})\s*(?:[-–]|to)\s*(\d{2,3})\s*°\s*C(\s*fan)?\b",
        _c_range,
        text,
        flags=re.I,
    )
    # 6. Single C temp: '180°C', '160°C fan', 'fan 160°C', '180 C' (require ° or fan or 3 digits+C to avoid false positives)
    text = re.sub(
        r"\bfan\s+(\d{2,3})\s*°?\s*C\b",
        lambda m: f"{c_to_f(float(m.group(1)), True)}°F",
        text,
        flags=re.I,
    )
    text = re.sub(
        r"(\d{2,3})\s*°\s*C(\s*fan)?\b",
        lambda m: f"{c_to_f(float(m.group(1)), bool(m.group(2)))}°F",
        text,
        flags=re.I,
    )
    text = re.sub(
        r"\b(1[0-9]{2}|2[0-9]{2})C(\s*fan)?\b",
        lambda m: f"{c_to_f(float(m.group(1)), bool(m.group(2)))}°F",
        text,
    )
    # 7. Standalone Gas Mark: 'gas mark 4' / 'Gas 6'
    def _gas(m):
        k = m.group(1)
        return f"{GAS_MARK_F[k]}°F" if k in GAS_MARK_F else m.group(0)

    text = re.sub(r"\bgas(?:\s+mark)?\s+(1/4|1/2|10|[1-9])\b", _gas, text, flags=re.I)
    # Normalize spacing on °F: '350 °F' -> '350°F', ensure space before following word
    text = re.sub(r"(\d{2,3})\s*°\s*F\b", r"\1°F", text)
    text = re.sub(r"(\d°F)([A-Za-z])", r"\1 \2", text)
    return text


def _preserve_case(orig: str, repl: str) -> str:
    if orig.isupper():
        return repl.upper()
    if orig and orig[0].isupper():
        return repl[0].upper() + repl[1:]
    return repl


# UK/AU -> US culinary terminology rules (order matters: longer phrases first)
TERM_RULES = [
    (re.compile(r"\bstrong white bread flour\b", re.I), "bread flour"),
    (re.compile(r"\bstrong bread flour\b", re.I), "bread flour"),
    (re.compile(r"\bstrong white flour\b", re.I), "bread flour"),
    (re.compile(r"\bself[- ]raising flour\b", re.I), "self-rising flour"),
    (re.compile(r"\bplain flour\b", re.I), "all-purpose flour"),
    (re.compile(r"\bcornflour\b", re.I), "cornstarch"),
    (re.compile(r"\bcaster sugar\b", re.I), "superfine sugar"),
    (re.compile(r"\bicing sugar\b", re.I), "powdered sugar"),
    (re.compile(r"\bbicarbonate of soda\b", re.I), "baking soda"),
    (re.compile(r"\bbicarb\b", re.I), "baking soda"),
    (re.compile(r"\bdouble cream\b", re.I), "heavy cream"),
    (re.compile(r"\bsingle cream\b", re.I), "light cream"),
    (re.compile(r"\brapeseed oil\b", re.I), "canola oil"),
    (re.compile(r"\bgroundnut oil\b", re.I), "peanut oil"),
    (re.compile(r"\baubergines\b", re.I), "eggplants"),
    (re.compile(r"\baubergine\b", re.I), "eggplant"),
    (re.compile(r"\bcourgettes\b", re.I), "zucchini"),
    (re.compile(r"\bcourgette\b", re.I), "zucchini"),
    (re.compile(r"\bspring onions\b", re.I), "scallions"),
    (re.compile(r"\bspring onion\b", re.I), "scallion"),
    (re.compile(r"\bwild rocket\b", re.I), "arugula"),
    (re.compile(r"\brocket leaves\b", re.I), "arugula"),
    (re.compile(r"\bbroad beans\b", re.I), "fava beans"),
    (re.compile(r"\bbroad bean\b", re.I), "fava bean"),
    (re.compile(r"\bfrench beans\b", re.I), "green beans"),
    (re.compile(r"\brunner beans\b", re.I), "green beans"),
    (re.compile(r"\bmangetout\b", re.I), "snow peas"),
    (re.compile(r"\bcapsicums\b", re.I), "bell peppers"),
    (re.compile(r"\bcapsicum\b", re.I), "bell pepper"),
    (re.compile(r"\b(?:king |tiger )?prawns\b", re.I), "shrimp"),
    (re.compile(r"\b(?:king |tiger )?prawn\b", re.I), "shrimp"),
    (re.compile(r"\bbeef mince\b|\bminced beef\b", re.I), "ground beef"),
    (re.compile(r"\blamb mince\b|\bminced lamb\b", re.I), "ground lamb"),
    (re.compile(r"\bpork mince\b|\bminced pork\b", re.I), "ground pork"),
    (re.compile(r"\bchicken mince\b|\bminced chicken\b", re.I), "ground chicken"),
    (re.compile(r"\bturkey mince\b|\bminced turkey\b", re.I), "ground turkey"),
    (re.compile(r"\btinned tomatoes\b", re.I), "canned tomatoes"),
    (re.compile(r"\btinned tomato\b", re.I), "canned tomato"),
    (re.compile(r"\btomato passata\b|\bpassata\b", re.I), "tomato puree"),
    (re.compile(r"\bchilli flakes\b|\bdried chilli flakes\b", re.I), "red pepper flakes"),
    (re.compile(r"\bchillies\b", re.I), "chiles"),
    (re.compile(r"\bchilli\b", re.I), "chile"),
    (re.compile(r"\byoghurt\b", re.I), "yogurt"),
    # Equipment / UK verbs
    (re.compile(r"\bcling ?film\b", re.I), "plastic wrap"),
    (re.compile(r"\bgreaseproof paper\b", re.I), "parchment paper"),
    (re.compile(r"\bbaking parchment\b", re.I), "parchment paper"),
    (re.compile(r"\bon the hob\b", re.I), "on the stovetop"),
    (re.compile(r"\bover the hob\b", re.I), "over the stovetop"),
    (re.compile(r"\bunder (?:a |the )?(hot |preheated )?grill\b", re.I), r"under the \1broiler"),
    (re.compile(r"\bpreheat the grill\b", re.I), "preheat the broiler"),
    (re.compile(r"\bheat the grill\b", re.I), "heat the broiler"),
]

# Fresh coriander -> cilantro (NEVER touch coriander seeds, ground coriander, toasted coriander, coriander powder)
CORIANDER_FRESH_RE = re.compile(
    r"(?<!ground\s)(?<!toasted\s)(?<!crushed\s)(?<!dried\s)(?<!whole\s)"
    r"\b(coriander)(?!\s+(?:seeds?|powder|berries|corns?))\b",
    re.I,
)

# Standalone rocket in salad/herb context (avoid 'rocket stove')
ROCKET_RE = re.compile(r"\b(rocket)\b(?!\s+(?:stove|oven|fuel))", re.I)


def normalize_us_terms(text: str, keep_coriander_spice: bool = False) -> str:
    for rx, repl in TERM_RULES:
        if r"\1" in repl:
            text = rx.sub(repl, text)
        else:
            text = rx.sub(lambda m, r=repl: _preserve_case(m.group(0), r), text)
    # Coriander leaves / fresh coriander -> cilantro
    text = re.sub(
        r"\b(coriander)\s+(?:leaves|leaf|sprigs|stems)\b",
        lambda m: _preserve_case(m.group(1), "cilantro") + m.group(0)[len(m.group(1)):],
        text,
        flags=re.I,
    )
    if not keep_coriander_spice:
        text = CORIANDER_FRESH_RE.sub(lambda m: _preserve_case(m.group(1), "cilantro"), text)
    text = ROCKET_RE.sub(lambda m: _preserve_case(m.group(1), "arugula"), text)
    return text


def ml_to_us(ml: float) -> str:
    if ml < 14:
        tsp = ml / 4.92892
        q = format_kitchen_number(tsp, allow_eighths=True)
        return f"{q} tsp"
    if ml < 55:
        tbsp = ml / 14.7868
        q = format_kitchen_number(tbsp, allow_eighths=False)
        return f"{q} tbsp"
    if ml >= 940 and abs(ml - 1000) <= 60:
        return "4 cups"
    cups = ml / 236.588
    q = format_kitchen_number(cups, allow_eighths=False)
    unit = "cup" if q in ("1/4", "1/3", "1/2", "2/3", "3/4", "1") else "cups"
    return f"{q} {unit}"


def grams_to_us_savory(g: float, line_context: str = "") -> str:
    # Butter in small amounts is much nicer as tbsp/sticks
    if re.search(r"\bbutter\b", line_context, re.I) and g <= 250:
        tbsp = g / 14.175
        if tbsp >= 7.5 and abs(tbsp - 8) <= 0.6:
            return "1/2 cup (1 stick)"
        if tbsp >= 15 and abs(tbsp - 16) <= 1.2:
            return "1 cup (2 sticks)"
        q = format_kitchen_number(tbsp, allow_eighths=False)
        return f"{q} tbsp"
    if g >= 400:
        lb = g / 453.592
        q = format_kitchen_number(lb, allow_eighths=False)
        return f"{q} lb"
    oz = g / 28.3495
    if oz < 0.4:
        # tiny spice/yeast/salt gram amount: keep tsp approx or oz
        return f"{int(round(g))} g"
    q = format_kitchen_number(oz, allow_eighths=False)
    return f"{q} oz"


def grams_to_us_baking(g: float, line_context: str = "") -> str:
    g_label = f"{int(round(g))} g" if abs(g - round(g)) < 0.05 else f"{g:g} g"
    for rx, g_per_cup in GRAMS_PER_CUP:
        if rx.search(line_context):
            cups = g / g_per_cup
            if cups < 0.2:
                tbsp = cups * 16.0
                if tbsp < 0.75:
                    tsp = tbsp * 3.0
                    return f"{format_kitchen_number(tsp, allow_eighths=True)} tsp ({g_label})"
                return f"{format_kitchen_number(tbsp)} tbsp ({g_label})"
            q = format_kitchen_number(cups)
            unit = "cup" if q in ("1/4", "1/3", "1/2", "2/3", "3/4", "1") else "cups"
            return f"{q} {unit} ({g_label})"
    # Other baking solids (chocolate, nuts, berries): oz/lb + (g)
    if g >= 400:
        q = format_kitchen_number(g / 453.592)
        return f"{q} lb ({g_label})"
    oz = g / 28.3495
    if oz < 0.4:
        return g_label
    q = format_kitchen_number(oz)
    return f"{q} oz ({g_label})"


def cm_to_inch(cm: float) -> str:
    inches = cm / 2.54
    q = format_kitchen_number(inches, allow_eighths=True)
    return f"{q}-inch"


def normalize_lengths(text: str) -> str:
    # Collapse dual US+metric lengths: '12-inch (30-cm)' or '9-by-13-inch (23-by-33-cm)' -> keep US
    text = re.sub(
        r"\s*\(\s*\d+(?:\.\d+)?(?:\s*(?:[-–x×]|by|to)\s*\d+(?:\.\d+)?)?\s*[-]?(?:cm|mm)\s*\)",
        "",
        text,
        flags=re.I,
    )
    # Metric length ranges: '2–3cm' / '2-3 cm'
    text = re.sub(
        r"\b(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*cm\b",
        lambda m: f"{format_kitchen_number(float(m.group(1))/2.54, True)}–{format_kitchen_number(float(m.group(2))/2.54, True)} inches",
        text,
        flags=re.I,
    )
    # Single cm: '20cm' or '20 cm' or '2.5cm' (round pan sizes >=10cm to nearest half/whole inch)
    def _rep_cm(m):
        cm = float(m.group(1))
        inches = cm / 2.54
        if cm <= 3.0:
            return f"{format_kitchen_number(inches, True)} inch"
        if cm >= 10.0:
            rounded = round(inches * 2) / 2
            q = str(int(rounded)) if rounded == int(rounded) else f"{int(rounded)} 1/2"
            return f"{q}-inch"
        return f"{format_kitchen_number(inches, False)}-inch"

    text = re.sub(r"\b(\d+(?:\.\d+)?)\s*[-]?\s*cm\b", _rep_cm, text, flags=re.I)
    # Fix 'a 8-inch' / 'a 11-inch' -> 'an 8-inch' / 'an 11-inch'
    text = re.sub(r"\b([aA])\s+((?:8|11|18)(?:\s+1/2)?-inch)\b", lambda m: ("An " if m.group(1) == "A" else "an ") + m.group(2), text)
    # mm: '5mm' / '3 mm'
    text = re.sub(
        r"\b(\d+(?:\.\d+)?)\s*[-]?\s*mm\b",
        lambda m: f"{format_kitchen_number(float(m.group(1))/25.4, True)}-inch",
        text,
        flags=re.I,
    )
    return text


def is_baking_recipe(title: str = "", category: str | None = None, tags: list[str] | None = None) -> bool:
    if category and category.lower() in ("dessert", "bread", "baking", "pastry"):
        return True
    if tags and any(t.lower() in ("dessert", "bread", "baking", "pastry", "cake", "cookies", "pies") for t in tags):
        return True
    return bool(BAKING_TITLE_RE.search(title or ""))


def normalize_ingredient_line(line: str, baking: bool = False, keep_coriander_spice: bool = False) -> str:
    """Normalize one ingredient line to US units (preserving dual grams for baking)."""
    s = normalize_fractions(line.strip())
    s = normalize_temperatures(s)
    s = normalize_us_terms(s, keep_coriander_spice=keep_coriander_spice)
    s = normalize_lengths(s)

    # Collapse dual US + metric liquid parens: '2 cups (480 ml)' or '(1.6 to 2.5 l)' -> keep US
    s = re.sub(
        r"\s*\(\s*(?:about\s+)?\d+(?:\.\d+)?(?:\s*(?:[-–]|to)\s*\d+(?:\.\d+)?)?\s*(?:ml|mls|l|liters?|litres?)\s*\)",
        "",
        s,
        flags=re.I,
    )
    # For savory recipes, collapse redundant metric weight parens when US qty precedes: '1 lb (450 g)' -> '1 lb'
    if not baking:
        s = re.sub(
            r"(\b(?:cup|cups|tbsp|tsp|tablespoons?|teaspoons?|oz|ounces?|lb|lbs|pounds?)\b)\s*\(\s*(?:about\s+)?\d+(?:\.\d+)?(?:\s*(?:[-–]|to)\s*\d+(?:\.\d+)?)?\s*(?:g|grams?|kg)\s*\)",
            r"\1",
            s,
            flags=re.I,
        )

    # Metric-only leading/inline volumes: '250ml', '1.5 litres', '500 ml'
    def _rep_ml(m):
        val = float(m.group(1))
        unit = m.group(2).lower()
        if unit.startswith("l"):
            val *= 1000.0
        elif unit == "dl":
            val *= 100.0
        return ml_to_us(val)

    # Range in ml/l: '200-250ml'
    s = re.sub(
        r"\b(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*(ml|mls|dl|l|liters?|litres?)\b",
        lambda m: f"{ml_to_us(float(m.group(1))*(1000 if m.group(3).lower().startswith('l') else 1))}–{ml_to_us(float(m.group(2))*(1000 if m.group(3).lower().startswith('l') else 1))}",
        s,
        flags=re.I,
    )
    s = re.sub(
        r"\b(\d+(?:\.\d+)?)\s*(ml|mls|dl|liters?|litres?)\b",
        _rep_ml,
        s,
        flags=re.I,
    )
    # Standalone '1 l ' or '1.5 l ' (lowercase l followed by space)
    s = re.sub(r"\b(\d+(?:\.\d+)?)\s*l(?=\s|$|,|\))", lambda m: ml_to_us(float(m.group(1)) * 1000.0), s)

    # Normalize UK canned/tinned sizes first: '1 x 400g tin of...' / '2 400g tins' -> '1 (14-oz) can' / '2 (14-oz) cans'
    def _rep_tin(m):
        cnt = m.group(1) or ""
        g = float(m.group(2))
        oz = int(round(g / 28.3495))
        noun = "cans" if m.group(3).lower().endswith("s") else "can"
        prefix = f"{cnt.strip()} " if cnt.strip() else ""
        return f"{prefix}({oz}-oz) {noun}"

    s = re.sub(
        r"\b(?:(\d+)\s*(?:x\s*)?)?(\d{2,4})\s*g\s*(tins?|cans?)\b",
        _rep_tin,
        s,
        flags=re.I,
    )

    # Metric-only weights: only convert if NOT already inside '(... g/grams)' parens!
    # Check if the line already has a parenthetical gram/kg weight alongside US measurements
    def _in_parens(text: str, pos: int) -> bool:
        depth = 0
        for ch in text[:pos]:
            if ch == "(":
                depth += 1
            elif ch == ")" and depth > 0:
                depth -= 1
        return depth > 0

    has_dual_gram = bool(re.search(r"\([^()]*\b\d+(?:\.\d+)?\s*(?:g|gm|gms|grams?|kg|kgs)\b[^()]*\)", s, re.I))
    if not has_dual_gram:
        def _rep_g_range(m):
            if _in_parens(s, m.start()):
                return m.group(0)
            mult = 1000.0 if m.group(3).lower().startswith("kg") else 1.0
            v1, v2 = float(m.group(1)) * mult, float(m.group(2)) * mult
            if baking:
                g1 = int(round(v1)) if abs(v1 - round(v1)) < 0.05 else f"{v1:g}"
                g2 = int(round(v2)) if abs(v2 - round(v2)) < 0.05 else f"{v2:g}"
                u1 = grams_to_us_baking(v1, s).split(" (")[0]
                u2 = grams_to_us_baking(v2, s).split(" (")[0]
                return f"{u1}–{u2} ({g1}–{g2} g)"
            return f"{grams_to_us_savory(v1, s)}–{grams_to_us_savory(v2, s)}"

        s = re.sub(
            r"\b(\d+(?:\.\d+)?)\s*[-–]\s*(\d+(?:\.\d+)?)\s*(kg|kgs|kilograms?|g|gm|gms|grams?)\b",
            _rep_g_range,
            s,
            flags=re.I,
        )

        # Re-check after range conversion so we never double-convert newly created '(... g)'
        has_dual_gram_after = bool(re.search(r"\([^()]*\b\d+(?:\.\d+)?\s*g\b[^()]*\)", s, re.I))
        if not has_dual_gram_after:
            def _rep_g(m):
                if _in_parens(s, m.start()):
                    return m.group(0)
                mult = 1000.0 if m.group(2).lower().startswith("kg") else 1.0
                v = float(m.group(1)) * mult
                return grams_to_us_baking(v, s) if baking else grams_to_us_savory(v, s)

            s = re.sub(
                r"\b(\d+(?:\.\d+)?)\s*(kg|kgs|kilograms?|g|gm|gms|grams?)\b",
                _rep_g,
                s,
                flags=re.I,
            )

    # Normalize verbose US unit words at start of ingredient lines -> compact standard forms
    s = re.sub(r"\btablespoons?\b", "tbsp", s, flags=re.I)
    s = re.sub(r"\bteaspoons?\b", "tsp", s, flags=re.I)
    s = re.sub(r"\bounces?\b", "oz", s, flags=re.I)
    s = re.sub(r"\bpounds?\b", "lb", s, flags=re.I)
    s = re.sub(r"\s{2,}", " ", s).strip()
    return s


def normalize_instruction_text(text: str, baking: bool = False, keep_coriander_spice: bool = False) -> str:
    """Normalize temperatures, metric lengths/volumes/weights, fractions, and UK terms in instruction prose."""
    s = normalize_fractions(text.strip())
    s = normalize_temperatures(s)
    s = normalize_us_terms(s, keep_coriander_spice=keep_coriander_spice)
    s = normalize_lengths(s)

    # Collapse dual metric parens in prose: '2 cups (480 ml)' -> '2 cups'
    s = re.sub(
        r"\s*\(\s*(?:about\s+)?\d+(?:\.\d+)?(?:\s*(?:[-–]|to)\s*\d+(?:\.\d+)?)?\s*(?:ml|mls|l|liters?|litres?)\s*\)",
        "",
        s,
        flags=re.I,
    )
    if not baking:
        s = re.sub(
            r"(\b(?:cup|cups|tbsp|tsp|tablespoons?|teaspoons?|oz|ounces?|lb|lbs|pounds?)\b)\s*\(\s*\d+(?:\.\d+)?\s*(?:g|grams?|kg)\s*\)",
            r"\1",
            s,
            flags=re.I,
        )
    # Convert standalone metric liquids in prose
    s = re.sub(
        r"\b(\d+(?:\.\d+)?)\s*(ml|mls|liters?|litres?)\b",
        lambda m: ml_to_us(float(m.group(1)) * (1000.0 if m.group(2).lower().startswith("l") else 1.0)),
        s,
        flags=re.I,
    )
    # Convert standalone metric weights in prose (skip inside parens like '(120 g)', use local 40-char window)
    def _prose_g(m):
        mult = 1000.0 if m.group(2).lower().startswith("kg") else 1.0
        v = float(m.group(1)) * mult
        local_ctx = s[max(0, m.start() - 20) : min(len(s), m.end() + 40)]
        return grams_to_us_baking(v, local_ctx) if baking else grams_to_us_savory(v, local_ctx)

    s = re.sub(
        r"(?<!\()\b(\d+(?:\.\d+)?)\s*(kg|kgs|kilograms?|grams?)\b(?!\))",
        _prose_g,
        s,
        flags=re.I,
    )
    s = re.sub(r"(?<!\()\b(\d+(?:\.\d+)?)\s*(g)\b(?!\))", _prose_g, s)
    s = re.sub(r"\s{2,}", " ", s).strip()
    return s
