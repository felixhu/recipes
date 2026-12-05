export function computeRecipeIdsHash(recipeIds: number[]): string {
  return Array.from(new Set(recipeIds))
    .sort((a, b) => a - b)
    .join(',');
}

export function recipeCacheKey(recipeId: number, projectId?: string | null): string {
  return projectId ? `${projectId}:${recipeId}` : `base:${recipeId}`;
}

export function shortTitle(title: string): string {
  const clean = title.trim();
  if (clean.length <= 26) return clean;
  const cut = clean.split(/\s+with\s+|\s+and\s+|,\s+|\s*[:—–-]\s*/i)[0]?.trim();
  if (cut && cut.length >= 6 && cut.length <= 28) return cut;
  return `${clean.slice(0, 24).trim()}…`;
}

export function fmtDur(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h && m) return `${h}h ${m}m`;
  if (h) return `${h}h`;
  if (m) return `${m} min`;
  return `${rem}s`;
}

export function fmtMinutes(min: number | null | undefined): string {
  if (!min || min <= 0) return '';
  return fmtDur(min * 60);
}

export function fmtClock(sec: number): string {
  const c = Math.max(0, Math.floor(sec));
  const h = Math.floor(c / 3600);
  const m = Math.floor((c % 3600) / 60);
  const s = c % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

export function fmtWall(h: number, m: number, offsetMin: number): string {
  const tot = ((h * 60 + m + offsetMin) % 1440 + 1440) % 1440;
  const h24 = Math.floor(tot / 60);
  const min = tot % 60;
  return `${h24 % 12 || 12}:${String(min).padStart(2, '0')} ${h24 >= 12 ? 'PM' : 'AM'}`;
}

export function fmtQtyNumber(val: number): string {
  if (!Number.isFinite(val)) return '';
  const rounded = Math.round(val * 8) / 8;
  const whole = Math.floor(rounded);
  const frac = rounded - whole;
  const fracMap: Record<number, string> = {
    0.125: '1/8',
    0.25: '1/4',
    0.375: '3/8',
    0.5: '1/2',
    0.625: '5/8',
    0.75: '3/4',
    0.875: '7/8',
  };
  // Also handle thirds cleanly
  const third = Math.round((val - Math.floor(val)) * 3) / 3;
  if (Math.abs(val - (Math.floor(val) + third)) < 0.04 && third > 0 && third < 1) {
    const f = third < 0.5 ? '1/3' : '2/3';
    return Math.floor(val) > 0 ? `${Math.floor(val)} ${f}` : f;
  }
  const fStr = fracMap[frac];
  if (fStr) return whole > 0 ? `${whole} ${fStr}` : fStr;
  if (Math.abs(val - Math.round(val)) < 0.05) return String(Math.round(val));
  return Number(val.toFixed(2)).toString();
}

export function formatSourceLabel(author: string | null, sourceSite: string | null): string {
  if (author && author.toLowerCase() !== 'unknown') return author;
  if (!sourceSite) return 'Library';
  const pretty: Record<string, string> = {
    theguardian: 'The Guardian',
    greatbritishchefs: 'Great British Chefs',
    smittenkitchen: 'Smitten Kitchen',
    kingarthur: 'King Arthur Baking',
    recipetineats: 'RecipeTin Eats',
    davidlebovitz: 'David Lebovitz',
    fallowrestaurant: 'Fallow',
    greatitalianchefs: 'Great Italian Chefs',
    edibleschoolyard: 'Edible Schoolyard',
    splendidtable: 'The Splendid Table',
    leitesculinaria: "Leite's Culinaria",
    house: 'House Favorite',
  };
  return (
    pretty[sourceSite] ||
    sourceSite
      .split('-')
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
      .join(' ')
  );
}
