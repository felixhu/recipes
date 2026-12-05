#!/usr/bin/env python3
"""Two-phase database ingredient normalization pass:
  Phase 1: Re-parse recipe_ingredients (quantity, unit, prep, optional, canonical)
           from raw_text using improved deterministic tools/ingredient_norm.py.
  Phase 2: Batched LLM canonicalization pass over remaining distinct canonical
           ingredient names via OpenRouter, saving tools/ingredient_aliases.json
           so future ingests inherit the mapping.
  Apply:   Atomically updates recipe_ingredients, merges duplicate ingredients
           (preserving preferred_brand/notes/is_staple/aisle), remaps
           ingredient_recipes & shopping_checks, and removes orphaned ingredients.

Usage:
  # Dry-run Phase 1 only (free, ~2s)
  tools/.venv/bin/python tools/normalize_db_ingredients.py --phase reparse --dry-run

  # Dry-run Phase 1 + Phase 2 LLM pass (writes tools/ingredient_aliases.candidate.json for inspection)
  tools/.venv/bin/python tools/normalize_db_ingredients.py --dry-run

  # Apply both phases using saved alias map (or generating it if missing)
  tools/.venv/bin/python tools/normalize_db_ingredients.py --apply
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
import concurrent.futures
import json
import os
from pathlib import Path
import re
import sys
import time
import urllib.request

import psycopg

TOOLS_DIR = Path(__file__).resolve().parent
PROJECT_DIR = TOOLS_DIR.parent
sys.path.insert(0, str(TOOLS_DIR))

import ingredient_norm as inorm

ALIASES_PATH = TOOLS_DIR / "ingredient_aliases.json"
CANDIDATE_ALIASES_PATH = TOOLS_DIR / "ingredient_aliases.candidate.json"

# Guardrails: never let the LLM collapse distinct grocery forms into these base names
PROTECTED_DISTINCTIONS = [
    # (pattern in source, forbidden target)
    (r"\bpowder\b", {"garlic", "onion", "ginger", "chile", "chili", "mustard", "cocoa", "curry", "celery"}),
    (r"\bseed\b|\bseeds\b", {"coriander", "cilantro", "fennel", "celery", "mustard", "caraway", "poppy", "sesame", "cumin", "cardamom", "anise", "dill"}),
    (r"\broot\b", {"celery"}),  # celery root (celeriac) != celery
    (r"\bpaste\b", {"tomato", "chile", "chili", "anchovy", "curry", "miso", "tamarind", "sesame", "almond", "vanilla"}),
    (r"\bsauce\b", {"tomato", "soy", "fish", "oyster", "apple", "cranberry", "worcestershire", "hot", "chile", "chili"}),
    (r"\boil\b", {"olive", "sesame", "peanut", "coconut", "truffle", "sunflower", "corn", "avocado", "walnut", "canola", "vegetable", "chili", "chile"}),
    (r"\bvinegar\b", {"red wine", "white wine", "wine", "apple", "cider", "rice", "sherry", "champagne", "malt", "balsamic"}),
    (r"\bjuice\b", {"apple", "orange", "pineapple", "cranberry", "pomegranate", "tomato", "grape", "clam"}),
    (r"\bdried\b", {"apricot", "cherry", "cranberry", "fig", "plum", "date", "mango", "apple", "pear", "peach", "tomato", "porcini", "shiitake", "mushroom", "thyme", "oregano", "basil", "rosemary", "sage", "mint", "tarragon", "dill", "chile", "chili", "bean", "chickpea", "lentil"}),
    (r"\bfrozen\b", {"pea", "corn", "spinach", "berry", "blueberry", "raspberry", "strawberry", "cherry", "mango", "edamame", "artichoke"}),
    (r"\bflour\b", {"almond", "rice", "corn", "chickpea", "rye", "buckwheat", "oat", "coconut", "spelt", "semolina", "chestnut"}),
    (r"\bmilk\b", {"coconut", "almond", "oat", "soy", "buttermilk"}),
    (r"\bbutter\b", {"peanut", "almond", "cashew", "apple", "cocoa", "pumpkin"}),
    (r"\bextract\b", {"vanilla", "almond", "lemon", "orange", "mint", "peppermint"}),
    (r"\bstock\b|\bbroth\b", {"chicken", "beef", "lamb", "pork", "veal", "duck", "fish", "vegetable", "mushroom"}),
    (r"\bflakes?\b", {"red pepper", "chili", "chile", "coconut", "oat", "potato"}),
    (r"\bground\b", {"beef", "pork", "lamb", "turkey", "chicken", "veal"}),  # don't merge ground beef -> beef
    (r"\bshort rib\b", {"beef", "pork", "celery"}),
    (r"\bchuck\b", {"beef"}),
    (r"\bbrisket\b", {"beef"}),
    (r"\btenderloin\b", {"beef", "pork"}),
    (r"\bthigh\b|\bbreast\b|\bwing\b|\bdrumstick\b", {"chicken", "turkey", "duck"}),
    (r"\bsun[- ]dried\b", {"tomato"}),
    (r"\bcanned\b", {"tomato"}),
    (r"\bcherry\b|\bgrape\b", {"tomato"}),
    (r"\bsweet\b", {"potato"}),
    (r"\bred onion\b", {"onion"}),
    (r"\bshallot\b", {"onion"}),
    (r"\bscallion\b", {"onion"}),
    (r"\begg yolk\b|\begg white\b", {"egg"}),
    (r"\bparmesan rind\b", {"parmesan"}),
    (r"\bbaby spinach\b", set()),  # allow merging baby spinach -> spinach or keeping
    (r"\bcream cheese\b", {"cream", "cheese", "heavy cream"}),
    (r"\bsour cream\b", {"cream", "heavy cream"}),
    (r"\bcr[eè]me fra[iî]che\b", {"cream", "heavy cream"}),
]

VALID_CANON_RE = re.compile(r"^[a-z0-9][a-z0-9 '\-&/]{0,48}[a-z0-9]$")


def load_env() -> None:
    env_path = PROJECT_DIR / ".env.local"
    if env_path.exists():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.strip().startswith("#"):
                k, v = line.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def extract_json(text: str) -> dict:
    t = text.strip()
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", t, re.I)
    if m:
        t = m.group(1).strip()
    start = t.find("{")
    end = t.rfind("}")
    if start >= 0 and end > start:
        t = t[start : end + 1]
    return json.loads(t)


def is_safe_mapping(src: str, dst: str) -> bool:
    if not dst or src == dst:
        return False
    dst = re.sub(r"\s+", " ", dst.lower().strip())
    if not VALID_CANON_RE.match(dst):
        return False
    if len(dst) > 50 or len(dst) < 2:
        return False
    # Never map a normal ingredient into a single generic adjective or unit
    if dst in inorm.LEADING_ADJECTIVES or dst in inorm.UNITS:
        return False
    for pat, forbidden in PROTECTED_DISTINCTIONS:
        if forbidden and re.search(pat, src) and dst in forbidden:
            return False
    return True


def llm_canonicalize_batch(
    batch: list[tuple[str, int]],
    anchors: list[str],
    api_key: str,
    model: str,
) -> dict[str, str]:
    """Send one sorted batch of (name, count) to OpenRouter and return {old_name: new_name} changes."""
    anchor_str = ", ".join(anchors)
    input_lines = [f"- {name} ({cnt})" for name, cnt in batch]

    sys_msg = (
        "You are normalizing a grocery-shopping ingredient dictionary for a home cooking app.\n"
        "For each input ingredient (with recipe usage count in parentheses), decide if it should be "
        "remapped to a cleaner, canonical, singular, lowercase US grocery name.\n\n"
        "RULES:\n"
        "1. ONLY output entries that CHANGE. Omit entries that are already clean canonical grocery names.\n"
        "2. Prefer an existing anchor name from the anchor list below whenever it is genuinely the same grocery item.\n"
        "3. Strip leftover prep/cooking/size/quality/origin/brand modifiers, leftover quantities/units, "
        "and trailing phrases (e.g. 'garlic cloves peeled' -> 'garlic', 'plump garlic clove' -> 'garlic', "
        "'grass-fed beef chuck roast' -> 'beef chuck roast', 'diced red onion' -> 'red onion', "
        "'2 tbsp olive oil' -> 'olive oil', 'fresh flat-leaf parsley' -> 'parsley', "
        "'spanish sweet paprika' -> 'sweet paprika', 'italian plum tomato' -> 'plum tomato').\n"
        "4. Unify UK/US & spelling variants (e.g. 'courgette' -> 'zucchini', 'aubergine' -> 'eggplant', "
        "'caster sugar' -> 'sugar', 'plain flour' -> 'all-purpose flour', 'double cream' -> 'heavy cream', "
        "'yoghurt' -> 'yogurt', 'chilli' -> 'chile', 'breadcrumbs' -> 'bread crumbs', 'passata' -> 'tomato puree', "
        "'parmigiano' -> 'parmesan', 'bicarbonate of soda' -> 'baking soda', 'cornflour' -> 'cornstarch').\n"
        "5. Singularize plurals unless naturally plural ('oats', 'bread crumbs', 'red pepper flakes', 'pine nuts' -> 'pine nut' is fine either way, match anchors).\n"
        "6. DO NOT over-merge genuinely distinct grocery items you buy separately:\n"
        "   - Keep fresh vs dried distinct when aisle/form differs (e.g. 'dried apricot' != 'apricot', 'dried thyme' != 'thyme', 'dried porcini' != 'porcini').\n"
        "   - Keep spice/powder/seed/paste/oil/vinegar/stock forms distinct from fresh produce/meat "
        "('garlic powder' != 'garlic', 'celery root' != 'celery', 'coriander seed' != 'cilantro', 'tomato paste' != 'tomato', 'fennel seed' != 'fennel').\n"
        "   - Keep distinct cuts/varieties distinct ('chicken breast' != 'chicken thigh', 'beef chuck roast' != 'ground beef', "
        "'red onion' != 'onion', 'shallot' != 'onion', 'sweet potato' != 'potato', 'cherry tomato' != 'tomato', "
        "'canned tomato' != 'tomato', 'egg yolk' != 'egg', 'red wine' != 'white wine').\n"
        "7. If an input is unrecoverable non-ingredient recipe commentary (like 'same as for tagine...'), omit it.\n\n"
        f"PREFERRED ANCHOR CANONICAL NAMES:\n{anchor_str}\n\n"
        "Return ONLY valid JSON: {\"map\": {\"old_name\": \"canonical_name\", ...}} containing ONLY changed entries."
    )

    payload = json.dumps(
        {
            "model": model,
            "temperature": 0.0,
            "response_format": {"type": "json_object"},
            "messages": [
                {"role": "system", "content": sys_msg},
                {"role": "user", "content": "Normalize these ingredient names:\n" + "\n".join(input_lines)},
            ],
        }
    ).encode("utf-8")

    req = urllib.request.Request(
        "https://openrouter.ai/api/v1/chat/completions",
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "X-Title": "Cambridge Kitchen Ingredient Normalizer",
        },
        method="POST",
    )

    valid_inputs = {name for name, _ in batch}
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=120) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                content = data["choices"][0]["message"]["content"]
                parsed = extract_json(content)
                raw_map = parsed.get("map") or parsed.get("changes") or parsed
                if not isinstance(raw_map, dict):
                    return {}
                out = {}
                for k, v in raw_map.items():
                    if k not in valid_inputs or not isinstance(v, str):
                        continue
                    v_clean = re.sub(r"\s+", " ", v.lower().strip())
                    if is_safe_mapping(k, v_clean):
                        out[k] = v_clean
                return out
        except Exception as e:
            if attempt == 3:
                print(f"  Batch failed after retries ({e})", flush=True)
                return {}
            time.sleep(2 * (attempt + 1))
    return {}


# Built-in canonical names that must not be remapped away from themselves
KEEP_CANONICAL = {
    "apple cider vinegar",
    "fontina",
    "whole wheat flour",
    "duck fat",
    "cooking oil",
}

# Hand-curated target overrides applied after LLM canonicalization for consistency
TARGET_OVERRIDES = {
    "rendered duck fat": "duck fat",
    "cider vinegar": "apple cider vinegar",
    "whole-wheat flour": "whole wheat flour",
    "fontina cheese": "fontina",
    "bean sprouts": "bean sprout",
    "beef short ribs": "beef short rib",
    "borlotti beans": "borlotti bean",
    "cannellini beans": "cannellini bean",
    "croutons": "crouton",
    "dried rose petals": "dried rose petal",
    "fennel fronds": "fennel frond",
    "fried shallots": "fried shallot",
    "ladyfingers": "ladyfinger",
    "sweetbreads": "sweetbread",
}


def flatten_alias_map(raw_map: dict[str, str]) -> dict[str, str]:
    """Resolve transitive chains A->B->C, align targets with built-in ALIASES, and enforce guardrails."""
    # First normalize targets with built-in ALIASES and TARGET_OVERRIDES
    cleaned: dict[str, str] = {}
    for k, v in raw_map.items():
        if k in KEEP_CANONICAL:
            continue
        # Keep frozen peas in Frozen aisle instead of collapsing to fresh peas
        if re.search(r"\bfrozen\b", k) and v in ("pea", "peas"):
            v = "frozen peas"
        v = TARGET_OVERRIDES.get(v, v)
        v = inorm.ALIASES.get(v, v)
        v = TARGET_OVERRIDES.get(v, v)
        if v != k and is_safe_mapping(k, v):
            cleaned[k] = v

    # Resolve transitive chains A->B->C to A->C, breaking cycles safely
    resolved: dict[str, str] = {}
    for k in cleaned:
        cur = k
        seen = {cur}
        while cur in cleaned:
            nxt = cleaned[cur]
            if nxt in seen:
                break
            seen.add(nxt)
            cur = nxt
        cur = TARGET_OVERRIDES.get(cur, cur)
        cur = inorm.ALIASES.get(cur, cur)
        cur = TARGET_OVERRIDES.get(cur, cur)
        if cur != k and is_safe_mapping(k, cur):
            resolved[k] = cur
    return resolved


def run_phase1_in_memory(rows: list[tuple]) -> tuple[list[dict], Counter]:
    """Parse all recipe_ingredients rows using improved deterministic parser (without extra LLM aliases yet)."""
    parsed_rows = []
    counts = Counter()
    for row_id, recipe_id, raw_text, old_qty, old_unit, old_prep, old_opt, old_ing_id, old_canon in rows:
        p = inorm.parse_ingredient(raw_text)
        canon = p.canonical
        if canon:
            counts[canon] += 1
        parsed_rows.append(
            {
                "id": row_id,
                "recipe_id": recipe_id,
                "raw_text": raw_text,
                "old_qty": old_qty,
                "old_unit": old_unit,
                "old_prep": old_prep,
                "old_opt": old_opt,
                "old_ing_id": old_ing_id,
                "old_canon": old_canon,
                "new_qty": p.quantity,
                "new_unit": p.unit,
                "new_prep": p.prep,
                "new_opt": p.optional,
                "new_canon": canon,
            }
        )
    return parsed_rows, counts


def run_llm_pass(counts: Counter, api_key: str, model: str, batch_size: int = 120, workers: int = 6) -> dict[str, str]:
    # Top 220 most common names as consistency anchors
    anchors = [name for name, _ in counts.most_common(220)]
    # Sort alphabetically so near-duplicates land in the same batch!
    all_items = sorted(counts.items(), key=lambda kv: kv[0])
    batches = [all_items[i : i + batch_size] for i in range(0, len(all_items), batch_size)]

    print(
        f"Running LLM canonicalization on {len(all_items)} distinct names "
        f"({len(batches)} batches of ~{batch_size}, model={model})...",
        flush=True,
    )
    merged_map: dict[str, str] = {}
    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        futures = [ex.submit(llm_canonicalize_batch, b, anchors, api_key, model) for b in batches]
        for fut in concurrent.futures.as_completed(futures):
            res = fut.result()
            merged_map.update(res)
            done += 1
            if done % 10 == 0 or done == len(batches):
                print(f"  Completed {done}/{len(batches)} batches ({len(merged_map)} mappings so far)", flush=True)

    return flatten_alias_map(merged_map)


def apply_to_db(
    conn: psycopg.Connection,
    parsed_rows: list[dict],
    alias_map: dict[str, str],
) -> dict[str, int]:
    """Atomically apply normalized recipe_ingredients and merge duplicate ingredients."""
    stats = Counter()

    # Apply alias_map to parsed_rows
    final_names: set[str] = set()
    for r in parsed_rows:
        c = r["new_canon"]
        if c and c in alias_map:
            c = alias_map[c]
        r["final_canon"] = c
        if c:
            final_names.add(c)

    with conn.cursor() as cur:
        # 1. Load current ingredients table
        cur.execute("SELECT id, name, is_staple, preferred_brand, notes, aisle FROM ingredients")
        existing_ings = {
            row[1]: {
                "id": row[0],
                "name": row[1],
                "is_staple": row[2],
                "preferred_brand": row[3],
                "notes": row[4],
                "aisle": row[5],
            }
            for row in cur.fetchall()
        }
        id_to_existing = {v["id"]: v for v in existing_ings.values()}

        # 2. Insert any new canonical names (bulk UNNEST)
        new_names = sorted(final_names - set(existing_ings.keys()))
        if new_names:
            cur.execute(
                """
                INSERT INTO ingredients (name, is_staple)
                SELECT n, s
                FROM unnest(%s::text[], %s::boolean[]) AS t(n, s)
                ON CONFLICT (name) DO NOTHING
                """,
                (new_names, [inorm.is_staple_name(n) for n in new_names]),
            )
            stats["ingredients_inserted"] = len(new_names)

        # Reload full name -> id map
        cur.execute("SELECT id, name, is_staple, preferred_brand, notes, aisle FROM ingredients")
        name_to_row = {
            row[1]: {
                "id": row[0],
                "name": row[1],
                "is_staple": row[2],
                "preferred_brand": row[3],
                "notes": row[4],
                "aisle": row[5],
            }
            for row in cur.fetchall()
        }

        # Ensure known STAPLES have is_staple = TRUE
        staple_ids = [
            info["id"]
            for name, info in name_to_row.items()
            if inorm.is_staple_name(name) and not info["is_staple"]
        ]
        if staple_ids:
            cur.execute("UPDATE ingredients SET is_staple = TRUE WHERE id = ANY(%s)", (staple_ids,))
            stats["staples_marked"] = len(staple_ids)

        # 3. Track old_ing_id -> new_ing_id vote counts (for remapping metadata, ingredient_recipes, shopping_checks)
        id_remap_votes: dict[int, Counter] = defaultdict(Counter)
        upd_ids: list[int] = []
        upd_qtys: list[float | None] = []
        upd_units: list[str | None] = []
        upd_preps: list[str | None] = []
        upd_opts: list[bool] = []
        upd_ing_ids: list[int | None] = []
        affected_recipes: set[int] = set()

        for r in parsed_rows:
            final_canon = r["final_canon"]
            new_ing_id = name_to_row[final_canon]["id"] if final_canon else None

            if r["old_ing_id"] and new_ing_id and r["old_ing_id"] != new_ing_id:
                id_remap_votes[r["old_ing_id"]][new_ing_id] += 1

            qty_changed = r["old_qty"] != r["new_qty"]
            unit_changed = r["old_unit"] != r["new_unit"]
            prep_changed = r["old_prep"] != r["new_prep"]
            opt_changed = r["old_opt"] != r["new_opt"]
            ing_changed = r["old_ing_id"] != new_ing_id

            if qty_changed or unit_changed or prep_changed or opt_changed or ing_changed:
                upd_ids.append(r["id"])
                upd_qtys.append(r["new_qty"])
                upd_units.append(r["new_unit"])
                upd_preps.append(r["new_prep"])
                upd_opts.append(r["new_opt"])
                upd_ing_ids.append(new_ing_id)
                if ing_changed:
                    affected_recipes.add(r["recipe_id"])

        old_to_new_id: dict[int, int] = {}
        for old_id, vote_counter in id_remap_votes.items():
            best_new_id, _ = vote_counter.most_common(1)[0]
            if best_new_id != old_id:
                old_to_new_id[old_id] = best_new_id

        # 4. Preserve user metadata (preferred_brand, notes, is_staple) from merged-away ingredients in bulk
        # (Intentionally do NOT inherit aisle onto newly created canonicals so classify_aisles.py
        # classifies e.g. 'dried apricot' -> Pantry and 'ground coriander' -> Spices cleanly.)
        meta_by_target: dict[int, dict] = {}
        for old_id, new_id in old_to_new_id.items():
            old_info = id_to_existing.get(old_id)
            if not old_info:
                continue
            acc = meta_by_target.setdefault(
                new_id,
                {"is_staple": False, "preferred_brand": None, "notes": None},
            )
            acc["is_staple"] = acc["is_staple"] or bool(old_info["is_staple"])
            if not acc["preferred_brand"] and old_info["preferred_brand"]:
                acc["preferred_brand"] = old_info["preferred_brand"]
            if not acc["notes"] and old_info["notes"]:
                acc["notes"] = old_info["notes"]

        if meta_by_target:
            m_ids = list(meta_by_target.keys())
            cur.execute(
                """
                UPDATE ingredients i
                SET
                    is_staple = i.is_staple OR t.is_staple,
                    preferred_brand = COALESCE(i.preferred_brand, t.preferred_brand),
                    notes = COALESCE(i.notes, t.notes),
                    updated_at = NOW()
                FROM unnest(%s::bigint[], %s::boolean[], %s::text[], %s::text[])
                     AS t(id, is_staple, preferred_brand, notes)
                WHERE i.id = t.id
                """,
                (
                    m_ids,
                    [meta_by_target[i]["is_staple"] for i in m_ids],
                    [meta_by_target[i]["preferred_brand"] for i in m_ids],
                    [meta_by_target[i]["notes"] for i in m_ids],
                ),
            )

        # 5. Bulk-update recipe_ingredients in chunks of 5000
        if upd_ids:
            chunk = 5000
            for start in range(0, len(upd_ids), chunk):
                end = start + chunk
                cur.execute(
                    """
                    UPDATE recipe_ingredients ri
                    SET
                        quantity = t.qty,
                        unit = t.unit,
                        prep = t.prep,
                        optional = t.opt,
                        ingredient_id = t.ing_id
                    FROM unnest(
                        %s::bigint[],
                        %s::double precision[],
                        %s::text[],
                        %s::text[],
                        %s::boolean[],
                        %s::bigint[]
                    ) AS t(id, qty, unit, prep, opt, ing_id)
                    WHERE ri.id = t.id
                    """,
                    (
                        upd_ids[start:end],
                        upd_qtys[start:end],
                        upd_units[start:end],
                        upd_preps[start:end],
                        upd_opts[start:end],
                        upd_ing_ids[start:end],
                    ),
                )
            stats["recipe_ingredients_updated"] = len(upd_ids)

        # 6. Safely remap ingredient_recipes
        if old_to_new_id:
            cur.execute("SELECT ingredient_id, recipe_id, is_default, match_type, confidence, origin FROM ingredient_recipes")
            ir_rows = cur.fetchall()
            # Track which (new_ing_id) already has a default
            cur.execute("SELECT ingredient_id FROM ingredient_recipes WHERE is_default")
            has_default = {r[0] for r in cur.fetchall()}

            for ing_id, rec_id, is_def, mtype, conf, origin in ir_rows:
                if ing_id not in old_to_new_id:
                    continue
                target_id = old_to_new_id[ing_id]
                # Check if target already has this recipe
                cur.execute(
                    "SELECT 1 FROM ingredient_recipes WHERE ingredient_id = %s AND recipe_id = %s",
                    (target_id, rec_id),
                )
                exists = cur.fetchone() is not None
                if exists:
                    cur.execute(
                        "DELETE FROM ingredient_recipes WHERE ingredient_id = %s AND recipe_id = %s",
                        (ing_id, rec_id),
                    )
                else:
                    new_is_def = bool(is_def) and (target_id not in has_default)
                    if new_is_def:
                        has_default.add(target_id)
                    cur.execute(
                        """
                        UPDATE ingredient_recipes
                        SET ingredient_id = %s, is_default = %s
                        WHERE ingredient_id = %s AND recipe_id = %s
                        """,
                        (target_id, new_is_def, ing_id, rec_id),
                    )
                stats["ingredient_recipes_remapped"] += 1

        # 7. Safely remap shopping_checks (ing:<old_id> -> ing:<new_id>)
        if old_to_new_id:
            cur.execute("SELECT project_id, item_key, checked FROM shopping_checks WHERE item_key LIKE 'ing:%'")
            sc_rows = cur.fetchall()
            for proj_id, item_key, checked in sc_rows:
                try:
                    oid = int(item_key.split(":", 1)[1])
                except ValueError:
                    continue
                if oid not in old_to_new_id:
                    continue
                new_key = f"ing:{old_to_new_id[oid]}"
                cur.execute(
                    """
                    INSERT INTO shopping_checks (project_id, item_key, checked, updated_at)
                    VALUES (%s, %s, %s, NOW())
                    ON CONFLICT (project_id, item_key)
                    DO UPDATE SET checked = shopping_checks.checked OR EXCLUDED.checked, updated_at = NOW()
                    """,
                    (proj_id, new_key, checked),
                )
                cur.execute(
                    "DELETE FROM shopping_checks WHERE project_id = %s AND item_key = %s",
                    (proj_id, item_key),
                )
                stats["shopping_checks_remapped"] += 1

        # 8. Delete orphaned ingredients with no references and no user notes/brand
        cur.execute(
            """
            DELETE FROM ingredients i
            WHERE i.preferred_brand IS NULL
              AND i.notes IS NULL
              AND NOT EXISTS (SELECT 1 FROM recipe_ingredients ri WHERE ri.ingredient_id = i.id)
              AND NOT EXISTS (SELECT 1 FROM ingredient_recipes ir WHERE ir.ingredient_id = i.id)
            """
        )
        stats["orphaned_ingredients_deleted"] = cur.rowcount

        # 9. Count remaining ingredients and those needing aisle classification
        cur.execute("SELECT count(*), count(*) FILTER (WHERE aisle IS NULL) FROM ingredients")
        rem_total, rem_no_aisle = cur.fetchone()
        stats["ingredients_after"] = rem_total
        stats["ingredients_needing_aisle"] = rem_no_aisle

        # 10. Refresh search_vector for affected recipes
        if affected_recipes:
            cur.execute(
                "SELECT refresh_recipe_search_vector(id) FROM unnest(%s::bigint[]) AS id",
                (sorted(affected_recipes),),
            )
            stats["search_vectors_refreshed"] = len(affected_recipes)

    return dict(stats)


def print_winter_freezer_preview(conn: psycopg.Connection, parsed_rows: list[dict], alias_map: dict[str, str]) -> None:
    by_id = {r["id"]: r for r in parsed_rows}
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT ri.id, r.title
            FROM project_recipes pr
            JOIN projects p ON p.id = pr.project_id
            JOIN recipe_ingredients ri ON ri.recipe_id = pr.recipe_id
            JOIN recipes r ON r.id = pr.recipe_id
            WHERE p.title ILIKE '%winter freezer%'
            ORDER BY ri.id
            """
        )
        wfp_rows = cur.fetchall()

    if not wfp_rows:
        return

    buckets: dict[str, list[tuple]] = defaultdict(list)
    old_distinct = set()
    for ri_id, title in wfp_rows:
        r = by_id[ri_id]
        old_distinct.add(r["old_canon"] or f"raw:{r['raw_text'].lower()}")
        canon = r["new_canon"]
        if canon and canon in alias_map:
            canon = alias_map[canon]
        key = canon or f"raw:{r['raw_text'].lower()}"
        buckets[key].append((r["new_qty"], r["new_unit"], r["raw_text"], title))

    print(f"\n=== Winter Freezer Prep preview: {len(old_distinct)} -> {len(buckets)} distinct items ===")
    for k in sorted(buckets.keys()):
        entries = buckets[k]
        qty_summary = ", ".join(
            f"{q if q is not None else ''}{(' ' + u) if u else ''}".strip() or "—"
            for q, u, _, _ in entries
        )
        print(f"  {k:30s} ({len(entries)}x) | {qty_summary}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Normalize ingredients across Postgres DB (Phase 1 deterministic + Phase 2 LLM).")
    ap.add_argument("--phase", choices=["reparse", "all"], default="all", help="Run Phase 1 only or both Phase 1 + Phase 2 LLM.")
    ap.add_argument("--dry-run", action="store_true", help="Analyze and preview changes without mutating Postgres.")
    ap.add_argument("--apply", action="store_true", help="Apply changes to Postgres (and save tools/ingredient_aliases.json).")
    ap.add_argument("--use-existing-aliases", action="store_true", help="Reuse candidate/saved alias JSON instead of calling LLM again.")
    ap.add_argument("--batch-size", type=int, default=120)
    ap.add_argument("--workers", type=int, default=6)
    args = ap.parse_args()

    if not args.dry_run and not args.apply:
        print("Specify either --dry-run or --apply.", file=sys.stderr)
        sys.exit(1)

    load_env()
    db_url = os.environ.get("DATABASE_URL_UNPOOLED") or os.environ.get("DATABASE_URL")
    if not db_url:
        print("DATABASE_URL not set", file=sys.stderr)
        sys.exit(1)

    # Temporarily ignore existing extra aliases during Phase 1 so we measure Phase 1 cleanly
    inorm._EXTRA_ALIASES = {}

    with psycopg.connect(db_url) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT count(*) FROM ingredients")
            old_ing_count = cur.fetchone()[0]
            cur.execute(
                """
                SELECT ri.id, ri.recipe_id, ri.raw_text, ri.quantity, ri.unit, ri.prep,
                       ri.optional, ri.ingredient_id, i.name
                FROM recipe_ingredients ri
                LEFT JOIN ingredients i ON i.id = ri.ingredient_id
                ORDER BY ri.id
                """
            )
            rows = cur.fetchall()

        print(f"Loaded {len(rows)} recipe_ingredients across {old_ing_count} canonical ingredients.")
        parsed_rows, p1_counts = run_phase1_in_memory(rows)
        p1_singletons = sum(1 for c in p1_counts.values() if c == 1)
        p1_unlinked = sum(1 for r in parsed_rows if not r["new_canon"])
        p1_changed_rows = sum(
            1
            for r in parsed_rows
            if r["old_qty"] != r["new_qty"]
            or r["old_unit"] != r["new_unit"]
            or r["old_canon"] != r["new_canon"]
        )
        print(
            f"\n[Phase 1 Deterministic Re-parse]\n"
            f"  Distinct ingredients: {old_ing_count} -> {len(p1_counts)} (delta {len(p1_counts) - old_ing_count:+d})\n"
            f"  Singletons (1x):      {p1_singletons}\n"
            f"  Unlinked rows:        {p1_unlinked}\n"
            f"  Rows updated:         {p1_changed_rows}/{len(rows)}"
        )

        alias_map: dict[str, str] = {}
        if args.phase == "all":
            if args.use_existing_aliases:
                src_path = CANDIDATE_ALIASES_PATH if CANDIDATE_ALIASES_PATH.is_file() else ALIASES_PATH
                if not src_path.is_file():
                    print(f"No existing alias file found at {src_path}", file=sys.stderr)
                    sys.exit(1)
                alias_map = flatten_alias_map(json.loads(src_path.read_text(encoding="utf-8")))
                print(f"\nLoaded {len(alias_map)} aliases from {src_path}")
            else:
                api_key = os.environ["OPENROUTER_API_KEY"]
                model = os.environ.get("OPENROUTER_FAST_MODEL", "google/gemini-3.8-flash")
                alias_map = run_llm_pass(
                    p1_counts,
                    api_key=api_key,
                    model=model,
                    batch_size=args.batch_size,
                    workers=args.workers,
                )
                out_path = CANDIDATE_ALIASES_PATH if args.dry_run else ALIASES_PATH
                out_path.write_text(json.dumps(dict(sorted(alias_map.items())), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
                print(f"Saved {len(alias_map)} LLM mappings to {out_path}")

            # Measure post-Phase 2 totals
            p2_counts = Counter()
            for name, cnt in p1_counts.items():
                p2_counts[alias_map.get(name, name)] += cnt
            p2_singletons = sum(1 for c in p2_counts.values() if c == 1)
            print(
                f"\n[Phase 2 LLM Canonicalization]\n"
                f"  Distinct ingredients: {len(p1_counts)} -> {len(p2_counts)} (overall {old_ing_count} -> {len(p2_counts)})\n"
                f"  Singletons (1x):      {p2_singletons}\n"
                f"  Alias mappings:       {len(alias_map)}"
            )

            # Show top 30 highest-impact merges
            impact = sorted(
                ((p1_counts[k], k, v) for k, v in alias_map.items() if k in p1_counts),
                reverse=True,
            )
            print("\nTop 35 highest-impact LLM merges:")
            for cnt, src, dst in impact[:35]:
                print(f"  {cnt:4d}x  {src:38s} -> {dst}")

        print_winter_freezer_preview(conn, parsed_rows, alias_map)

        if args.apply:
            print("\nApplying changes to Postgres inside a transaction...", flush=True)
            stats = apply_to_db(conn, parsed_rows, alias_map)
            conn.commit()
            if alias_map:
                ALIASES_PATH.write_text(
                    json.dumps(dict(sorted(alias_map.items())), indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8",
                )
                if CANDIDATE_ALIASES_PATH.is_file():
                    CANDIDATE_ALIASES_PATH.unlink()
            print("\nApplied successfully:")
            for k, v in sorted(stats.items()):
                print(f"  {k}: {v}")


if __name__ == "__main__":
    main()
