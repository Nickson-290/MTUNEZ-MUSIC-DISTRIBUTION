# MTunez Music Distribution

A separate artist release-submission website, independent from the MTunez Artist Platform.

## Current scope
- Email/password artist authentication through Supabase Auth.
- Artist profile stored in Supabase.
- Release submissions with metadata, cover artwork, audio file, track details and destination preferences.
- Private Supabase Storage bucket for release assets.
- Artist-owned rows protected by Row Level Security.
- Protected administrator dashboard for reviewing all release submissions and changing review/delivery workflow statuses.
- Honest empty states for analytics, subscriptions and API access.

## Important distribution status
This site currently records release submissions and destination preferences only. **It does not deliver music to Spotify, Apple Music, Audiomack, Boomplay or any other store.** A distribution partner agreement and a verified partner integration are required before delivery can be enabled. No streams, royalties, payment plans or delivery confirmations are fabricated.

## Setup
1. Create a NEW Supabase project dedicated to MTunez Music Distribution. Do not reuse the Artist Platform database unless you intentionally want to combine security boundaries.
2. Open Supabase SQL Editor and run `supabase/schema.sql`.
3. In Supabase Authentication settings, enable email/password sign-in. Configure your production site URL and redirect URLs.
4. In `index.html`, replace `YOUR_SUPABASE_PROJECT_URL` and `YOUR_SUPABASE_ANON_KEY` with the project's Project URL and publishable/anon key. These are public client values; never put a service-role key in browser code.
5. Create your own artist account on the website using the email address that should receive administrator access.
6. In Supabase SQL Editor, grant admin access to that exact account by running the following statement and replacing the email:

   ```sql
   insert into public.admin_users (user_id)
   select id from auth.users where email = 'YOUR_ADMIN_EMAIL'
   on conflict (user_id) do nothing;
   ```

   Sign out and sign back in. The Admin item will appear in the dashboard. Do not add a public insert/update policy to `admin_users`; only the project owner should grant admin access.
7. Enable static hosting for this repository (GitHub Pages, Cloudflare Pages, or another static host) and set the site root to the repository root.

## Security notes
- Row Level Security is enabled for all artist-facing tables.
- The release-assets bucket is private; object paths are scoped to the authenticated user's UUID.
- Never expose the Supabase service-role key in the browser.
- Admin access is granted manually by the project owner through the Supabase SQL Editor. The browser cannot create or grant its own admin role.
- The Admin dashboard can update workflow statuses only for accounts listed in `admin_users`; artists can only read their own releases and cannot approve or mark releases delivered.
- Before public launch, add server-side validation for file codecs, artwork dimensions, release metadata and rights declarations; add malware scanning and abuse controls.

## Next integration gates
- Add stronger server-side audit logging and notification delivery for admin review actions.
- Select and contract with a distribution aggregator.
- Implement its authenticated server-side delivery API and signed webhook verification.
- Connect verified sales/streaming reports before enabling analytics or royalties.
- Connect a real payment provider before enabling subscriptions.
