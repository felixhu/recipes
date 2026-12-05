#!/usr/bin/env python
"""Deterministic, idempotent cleanup pass for normalized/**/*.md recipes.

Fixes real ingestion & normalization artifacts without altering recipe meaning:
1. Normalizes ALL-CAPS titles to clean culinary Title Case (preserving Roman numerals & accents).
2. Strips stray HTML tags (<p>, <br>, <a>, etc.) and decodes HTML entities in text fields.
3. Fixes missing spaces after °F (e.g. '350°Fand' -> '350°F and').
4. Strips baked-in leading step numbers ('1. Mix...' -> 'Mix...').
5. Collapses corrupted nested metric parentheses in ingredients (e.g. '1/4 cup (1/4 cup (30 g))' -> '1/4 cup (30 g)').
6. Moves leaked Notes / Do ahead / Note steps from instruction lists into ## Notes.
7. Splits single wall-of-text (>600 char) single-step instructions into readable sentence-grouped steps.
"""
from __future__ import annotations

import argparse
from collections import Counter
import html
from pathlib import Path
import re
import sys

TOOLS_DIR = Path(__file__).resolve().parent
PROJECT_DIR = TOOLS_DIR.parent
sys.path.insert(0, str(TOOLS_DIR))

from norm_md import NormalizedRecipe, parse_normalized_md, render_normalized_md

DEFAULT_NORM = PROJECT_DIR / "normalized"

MINOR_TITLE_WORDS = {
    "a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "nor",
    "of", "off", "on", "or", "over", "per", "the", "to", "with", "without",
    # Culinary French / Italian / Spanish / Arabic connectors
    "à", "au", "aux", "avec", "de", "des", "du", "e", "el", "en", "et",
    "la", "le", "les", "ou", "sur", "con", "di", "del", "della", "delle",
    "dei", "al", "alla", "alle", "allo", "da", "in", "bil", "bi", "y",
}
UPPER_KEEP_WORDS = {"I", "II", "III", "IV", "V", "VI", "VII", "VIII", "BBQ", "BLT", "DIY", "XO"}
ELISION_PREFIXES = ("d'", "d’", "l'", "l’")

HTML_TAG_RE = re.compile(r"<[a-z/][^>]*>", re.I)
BLOCK_BR_RE = re.compile(r"(?:<br\s*/?>|</p>\s*<p[^>]*>)+", re.I)
GLUED_TEMP_RE = re.compile(r"(\d°F)([A-Za-z])")
LEADING_STEP_NUM_RE = re.compile(r"^\d{1,2}[\.\)]\s+")

NOTES_HEADER_STEP_RE = re.compile(
    r"^(?:notes?(?:\s*(?:and|&|/)\s*(?:tips|anticipated questions|variations|substitutions))?)\s*:?$",
    re.I,
)
NOTES_PLURAL_PREFIX_RE = re.compile(r"^notes\s*:\s*\S", re.I)
TRAILING_NOTE_STEP_RE = re.compile(
    r"^(?:do ahead|make ahead|make-ahead|note|notes|storage|to store|reheating|leftovers|tips?)\s*:",
    re.I,
)

# Abbreviations that end with '.' and should NOT trigger a sentence split
ABBREV_END_RE = re.compile(
    r"\b(?:tsp|tbsp|oz|lb|lbs|pt|qt|gal|min|mins|hr|hrs|sec|approx|deg|temp|no|p|pp|vol|st|mr|mrs|ms|dr|jr|sr|e\.g|i\.e|etc|vs)\.$",
    re.I,
)

# Inner generated US+gram inside an existing paren: e.g. '1/4 cup (30 g)' or '11 oz (300 g)'
_QTY = r"(?:\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"
_UNIT = r"(?:cups?|tbsp|tsp|oz|lbs?|lb|sticks?)"
INNER_US_GRAM_RE = re.compile(
    rf"\b{_QTY}\s*{_UNIT}\s*\(\s*(\d+(?:\.\d+)?\s*g)\s*\)",
    re.I,
)
# Redundant range left behind before grams: e.g. '1 3/4 lb–2 lb (900 g)' or '1 3/4 lb–900 g' -> '900 g'
INNER_RANGE_GRAM_RE = re.compile(
    rf"\b{_QTY}\s*(?:{_UNIT}|g)\s*[–-]\s*(?:{_QTY}\s*{_UNIT}\s+)?(\d+(?:\.\d+)?\s*g)\b",
    re.I,
)


def title_case_all_caps(title: str) -> str:
    """Convert an ALL-CAPS title to clean culinary Title Case."""
    letters = [c for c in title if c.isalpha()]
    if len(letters) < 4 or title != title.upper():
        return title

    tokens = re.split(r"(\s+)", title)
    word_indices = [i for i, tok in enumerate(tokens) if tok and not tok.isspace()]
    if not word_indices:
        return title
    first_wi, last_wi = word_indices[0], word_indices[-1]

    def _cap_piece(piece: str, is_edge: bool) -> str:
        # Preserve surrounding punctuation
        m = re.match(r"^([^A-Za-zÀ-ÖØ-öø-ÿ]*)(.*?)([^A-Za-zÀ-ÖØ-öø-ÿ]*)$", piece)
        if not m:
            return piece
        pre, core, post = m.groups()
        if not core:
            return piece
        if core in UPPER_KEEP_WORDS:
            return pre + core + post
        low = core.lower()
        # Handle French elisions like L'AIL -> l'Ail (or L'Ail at start)
        for ep in ELISION_PREFIXES:
            if low.startswith(ep) and len(low) > len(ep):
                rest = low[len(ep):]
                p_head = ep.capitalize() if is_edge else ep
                return pre + p_head + rest[0].upper() + rest[1:] + post
        # Handle possessives/contractions like CATHERINE'S -> Catherine's
        if not is_edge and low in MINOR_TITLE_WORDS:
            return pre + low + post
        return pre + low[0].upper() + low[1:] + post

    out = list(tokens)
    force_cap_next = False
    for wi in word_indices:
        tok = tokens[wi]
        is_edge = (wi == first_wi) or (wi == last_wi) or force_cap_next or tok.startswith("(")
        if "-" in tok and len(tok) > 2:
            parts = tok.split("-")
            # Capitalize each hyphenated component (unless minor middle word)
            new_parts = [_cap_piece(p, is_edge=(idx == 0 and is_edge) or idx == len(parts) - 1 or len(parts) == 2) for idx, p in enumerate(parts)]
            out[wi] = "-".join(new_parts)
        else:
            out[wi] = _cap_piece(tok, is_edge=is_edge)
        force_cap_next = tok.endswith((":", "–", "—", "/"))
    return "".join(out)


def strip_html_clean(text: str) -> str:
    """Remove stray HTML tags and decode HTML entities cleanly."""
    if not text:
        return text
    s = text
    if HTML_TAG_RE.search(s):
        s = BLOCK_BR_RE.sub(" ", s)
        s = HTML_TAG_RE.sub("", s)
    if "&" in s:
        s = html.unescape(s)
    s = re.sub(r"[ \t\r\n]+", " ", s).strip()
    return s


def fix_glued_temp(text: str) -> str:
    """Fix missing space after °F, e.g. '350°Fand' -> '350°F and'."""
    def _rep(m: re.Match) -> str:
        word = m.group(2)
        # If the following letter was accidentally capitalized 'And' mid-sentence after °F
        return f"{m.group(1)} {word}"

    s = GLUED_TEMP_RE.sub(_rep, text)
    # Fix '325°F And mix' -> '325°F and mix' only when preceded by lowercase verb like 'to 325°F And'
    s = re.sub(r"(\bto\s+\d{2,3}°F)\s+And\b", r"\1 and", s)
    return s


def clean_nested_parens_ingredient(line: str) -> str:
    """Collapse corrupted nested metric parentheses like '1/4 cup (1/4 cup (30 g))' -> '1/4 cup (30 g)'."""
    if "(" not in line:
        return line

    def _clean_outer_paren(m: re.Match) -> str:
        inner = m.group(1)
        if "(" not in inner:
            return m.group(0)
        # Unwrap inner '<num> <unit> (<N> g)' -> '<N> g'
        prev = None
        cur = inner
        while cur != prev:
            prev = cur
            cur = INNER_US_GRAM_RE.sub(r"\1", cur)
            cur = INNER_RANGE_GRAM_RE.sub(r"\1", cur)
            # Collapse redundant leading US unit range before grams like '1 3/4 lb–900 g' -> '900 g'
            cur = re.sub(
                rf"^\s*{_QTY}\s*(?:{_UNIT}|g)\s*[–-]\s*(\d+(?:\.\d+)?\s*g)\s*$",
                r"\1",
                cur,
                flags=re.I,
            )
            # Collapse bare nested '((...))' inside
            cur = re.sub(r"\(\s*(\d+(?:\.\d+)?\s*g)\s*\)", r"\1", cur, flags=re.I)
        cur = re.sub(r"\s{2,}", " ", cur).strip()
        return f"({cur})"

    # Match balanced outer parens up to 3 levels deep
    s = line
    # Process outermost parenthesized segments using a tiny stack parser
    out = []
    i = 0
    n = len(s)
    while i < n:
        if s[i] == "(":
            depth = 0
            start = i
            while i < n:
                if s[i] == "(":
                    depth += 1
                elif s[i] == ")":
                    depth -= 1
                    if depth == 0:
                        segment = s[start : i + 1]
                        inner = segment[1:-1]
                        if re.search(r"\([^()]*\bg\)", inner, re.I):
                            segment = _clean_outer_paren(re.match(r"^\((.*)\)$", segment, re.S))
                            inner = segment[1:-1]
                        if inner.startswith("(") and inner.endswith(")") and "(" not in inner[1:-1]:
                            # Clean double parens like ((frozen can be used)) -> (frozen can be used)
                            segment = inner
                        out.append(segment)
                        i += 1
                        break
                i += 1
            else:
                out.append(s[start:])
        else:
            out.append(s[i])
            i += 1
    res = "".join(out)
    # Clean stray space right after '(' like '( at room temperature)' -> '(at room temperature)'
    res = re.sub(r"\(\s+", "(", res)
    res = re.sub(r"\s+\)", ")", res)
    return res


def extract_leaked_notes(instruction_groups: list[dict], existing_notes: list[str]) -> tuple[list[dict], list[str], int]:
    """Move Notes / Do ahead / Note steps from instructions into notes.

    Returns (new_instruction_groups, new_notes, moved_count).
    """
    moved: list[str] = []
    new_groups: list[dict] = []

    for g in instruction_groups:
        steps = list(g.get("steps") or [])
        kept: list[str] = []
        hit_notes_block = False
        for st in steps:
            if hit_notes_block:
                moved.append(st)
                continue
            stripped = st.strip()
            if NOTES_HEADER_STEP_RE.match(stripped) and len(kept) > 0:
                hit_notes_block = True
                continue
            if NOTES_PLURAL_PREFIX_RE.match(stripped) and len(kept) > 0:
                hit_notes_block = True
                moved.append(st)
                continue
            kept.append(st)
        if kept:
            new_groups.append({"heading": g.get("heading"), "steps": kept})

    # Walk backwards from the end of the last group for trailing note/do-ahead steps
    trailing_moved: list[str] = []
    total_steps = sum(len(g["steps"]) for g in new_groups)
    while new_groups and total_steps > 1:
        last_steps = new_groups[-1]["steps"]
        if not last_steps:
            new_groups.pop()
            continue
        candidate = last_steps[-1].strip()
        if TRAILING_NOTE_STEP_RE.match(candidate):
            trailing_moved.append(last_steps.pop())
            total_steps -= 1
            if not last_steps:
                new_groups.pop()
        else:
            break

    trailing_moved.reverse()
    all_moved = trailing_moved + moved
    if not all_moved:
        return instruction_groups, existing_notes, 0

    seen = {" ".join(n.lower().split()) for n in existing_notes}
    combined_notes = list(existing_notes)
    for item in all_moved:
        normed = " ".join(item.lower().split())
        if normed and normed not in seen:
            seen.add(normed)
            combined_notes.append(item)

    return new_groups, combined_notes, len(all_moved)


def split_sentences(text: str) -> list[str]:
    """Split prose into sentences while respecting culinary abbreviations and quotes."""
    parts: list[str] = []
    start = 0
    n = len(text)
    i = 0
    while i < n:
        ch = text[i]
        if ch in ".!?":
            # Include any closing quote or paren immediately following punctuation
            end = i + 1
            while end < n and text[end] in "\"'”’)":
                end += 1
            # Check if followed by whitespace + uppercase start (or opening quote + uppercase)
            if end < n and text[end].isspace():
                j = end
                while j < n and text[j].isspace():
                    j += 1
                if j < n and (text[j].isupper() or (text[j] in "\"'“(" and j + 1 < n and text[j + 1].isupper())):
                    chunk = text[start:end].strip()
                    if not ABBREV_END_RE.search(chunk):
                        parts.append(chunk)
                        start = j
                        i = j
                        continue
        i += 1
    rem = text[start:].strip()
    if rem:
        parts.append(rem)
    return parts


def split_blob_step(text: str, min_blob_len: int = 600, target_len: int = 280) -> list[str]:
    """Split a single long wall-of-text step into balanced, natural multi-sentence steps."""
    if len(text) <= min_blob_len:
        return [text]
    sents = split_sentences(text)
    if len(sents) < 3:
        return [text]

    chunks: list[str] = []
    buf: list[str] = []
    buf_len = 0

    for idx, sent in enumerate(sents):
        # Never leave a very short sentence stranded on its own if we already have a buffer
        is_short_followup = len(sent) < 55 and bool(buf)
        would_len = buf_len + (1 if buf else 0) + len(sent)
        if buf and buf_len >= target_len and not is_short_followup:
            chunks.append(" ".join(buf))
            buf = [sent]
            buf_len = len(sent)
        elif buf and would_len > target_len + 140 and not is_short_followup:
            chunks.append(" ".join(buf))
            buf = [sent]
            buf_len = len(sent)
        else:
            buf.append(sent)
            buf_len = would_len

    if buf:
        # If the final chunk is very short, merge it into the previous chunk
        final = " ".join(buf)
        if chunks and len(final) < 90:
            chunks[-1] = chunks[-1] + " " + final
        else:
            chunks.append(final)

    return chunks if len(chunks) >= 2 else [text]


def clean_recipe(r: NormalizedRecipe) -> tuple[bool, Counter]:
    """Apply all deterministic cleanups in place. Returns (changed, counters)."""
    stats: Counter = Counter()
    changed = False

    # 1. Title HTML & ALL-CAPS
    t = strip_html_clean(r.title)
    if t != r.title:
        r.title = t
        stats["html_cleaned"] += 1
        changed = True
    t2 = title_case_all_caps(r.title)
    if t2 != r.title:
        r.title = t2
        stats["all_caps_title"] += 1
        changed = True

    # 2. Description HTML & glued temp
    if r.description:
        d = fix_glued_temp(strip_html_clean(r.description))
        if d != r.description:
            r.description = d
            stats["description_cleaned"] += 1
            changed = True

    # 3. Ingredients: HTML, glued temp, nested parens
    for g in r.ingredient_groups:
        if g.get("heading"):
            h = strip_html_clean(g["heading"])
            if h != g["heading"]:
                g["heading"] = h
                stats["html_cleaned"] += 1
                changed = True
        new_items = []
        for it in g.get("items") or []:
            cur = strip_html_clean(it)
            if cur != it:
                stats["html_cleaned"] += 1
                changed = True
            cur2 = fix_glued_temp(cur)
            if cur2 != cur:
                stats["glued_temp"] += 1
                changed = True
            cur3 = clean_nested_parens_ingredient(cur2)
            if cur3 != cur2:
                stats["nested_paren_ing"] += 1
                changed = True
            if cur3:
                new_items.append(cur3)
        g["items"] = new_items

    # 4. Instructions: HTML, glued temp, leading step number
    for g in r.instruction_groups:
        if g.get("heading"):
            h = strip_html_clean(g["heading"])
            if h != g["heading"]:
                g["heading"] = h
                stats["html_cleaned"] += 1
                changed = True
        new_steps = []
        for st in g.get("steps") or []:
            cur = strip_html_clean(st)
            if cur != st:
                stats["html_cleaned"] += 1
                changed = True
            cur2 = fix_glued_temp(cur)
            if cur2 != cur:
                stats["glued_temp"] += 1
                changed = True
            cur3 = LEADING_STEP_NUM_RE.sub("", cur2).strip()
            if cur3 != cur2:
                stats["leading_step_num"] += 1
                changed = True
            if cur3:
                new_steps.append(cur3)
        g["steps"] = new_steps

    # 5. Notes: HTML & glued temp
    new_notes = []
    for n in r.notes:
        cur = strip_html_clean(n)
        if cur != n:
            stats["html_cleaned"] += 1
            changed = True
        cur2 = fix_glued_temp(cur)
        if cur2 != cur:
            stats["glued_temp"] += 1
            changed = True
        if cur2:
            new_notes.append(cur2)
    r.notes = new_notes

    # 6. Extract leaked notes from instructions
    new_groups, new_notes, moved_cnt = extract_leaked_notes(r.instruction_groups, r.notes)
    if moved_cnt > 0:
        r.instruction_groups = new_groups
        r.notes = new_notes
        stats["notes_moved_from_steps"] += moved_cnt
        stats["recipes_notes_moved"] += 1
        changed = True

    # 7. Split single wall-of-text (>600 char) instructions into natural steps
    if len(r.instruction_groups) == 1 and len(r.instruction_groups[0].get("steps") or []) == 1:
        sole = r.instruction_groups[0]["steps"][0]
        if len(sole) > 600:
            split = split_blob_step(sole)
            if len(split) > 1:
                r.instruction_groups[0]["steps"] = split
                stats["single_blob_split"] += 1
                changed = True

    return changed, stats


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("target", nargs="?", type=Path, default=DEFAULT_NORM)
    ap.add_argument("--dry-run", action="store_true", help="Report what would change without writing files")
    args = ap.parse_args()

    files = sorted(args.target.rglob("*.md"))
    total_changed = 0
    totals: Counter = Counter()

    for fp in files:
        r = parse_normalized_md(fp)
        changed, stats = clean_recipe(r)
        if changed:
            total_changed += 1
            totals.update(stats)
            if not args.dry_run:
                fp.write_text(render_normalized_md(r), encoding="utf-8")

    mode = "DRY RUN" if args.dry_run else "UPDATED"
    print(f"[{mode}] Checked {len(files)} files, {total_changed} modified:")
    for k, v in totals.most_common():
        print(f"  {k:28s}: {v}")


if __name__ == "__main__":
    main()
