import axios from 'axios';

const home = 'https://testtayar.pk';
const privateActions = new Set(['verify', 'progress', 'certificates']);

export function bridgeSettings() {
    const secret = process.env.WHATSAPP_BRIDGE_SECRET;
    const raw = process.env.TESTTAYAR_BASE_URL || home;
    const base = new URL(raw);
    if (base.protocol !== 'https:' || base.username || base.password || base.pathname !== '/' || base.search || base.hash ||
        (process.env.NODE_ENV === 'production' && base.origin !== home) || !secret || secret.length < 32) {
        throw new Error('Invalid TestTayar bridge configuration');
    }
    return { base, secret };
}

export async function callBridge(body, timeout = 5000) {
    const { base, secret } = bridgeSettings();
    if (privateActions.has(body.action) && !/^[1-9]\d{7,14}$/.test(body.sender || '')) {
        throw new Error('Missing verified WhatsApp sender');
    }
    const deadline = Date.now() + timeout;
    for (let attempt = 0; attempt < (body.action === 'verify' ? 1 : 2); attempt++) {
        const remaining = deadline - Date.now();
        if (remaining < 100) break;
        try {
            const response = await axios.post(new URL('/api/integrations/whatsapp', base).href, body, {
                headers: { Authorization: `Bearer ${secret}`, 'Cache-Control': 'no-store' },
                timeout: Math.min(remaining, 2400),
                maxRedirects: 0, maxContentLength: 128 * 1024, validateStatus: () => true
            });
            if (response.status === 200 && response.data && typeof response.data === 'object' && !Array.isArray(response.data)) {
                return { data: response.data };
            }
            if (response.status === 400) return { error: 'input' };
            if (response.status === 401) return { error: 'configuration' };
            if (response.status < 500) break;
        } catch {
            // Never log a request, which may contain the bridge secret or a link code.
        }
    }
    return { error: 'unavailable' };
}

export function testTayarUrl(value) {
    if (typeof value !== 'string') return '';
    try {
        const { base } = bridgeSettings();
        const url = value.startsWith('/') && !value.startsWith('//') ? new URL(value, base) : new URL(value);
        const allowed = new Set([home, base.origin]);
        return allowed.has(url.origin) && !url.username && !url.password ? url.href : '';
    } catch {
        return '';
    }
}


export async function getStudyQuestions(subject) {
    if (typeof subject !== 'string' || !/^[a-z][a-z-]{1,40}$/.test(subject)) return [];
    const url = new URL('/api/mobile/mcqs/questions', home);
    url.search = new URLSearchParams({ subject, limit: '2' }).toString();
    const response = await axios.get(url.href, { timeout: 3500, maxRedirects: 0, maxContentLength: 65536 });
    const questions = response.data?.questions;
    if (!Array.isArray(questions)) return [];
    return questions.slice(0, 2).flatMap(item => {
        const answer = item?.options?.[item.correctIndex];
        return typeof item?.question === 'string' && typeof answer === 'string'
            ? [{ question: item.question, answer, explanation: item.explanation }] : [];
    });
}
