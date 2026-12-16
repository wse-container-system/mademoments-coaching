# Made Moments Coaching

Cycling coaching website: rider intake, assessment and zones, a structured training plan,
ride uploads (FIT, GPX, TCX), progress review, and a coach dashboard.

It is a static site (no build step) that uses Supabase for logins and data.
Hosting on Cloudflare Pages and Supabase's free tier costs $0 a month.

## Files

| File | What it is |
| --- | --- |
| `index.html` | The whole app: screens, coaching logic, file reading |
| `config.js` | Your Supabase address and public key |
| `supabase/schema.sql` | Database tables and privacy rules |

## Set up (about 20 minutes, once)

### 1. Supabase (database and logins)
1. Create a free account at supabase.com and a **New project**. Pick a region near your riders.
2. Open **SQL Editor**, paste all of `supabase/schema.sql`, and press **Run**.
3. Open **Project Settings > API**. Copy the **Project URL** and the **anon public** key into `config.js`.
   The anon key is meant to be public. The rules in `schema.sql` keep each rider's data private.

### 2. Cloudflare Pages (the website)
1. Create a free account at cloudflare.com. Go to **Workers & Pages > Create > Pages > Connect to Git**.
2. Choose this repository. Framework preset: **None**. Build command: leave empty. Output directory: `/`.
3. Deploy. You get an address like `mademoments-coaching.pages.dev`.

### 3. Connect the two
1. In Supabase, open **Authentication > URL Configuration**.
   Set **Site URL** to your Pages address and add it under **Redirect URLs**.
2. Open your website, sign in with your own email, and click the link in the email.
3. Back in the Supabase SQL Editor, run the last line of `schema.sql` with your email to make yourself the coach.
4. Reload the website. You now see the coach dashboard.

### Invite riders
Send them the website address. They sign in with their email, fill in the intake, and appear on your dashboard.

## Free tier notes
- Supabase pauses a free project after 1 week with no activity. Anyone signing in wakes it up again
  (from the Supabase dashboard).
- Supabase's built-in email sends a small number of sign-in emails per hour. For more riders,
  add a free email provider under **Authentication > SMTP Settings**.

## Direct ride connections (Strava, and Garmin through Intervals.icu)
Riders press Connect on the **Rides & apps** page. Their recent rides copy in, and new ones sync
each time they open the site (or with **Sync now**).

- `supabase/functions/rides-sync` is a small Supabase Edge Function that holds the app secrets,
  swaps the sign-in code for access keys, and copies rides into the rider's record.
- Keys are stored in the `connections` table (bottom of `schema.sql`), which no browser can read.
- Edge Function secrets: `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `ICU_CLIENT_ID`, `ICU_CLIENT_SECRET`.
- Public client ids go in `config.js` (`stravaClientId`, `icuClientId`). Empty means the button shows "Coming very soon".
- Strava app (strava.com/settings/api): callback domain = the site's domain. New apps allow 10 riders; more needs Strava's review.
- Intervals.icu app (intervals.icu/oauth/apply): redirect URI = the site address with a trailing slash. Works once approved.
