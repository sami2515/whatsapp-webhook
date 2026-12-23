import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { parsed } = dotenv.config({ path: path.join(backendDir, '.env') });

// Use the VPS file for these settings when PM2 retains a previous value.
for (const key of ['WHATSAPP_TOKEN', 'PHONE_NUMBER_ID', 'WHATSAPP_MESSAGING_ACCOUNT_ID', 'GRAPH_API_VERSION', 'DASHBOARD_PASSWORD']) {
    if (Object.hasOwn(parsed || {}, key)) process.env[key] = parsed[key];
}
