# Droply
https://droply1.vercel.app/

Droply shares files and text without an account. Send a drop and share its four-digit pickup code or QR link. Drops expire after 5 minutes by default. The sender can extend the lifetime to 30 minutes total or delete the drop early. Each drop supports up to 20 files totaling 50,000,000 bytes and up to 1,000,000 whitespace-separated words of text.

## Run locally

Install Node.js 24.x and npm, and create an Upstash Redis database for development. Copy `.env.example` to `.env.local` in the project root and fill in the database's REST URL and read/write REST token. On Windows PowerShell use `Copy-Item .env.example .env.local`. On macOS or Linux use `cp .env.example .env.local`. Keep the token server-side and store it in the ignored `.env.local` file.

Run these commands from the project root.

```sh
npx vercel login
npx vercel link
npx vercel dev
```

Select a development project when prompted. Open the local URL printed by the CLI, usually http://localhost:3000. Vercel Dev serves the frontend and handles requests to `/api/drop`. No application dependencies or build step are required.

To check the setup, send a short message, open the pickup link in another tab, and verify that the message appears. Delete the drop from the sender tab and reload the pickup link to verify that it is unavailable.

## Repository layout

| Path | Purpose |
| --- | --- |
| `public/` | Browser interface, styles, icons, and QR encoder |
| `api/drop.js` | Transfer API backed by Upstash Redis |
| `package.json` | Project metadata and Node.js runtime version |
| `vercel.json` | Static output directory and response headers |
| `.env.example` | Server-side environment variable template |

## Deploy on Vercel

Import this repository into a Vercel project. The included configuration selects the Other framework preset and the `public` output directory. Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in the project environment and deploy. Existing projects can use `KV_REST_API_URL` and `KV_REST_API_TOKEN` instead.

## Transfer behavior

The browser splits files into 720,000-byte chunks to fit function request and response limits. Files, text and metadata have Redis TTLs. An unpublished upload expires after 15 minutes. Finalization checks every chunk, reserves a code atomically, and starts the selected lifetime. Extensions atomically update the metadata, code and every chunk to the same deadline. Code lookup and drop creation have per-IP limits. Sharing details appear in the Send card. The Receive card displays text and files in place. Long text uses separate chunks of 240,000 UTF-16 code units, with word counts checked across chunk boundaries before publication.

Anyone with a pickup code or link can read the contents. Manually entered codes have 10,000 possible values. QR links include a random 192-bit identifier in their URL fragment and stay bound to the original drop even after a short code is reused. A separate random owner token authorizes early deletion. Deleting or expiring a drop cannot revoke copies that recipients have already saved.

QR encoding runs in the browser using Kazuhiko Arase's MIT-licensed QRCode for JavaScript. See the notice in public/qr.js. Monitor storage and transfer quotas in Upstash and Vercel.
