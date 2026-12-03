# Deploy WhatsChat

WhatsChat needs its Express API as well as its browser files. GitHub Pages can only host static files, so it cannot run this app by itself. Use the included `render.yaml` to deploy the existing Node server with minimal code changes.

## Deploy on Render

1. Push this repository to GitHub, then sign in to [Render](https://render.com/) and choose **New → Blueprint**.
2. Connect `Nihitha2528/whatsapp_clone` and deploy the blueprint. Render reads `render.yaml` and creates the web service.
3. In the new service's **Environment** settings, enter `SUPABASE_URL` and `SUPABASE_ANON_KEY` from Supabase → **Project Settings → API**. Save the changes and wait for the service to redeploy.
4. Open the Render service's `https://…onrender.com` URL. The `/health` endpoint should return JSON with `"ok":true`.
5. In Supabase → **Authentication → URL Configuration**, set **Site URL** to that Render URL and add it to **Redirect URLs**. If using password-reset links, add the app's reset callback URL as well, preserving its path and query parameters.
6. Run `supabase/schema.sql` in the Supabase SQL Editor if you have not already created the app's tables and policies.

The `SUPABASE_SERVICE_ROLE_KEY` is optional and is only needed for the README's username-recovery feature. If you use it, enter it in Render's environment settings—never commit it to GitHub or expose it in browser code. Do not put secrets in `render.yaml`.

The service uses the free Render plan by default; free instances may take a little while to wake after inactivity. This deploys the Node API and frontend together, so frontend `/api` requests remain same-origin.
