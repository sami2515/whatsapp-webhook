import Message from '../models/Message.js';
import { apiError, createMetaTemplate, findMetaTemplate, getBusinessProfile, getMetaPhone, updateBusinessProfile, updateMetaTemplate } from '../services/metaWhatsApp.js';

function failure(res, error, fallback) {
    console.error(fallback, error.status || 500);
    res.status(error.status || 500).json({ error: error.status ? error.message : fallback });
}

function textField(value, label, limit) {
    if (typeof value !== 'string' || value.trim().length > limit) {
        throw apiError(400, `${label} must have at most ${limit} characters.`);
    }
    return value.trim();
}

export async function businessOverview(req, res) {
    const start = new Date(Date.now() - 7 * 86400000);
    const [phone, profile, metrics, lastIncoming] = await Promise.allSettled([
        getMetaPhone(),
        getBusinessProfile(),
        Message.aggregate([
            { $match: { deletedAt: null, timestamp: { $gte: start } } },
            { $group: { _id: { direction: '$direction', status: '$status' }, count: { $sum: 1 } } }
        ]),
        Message.findOne({ direction: 'incoming', deletedAt: null }).sort({ timestamp: -1 }).select('timestamp').lean()
    ]);
    const results = { phone, profile, metrics, lastIncoming };
    const errors = Object.fromEntries(Object.entries(results).filter(([, result]) => result.status === 'rejected')
        .map(([name, result]) => [name, result.reason.status ? result.reason.message : 'Data unavailable.']));
    const stats = metrics.status === 'fulfilled' ? { received: 0, outgoing: 0, delivered: 0, read: 0, failed: 0 } : null;
    for (const row of metrics.value || []) {
        if (row._id.direction === 'incoming') stats.received += row.count;
        if (row._id.direction !== 'outgoing') continue;
        stats.outgoing += row.count;
        if (row._id.status === 'read') stats.read += row.count;
        if (['read', 'delivered'].includes(row._id.status)) stats.delivered += row.count;
        if (row._id.status === 'failed') stats.failed += row.count;
    }
    res.json({
        phone: phone.value,
        profile: profile.value,
        stats,
        messagingAccountId: process.env.WHATSAPP_MESSAGING_ACCOUNT_ID || process.env.WABA_ID || '',
        configuration: {
            appIdConfigured: /^\d+$/.test(process.env.META_APP_ID?.trim() || ''),
            webhookSigning: Boolean(process.env.META_APP_SECRET),
            lastMetaWebhookAt: req.app.locals.lastMetaWebhookAt || null,
            lastIncomingAt: lastIncoming.value?.timestamp || null
        },
        errors
    });
}

export async function saveBusinessProfile(req, res) {
    try {
        const fields = {};
        const editable = { about: 139, address: 256, description: 512, email: 128 };
        for (const [name, limit] of Object.entries(editable)) {
            if (req.body[name] !== undefined) fields[name] = textField(req.body[name], name, limit);
        }
        if (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email)) throw apiError(400, 'Enter a valid business email.');
        if (req.body.websites !== undefined) {
            const raw = textField(req.body.websites, 'Websites', 520);
            fields.websites = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
            if (fields.websites.length > 2 || fields.websites.some(value => !validWebsite(value))) {
                throw apiError(400, 'Enter up to two valid website URLs, one per line.');
            }
        }
        if (!Object.keys(fields).length && !req.file) throw apiError(400, 'Choose a profile change.');
        await updateBusinessProfile(fields, req.file);
        res.json({ success: true });
    } catch (error) {
        failure(res, error, 'Unable to save WhatsApp Business profile.');
    }
}

function validWebsite(value) {
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && Boolean(url.hostname) && !url.username && !url.password;
    } catch {
        return false;
    }
}

export async function submitTemplate(req, res) {
    try {
        const input = req.body;
        const name = textField(input.name, 'Template name', 512);
        const language = textField(input.language, 'Language code', 12);
        const body = textField(input.body, 'Template body', 1024);
        const footer = textField(input.footer ?? '', 'Footer', 60);
        if (!/^[a-z0-9_]+$/.test(name) || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(language)) {
            throw apiError(400, 'Use a lowercase template name with underscores and a Meta language code such as en_US.');
        }
        if (!['UTILITY', 'MARKETING'].includes(input.category)) throw apiError(400, 'Choose Utility or Marketing.');
        if (!body) throw apiError(400, 'Enter the template body.');
        const variables = [...new Set([...body.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map(match => match[1]))];
        variables.sort((a, b) => Number(a) - Number(b));
        if (variables.some((variable, index) => variable !== String(index + 1))) {
            throw apiError(400, 'Use sequential body variables such as {{1}} and {{2}}.');
        }
        const examples = textField(input.examples ?? '', 'Examples', 2000).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        if (examples.length !== variables.length) throw apiError(400, 'Enter one example per body variable, in order.');
        const components = [{ type: 'BODY', text: body, ...(variables.length ? { example: { body_text: [examples] } } : {}) }];
        if (footer) components.push({ type: 'FOOTER', text: footer });
        const labels = textField(input.quickReplies ?? '', 'Quick replies', 80).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        if (labels.length > 3 || labels.some(label => label.length > 25)) {
            throw apiError(400, 'Enter up to three quick replies of 25 characters each.');
        }
        if (labels.length) components.push({ type: 'BUTTONS', buttons: labels.map(text => ({ type: 'QUICK_REPLY', text })) });
        const result = await createMetaTemplate({ name, language, category: input.category, components }, req.file);
        req.app.get('io')?.emit('templates_updated');
        res.status(201).json({ id: result.id, status: result.status, name });
    } catch (error) {
        failure(res, error, 'Unable to submit the template for Meta review.');
    }
}

export async function reviseTemplate(req, res) {
    try {
        const { name, language } = req.body;
        if (typeof name !== 'string' || typeof language !== 'string') throw apiError(400, 'Choose a template and language.');
        const template = await findMetaTemplate(name, language);
        if (template.id !== req.params.id) throw apiError(404, 'Template ID does not match this messaging account.');
        if (!['UTILITY', 'MARKETING'].includes(template.category) || !['APPROVED', 'REJECTED', 'PAUSED'].includes(template.status)) {
            throw apiError(409, 'This template type or review status cannot be edited here.');
        }
        const editableTypes = ['HEADER', 'BODY', 'FOOTER', 'BUTTONS'];
        const safeButtons = ['QUICK_REPLY', 'URL', 'PHONE_NUMBER'];
        if (template.components?.some(component => !editableTypes.includes(component.type) ||
            (component.buttons || []).some(button => !safeButtons.includes(button.type)))) {
            throw apiError(409, 'This template has a specialized component that requires WhatsApp Manager.');
        }
        const components = structuredClone(template.components || []);
        const body = components.find(component => component.type === 'BODY');
        if (!body?.text) throw apiError(409, 'This template has no editable body.');
        const nextBody = textField(req.body.body, 'Template body', 1024);
        const nextFooter = textField(req.body.footer ?? '', 'Footer', 60);
        const variables = text => [...new Set(
            [...text.matchAll(/{{\s*([^{}]+?)\s*}}/g)].map(match => match[1])
        )].sort().join('|');
        if (!nextBody || variables(nextBody) !== variables(body.text)) {
            throw apiError(400, 'Keep the existing variable names in this revision.');
        }
        body.text = nextBody;
        const footer = components.find(component => component.type === 'FOOTER');
        if (footer && !nextFooter) components.splice(components.indexOf(footer), 1);
        else if (footer) footer.text = nextFooter;
        else if (nextFooter) {
            const buttons = components.findIndex(component => component.type === 'BUTTONS');
            components.splice(buttons < 0 ? components.length : buttons, 0, { type: 'FOOTER', text: nextFooter });
        }
        await updateMetaTemplate(template.id, components, req.file);
        req.app.get('io')?.emit('templates_updated');
        res.json({ name: template.name, status: 'REVIEW_REQUESTED' });
    } catch (error) {
        failure(res, error, 'Unable to submit template changes for review.');
    }
}
