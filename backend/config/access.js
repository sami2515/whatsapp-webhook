import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

function matches(actual, expected) {
    if (!expected || typeof actual !== 'string') return false;
    const hash = value => createHash('sha256').update(value).digest();
    return timingSafeEqual(hash(actual), hash(expected));
}

const development = () => process.env.NODE_ENV === 'development';

export function dashboardAllowed(password) {
    const configured = process.env.DASHBOARD_PASSWORD;
    return configured ? matches(password, configured) : development();
}

export function requireDashboard(req, res, next) {
    res.set('Cache-Control', 'no-store');
    if (!development() && !process.env.DASHBOARD_PASSWORD) {
        return res.status(503).json({ error: 'Configure DASHBOARD_PASSWORD on the backend to open the workspace.' });
    }
    if (dashboardAllowed(req.get('x-dashboard-password'))) return next();
    res.status(401).json({ error: 'Enter your dashboard password.' });
}

export function requireManagement(req, res, next) {
    if (!process.env.DASHBOARD_PASSWORD) {
        return res.status(503).json({ error: 'Configure DASHBOARD_PASSWORD on the backend to use business management.' });
    }
    requireDashboard(req, res, next);
}

export function allowedOrigin(origin) {
    if (!origin) return true;
    const origins = (process.env.DASHBOARD_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
    if (origins.length) return origins.includes(origin);
    return development();
}

export function verifyWebhook(req, res, next) {
    if (Array.isArray(req.body?.entry) || req.body?.object === 'whatsapp_business_account') {
        const secret = process.env.META_APP_SECRET;
        if (!secret) {
            if (development()) return next();
            return res.status(503).json({ error: 'Configure the Meta app secret.' });
        }
        const signature = createHmac('sha256', secret).update(req.rawBody || Buffer.alloc(0)).digest('hex');
        if (matches(req.get('x-hub-signature-256'), `sha256=${signature}`)) {
            req.verifiedMetaWebhook = true;
            return next();
        }
    } else {
        const token = process.env.FORWARDER_TOKEN;
        const developmentForwarder = !token && !process.env.META_APP_SECRET && development();
        if (developmentForwarder || matches(req.get('x-forwarder-token'), token)) return next();
    }
    res.status(403).json({ error: 'Webhook authentication failed.' });
}
