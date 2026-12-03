# WhatsChat (Supabase edition, v3)

Realtime chat app: **Express API + Supabase** (Auth, Postgres, Realtime, Storage) with a modular vanilla-JS frontend.

## Architecture

```
Browser (ES modules)
 ├─ Supabase Auth ........ sign-up / sign-in / password reset (JWT)
 ├─ Express REST API ..... all reads & writes  (Authorization: Bearer <JWT>)
 ├─ Supabase Realtime .... live message/reaction/read events + typing + call signalling
 └─ Supabase Storage ..... direct upload via one-time signed URLs issued by the API

Express API (src/)
 routes -> validation (zod) -> services -> Supabase client *acting as the user*
                                           └─ Postgres RLS + RPC functions enforce access
```

Key design decisions
- **The API never uses the service-role key for user data.** Each request builds a Supabase client from the caller's JWT, so Row Level Security is the final authority. The optional service key is used for exactly one endpoint (username recovery).
- **Atomic server-side operations** in SQL (`get_or_create_dm`, `create_group`, `get_my_chats`, `mark_chat_read`) instead of multi-step client logic. Direct chats are unique per pair via `dm_key`.
- **Media stores object paths, not signed URLs.** Fresh signed URLs are generated on every read, so old attachments never expire. Storage RLS ties each object (`<chat>/<user>/<file>`) to chat membership.
- **Cursor pagination**, incremental realtime updates (no full reloads), unread counts, soft-deleted messages, relational replies, multi-emoji reactions.
- Hardening: `helmet` + strict CSP, rate limits (per IP and per user), zod validation on every input, request IDs + JSON logs, generic 500s, column-level grants, private Broadcast channels with RLS policies, MIME allow-list (no SVG/HTML).

## Project layout

```
server.js                 entry point, graceful shutdown
src/app.js                middleware stack, static files, routing
src/config/env.js         validated environment
src/middleware/           auth (JWT -> req.user, req.db), validate, rateLimit, errorHandler, requestContext
src/schemas/              zod request schemas
src/services/             auth, profile, chat, message, media business logic
src/routes/               thin HTTP layer
supabase/schema.sql       tables, RLS, RPCs, storage, realtime policies (idempotent)
public/                   index.html, css/, js/{main,api,auth,chats,messages,calls,...}.js
test/                     node:test unit tests
```

## Setup

1. Node.js 18.18+.
2. Create a Supabase project.
3. Run **`supabase/schema.sql`** in the SQL Editor (safe on a fresh project and on top of the previous version).
4. Auth settings: choose email-confirmation behaviour and add `http://localhost:3000` to **Redirect URLs** (needed for password reset).
5. `cp .env.example .env` and fill `SUPABASE_URL` + `SUPABASE_ANON_KEY`.
6. `npm install && npm start` -> http://localhost:3000

Optional: `SUPABASE_SERVICE_ROLE_KEY` (server only) enables *Forgot username*; `TURN_*` improves calls behind strict NATs. Docker: `docker build -t whatschat . && docker run --env-file .env -p 3000:3000 whatschat`.

## API (all under `/api`, JSON `{ data }` / `{ error: { code, message } }`)

| Method | Path | Purpose |
|---|---|---|
| GET | `/auth/username-available?username=` | public, rate-limited |
| POST | `/auth/recover-username` | needs service key, 5/hour/IP |
| GET / PATCH | `/me` | own profile |
| GET | `/me/config` | ICE servers, upload limit |
| GET | `/users?q=` | search people |
| GET | `/chats` | chat list with peer, last message, unread |
| POST | `/chats/direct` `{userId}` | get or create 1:1 chat |
| POST | `/chats/group` `{name, memberIds}` | create group |
| GET / PATCH | `/chats/:id` | details + members / rename (admin) |
| POST / DELETE | `/chats/:id/members`, `/chats/:id/members/:userId` | add / remove (admin) |
| POST | `/chats/:id/leave` | leave chat |
| GET / POST | `/chats/:id/messages` | page (`before`, `limit`) / send (text, reply, media) |
| POST | `/chats/:id/read` | mark all read |
| POST | `/chats/:id/uploads` | signed upload URL |
| GET / PATCH / DELETE | `/messages/:id` | fetch / edit / soft-delete |
| PUT | `/messages/:id/reactions` `{emoji}` | toggle reaction |
| GET | `/health` | liveness |

## Upgrading from v2
Re-run `schema.sql`. Existing chats, messages and users are kept; legacy direct chats are backfilled with `dm_key`. Attachments sent with v2 used expiring URLs and the old storage layout, so they will not load; new uploads work normally.

## Notes and limitations
- Calls are 1:1 and best-effort; add a TURN server for production. HTTPS is required for camera/mic outside localhost.
- "Forgot username" returns the username to whoever knows the email (strictly rate-limited). For production, deliver it by email through your own provider instead.
- The Supabase JS client is loaded from jsDelivr (pinned version). For production, self-host it and add Subresource Integrity.
- Realtime Authorization (private channels) must be available on your Supabase project; if not, typing indicators and calls degrade silently while messaging keeps working.
- `npm test` runs the unit tests (schemas and error mapping). There are no integration tests against a live Supabase project yet.

## Troubleshooting sign-in / sign-up
The sign-in screen now runs a setup check and shows the exact problem. Common messages:

| Message | Fix |
|---|---|
| "database is not set up" | Run `supabase/schema.sql` in the Supabase SQL Editor, then refresh |
| "SUPABASE_ANON_KEY ... invalid" | Copy the *anon public* key (Project Settings -> API) into `.env`, restart |
| "cannot reach Supabase" | Check `SUPABASE_URL` in `.env` and your internet connection |
| "Wrong email or password" | Create the account first, or use *Forgot password?* |
| "Please confirm your email" | Click the email link, or turn off *Confirm email* in Auth -> Providers -> Email while testing |
| "Too many attempts or emails sent" | Wait a few minutes; turn off email confirmation while testing |

The server refuses to start if `.env` still contains the `YOUR_PROJECT` placeholders.

## If the app seems stuck while starting
- A **loading screen** now shows while your session is restored. If something fails it shows the reason with **Retry** and **Sign out** buttons. The app never auto-reloads or auto-signs-out in a loop.
- The server distinguishes "your session is invalid" (401, you are sent to the login screen) from "the server cannot reach Supabase" (503, you stay signed in and can retry).
- On startup the server logs `setup_check_ok` or `setup_check_failed` with a hint. Look at the terminal first.
- Realtime features (typing, calls) stop retrying quietly if their channel is unavailable; messaging keeps working.

## Password reset
1. In Supabase -> Authentication -> URL Configuration add `http://localhost:3000` to **Redirect URLs** (and set Site URL to the same).
2. Request the link from the app and open the email link **in the same browser**, using the same address you use for the app (`localhost`, not `127.0.0.1`).
3. The app verifies the link first, then shows the new-password form. Links are single-use and expire; if you see "reset link has expired", request a new one. (Some email scanners open links automatically and use them up.)

## Resetting test users / email rate limits
- Delete users in Supabase -> Authentication -> Users (or `delete from auth.users where email = '...';`). With the current schema this cascades to the profile, memberships and messages. Re-run `schema.sql` once if deletion fails with a foreign-key error.
- Deleting users does **not** reset Supabase's email rate limit. For testing, turn off *Confirm email* (Auth -> Providers -> Email) or create users with *Add user -> Auto Confirm*. For real use, configure a custom SMTP provider.

## "You do not have access to this resource"
In development the message now ends with the database's real reason, e.g. `(permission denied for table messages)` or `(new row violates row-level security policy ...)`. The same detail is logged by the server as `forbidden_by_database`. Typical fixes: re-run `supabase/schema.sql` completely, sign out and back in, and make sure you are a member of the chat you are acting on.
#   w h a t s a p p _ c l o n e  
 