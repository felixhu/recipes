# Kitchen (`web/`)

Responsive Next.js App Router web app backed by Neon Postgres (`4,720` recipes with `pgvector` hybrid search) and OpenRouter (`google/gemini-4-neon`).

## Local Development

```zsh
cd /Users/felixhu/Documents/recipes/web
PATH="/opt/homebrew/opt/node@22/bin:$PATH" npm run dev
```

Open `http://localhost:3000` and sign in with your `HOUSEHOLD_PASSPHRASE` from `.env.local`.

## Vercel Deployment

1. In the Vercel dashboard for project **`recipes`**, set **Settings → General → Root Directory** to `web`.
2. In **Settings → Environment Variables**, ensure these are set (for Production & Preview):
   - `DATABASE_URL` (already linked via Neon integration)
   - `OPENROUTER_API_KEY`
   - `HOUSEHOLD_PASSPHRASE`
   - `AUTH_SESSION_SECRET`
   - `OPENROUTER_CHAT_MODEL` = `google/gemini-4-neon`
   - `OPENROUTER_FAST_MODEL` = `google/gemini-4-neon`
   - `OPENROUTER_EMBED_MODEL` = `openai/text-embedding-3-small`
3. Deploy via Vercel Git integration or `npx vercel --prod` from `web/`.
