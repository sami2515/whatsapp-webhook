# WhatsApp Live

React dashboard, Express API, MongoDB storage, Socket.io live updates, and Meta WhatsApp Cloud API sending.

## Backend configuration

Install backend dependencies with `cd backend && npm install`. Copy `backend/.env.example` to `backend/.env` and set:

- `MONGO_URI`: MongoDB connection string.
- `WHATSAPP_TOKEN`: Meta access token with WhatsApp messaging permission.
- `PHONE_NUMBER_ID`: the **Phone Number ID** from Meta API Setup (not the displayed phone number).
- `WEBHOOK_VERIFY_TOKEN`: a secret you choose; enter the same value in Meta's webhook configuration.
- `GRAPH_API_VERSION`: Graph API version supported by your Meta app.
- Cloudinary credentials: required to send images by public HTTPS link.

Start the API with `npm start` from `backend/`. Keep the token on the backend; never put it in a `VITE_` variable.

## Frontend configuration

Install frontend dependencies with `npm install`, then use `npm run dev` or `npm run build`.

- `VITE_API_BASE_URL`: full backend API base URL such as `https://api.example.com/api/messages`, or leave unset when your host proxies `/api/messages` to Express.
- `VITE_SOCKET_URL`: public origin of the Express/Socket.io server, such as `https://api.example.com`. Set this when the frontend is hosted separately. The `/api` rewrite in `vercel.json` does not provide the Socket.io connection.

Both values are embedded when Vite builds the frontend, so rebuild and redeploy after changing them. Use an HTTPS backend origin when the frontend runs over HTTPS.

## Meta webhook

Configure the callback URL as `https://YOUR_BACKEND/api/messages/webhook` (the `/api/whatsapp/webhook` alias also works). Subscribe to the WhatsApp `messages` field. Meta sends incoming messages and outbound delivery receipts to this endpoint. A direct send from the Meta API Setup or Postman does not automatically create a dashboard message; this dashboard stores messages it sends itself and incoming webhook messages.

The dashboard sends free-form replies through `POST /api/messages/messages`. Meta may reject a free-form message outside the customer service window; use an approved template when required. The first tick means Meta accepted the send request. Two ticks require a `delivered` or `read` status webhook. The `Live updates` badge describes the Socket.io connection, not WhatsApp delivery; chat history also refreshes every 10 seconds when that connection is unavailable.

If `WHATSAPP_TOKEN` or `PHONE_NUMBER_ID` is missing, sending returns an error instead of creating a misleading local message.
