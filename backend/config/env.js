import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { parsed } = dotenv.config({ path: path.join(backendDir, '.env') });

// PM2 can retain older environment values across restarts. Keep these Meta
// credentials together when the VPS explicitly sets them in backend/.env.
for (const key of ['WHATSAPP_TOKEN', 'PHONE_NUMBER_ID', 'WHATSAPP_MESSAGING_ACCOUNT_ID', 'GRAPH_API_VERSION']) {
    if (Object.hasOwn(parsed || {}, key)) process.env[key] = parsed[key];
}
