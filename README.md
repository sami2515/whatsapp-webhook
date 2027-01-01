# TestTayar Admin

React dashboard, Express API, MongoDB storage, Socket.io live updates, and Meta WhatsApp Cloud API sending.

## Backend configuration

Install backend dependencies with `cd backend && npm install`. Copy `backend/.env.example` to `backend/.env` and set:

- `MONGO_URI`: MongoDB connection string.
- `WHATSAPP_TOKEN`: Meta access token with WhatsApp messaging permission.
- `PHONE_NUMBER_ID`: the **Phone Number ID** from Meta API Setup (not the displayed phone number).
- `WHATSAPP_MESSAGING_ACCOUNT_ID`: the Messaging Account ID (or legacy WABA ID) that owns the templates. The token also needs `whatsapp_business_management` for template sync.
- `WEBHOOK_VERIFY_TOKEN`: a secret you choose; enter the same value in Meta's webhook configuration.
- `GRAPH_API_VERSION`: Graph API version supported by your Meta app.
- `META_APP_ID`: the Meta app's App ID. Required for profile pictures and template sample images. The access token must be authorized for uploads on that app.
- `NODE_ENV=production`, `DASHBOARD_PASSWORD` and `DASHBOARD_ORIGINS`: protect the API and Socket.io on the VPS. Set the backend password before rollout and list the allowed frontend origins as comma separated HTTPS origins, with no trailing slash. Server protection is on by default. Set `NODE_ENV=development` only for local development. Business management endpoints require the backend password in all environments. Vercel Password Protection remains the separate deployment gate. Remove any legacy `VITE_DASHBOARD_PASSWORD` from the frontend build configuration.
- `META_APP_SECRET`: required in production to verify Meta webhook signatures. If you use a custom forwarder, set `FORWARDER_TOKEN` and have that client send it as `X-Forwarder-Token`.

Start the API with `npm start` from `backend/`. Keep the Meta token on the backend. When defined in `backend/.env`, the dashboard password, Meta token, sender ID, messaging account ID and Graph API version take precedence over stale PM2 environment values.

## Frontend configuration

Install frontend dependencies with `npm install`, then use `npm run dev` or `npm run build`.

- `VITE_API_BASE_URL`: full backend API base URL such as `https://api.example.com/api/messages`, or leave unset when your host proxies `/api/messages` to Express.
- `VITE_SOCKET_URL`: public HTTPS origin of the Express/Socket.io server, such as `https://api.example.com`. Proxy `/socket.io/` through to Express with the WebSocket upgrade headers intact. The `/api` rewrite in `vercel.json` only handles API requests.

Both values are embedded when Vite builds the frontend, so rebuild and redeploy after changing them. Point the Vercel API rewrite at the same HTTPS backend or set `VITE_API_BASE_URL` to its HTTPS API base. Remove the old plaintext proxy route and restrict public access to VPS port 5000 after the HTTPS reverse proxy is working. Point Meta directly at the signed HTTPS webhook on the VPS so the Vercel login does not interrupt delivery. For local development Vite proxies `/api` to port 5000 and connects directly to Socket.io on that port.

The production deployment at `whatsapp-webhook-three-ashy.vercel.app` rewrites `/api` to the VPS over HTTPS and connects to Socket.io directly at that HTTPS origin. Nginx proxies both paths to Express on loopback port 5000. Certbot manages the short-lived Let's Encrypt IP certificate and reloads Nginx after renewal. Keep port 80 available for the ACME challenge and port 443 available for HTTPS. To check renewal on the VPS, run `sudo /snap/bin/certbot renew --dry-run`.

## Meta webhook

Configure the callback URL as `https://YOUR_BACKEND/api/messages/webhook` (the `/api/whatsapp/webhook` alias also works). Subscribe to the WhatsApp `messages` field for inbound messages and delivery receipts. Subscribe to `message_template_status_update` and other template update fields available to the app for immediate catalog refresh. The open Templates screen also refreshes every minute and has a manual sync button. Messages sent by this dashboard and messages delivered to its webhook appear in the inbox.

The dashboard sends free-form replies through `POST /api/messages/messages`. Use an approved template outside the 24-hour reply window. One tick means Meta accepted the send request. Two ticks require a delivered or read status webhook. The inbox shows **Live sync** when Socket.io connects and **Auto refresh** when the API is reachable and polling is in use. Chat history refreshes every 10 seconds while visible and when a client reconnects.

The template library lists all pages from Meta. Create a utility or marketing template with text, positional variables, quick replies and an optional sample picture, then submit it for review. The composer supports text variables, JPG/PNG uploads for image headers, media headers via HTTPS links, quick reply payloads and URL buttons. Specialized formats such as Flows, catalog and authentication templates can be viewed when returned by Meta, with sending unavailable in this release.

Use **Business** to see the configured number, quality rating, public profile, incoming webhook activity and seven days of inbox counts. The profile editor updates the public description, email, address, websites and profile picture. Chat pictures and template header pictures upload directly to Meta. Opening chat attachments requires dashboard access and depends on Meta's media retention. Previously stored Cloudinary links continue to work while those files are available.

## Workspace operations

- **Templates:** edit the body, footer, and review image of eligible Utility and Marketing templates. Template identity and body variables stay fixed during this revision. Meta controls review and approval.
- **Attachments:** send JPG/PNG images, MP3/M4A/Ogg Opus audio, MP4 video and PDF documents. Images have a 5 MB limit. The workspace caps other attachments at 16 MB. Use the direct HTTPS API origin for larger uploads.
- **Contacts:** organize saved contacts with tags, assignee labels and internal notes. Record the source of a contact's campaign opt-in. An inbound STOP or unsubscribe request withdraws campaign consent.
- **Campaigns:** paste up to 200 distinct WhatsApp numbers separated by commas or new lines, or select a tag. The preview deduplicates numbers and shows which lacked opt-in. Select an approved template and schedule it in the browser's local timezone. The worker checks consent and template approval again before sending. Pause, resume or cancel pending recipients from the dashboard. A send with an uncertain result is marked for review and is not automatically retried.
- **Automations:** enable an exact keyword or after-hours reply. A rule can respond once per contact per UTC day after a recent inbound message. AGENT or HUMAN flags the contact with `needs-agent` and pauses automated replies to that contact until the tag is cleared.

Set `OUTBOUND_WORKER_ENABLED=true` on the VPS to execute scheduled campaigns and enabled rules. The worker also requires the dashboard password and Meta app secret. Keep the PM2 process and MongoDB online and verify a single opted-in test recipient before scheduling a wider audience. System users, verification and billing links in **Business** open the relevant Meta setup screens.

## First release rollout

1. Back up the running configuration and deploy the backend code with its root `shared/` directory, then restart `whatsapp-bot` through PM2. Apply the server settings above before switching over the frontend.
2. Configure the HTTPS API and Socket.io origin and rebuild the Vercel frontend.
3. Open **Templates → Sync templates** and check an approved template from the intended account. Send one reply and one approved template to a designated test contact. Verify sent, delivered and read receipts where available.
4. Open the same conversation in a second tab. Verify new inbound messages, reconnect catch-up, unread counts and pagination. Pause the socket temporarily and confirm the API can still refresh the open inbox.

## TestTayar Study Help rollout

The WhatsApp Study Help switch is off by default. The bot accepts signed inbound `messages` for the configured sender and checks the displayed business number as well as `PHONE_NUMBER_ID`. The human support link opens a separate WhatsApp chat. In the dashboard, **Needs reply** includes handoffs even after an operator reads them. **Take over**, **Pause bot**, **Resolve**, and **Resume bot** control automated replies. Resuming applies to new inbound messages.

1. On TestTayar, apply `094_whatsapp_account_links.sql` through its migration runner and verify the bridge in staging. Set the same randomly generated, at least 32-character `WHATSAPP_BRIDGE_SECRET` on both servers. Keep the bridge secret, `META_APP_SECRET`, and `WHATSAPP_TOKEN` in server configuration.
2. On the WhatsApp host, set `TESTTAYAR_BASE_URL`, `PHONE_NUMBER_ID`, `META_APP_SECRET`, `WHATSAPP_TOKEN`, `DASHBOARD_PASSWORD`. Study Help can run its own reply queue with `TESTTAYAR_STUDY_HELP_ENABLED=1`. Keep `OUTBOUND_WORKER_ENABLED` at its existing value for campaigns and other automations. Production uses the HTTPS TestTayar origin. The existing Meta callback remains the signed VPS webhook. The worker needs MongoDB and its unique indexes, including the existing outbound `sourceEvent` index and the link-code TTL index.
3. With Meta operator authorization, validate [the static Flow](docs/testtayar-study-help.flow.json) in WhatsApp Manager. Verify business and phone eligibility and publish it before setting `TESTTAYAR_FLOW_ID`. The bot starts with a native list, falls back to the published Flow if configured, and finally uses the numbered menu if the interactive options are rejected. The official Android download link is always shown. Set `TESTTAYAR_UPTODOWN_URL` only after confirming the official TestTayar store listing.
4. On authorized staging, use a designated number to test the menu, search, account linking, number change/unlink, protected results, handoff and receipts. Verify the new inbox controls in the Vercel deployment that points to that backend. Enable `TESTTAYAR_STUDY_HELP_ENABLED` on the WhatsApp host only for the intended rollout. Enable `WHATSAPP_SUPPORT_ENABLED` on TestTayar after the WhatsApp number is serving the bot.

Local fixtures run with `node --test backend/tests/studyHelp.test.js`. Private bridge results are rendered for the live reply and replaced in the inbox with an audit label. Link codes stay redacted in the transcript. A valid code can be held encrypted for at most five minutes for queue processing and is removed after the attempt. Check a job marked **review** before attempting a manual resend. The worker does not retry an uncertain Meta send.
