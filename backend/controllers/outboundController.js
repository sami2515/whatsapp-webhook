import mongoose from 'mongoose';
import Contact from '../models/Contact.js';
import Message from '../models/Message.js';
import Plan from '../models/OutboundPlan.js';
import Rule from '../models/AutomationRule.js';
import { apiError } from '../services/metaWhatsApp.js';
import { escalationWords, normalizeKeyword, prepareCampaignTemplate, workerEnabled } from '../services/outboundQueue.js';

const day = 86400000;
const maxRecipients = 200;

function pastedRecipients(input) {
    if (typeof input !== 'string' || input.length > 12000) throw apiError(400, 'Paste up to 200 WhatsApp numbers.');
    const entries = input.split(/[,\n\r]+/).map(value => value.trim()).filter(Boolean);
    const numbers = new Set();
    for (const entry of entries) {
        const number = entry.replace(/[+\s()-]/g, '');
        if (!/^\+?[\d\s()-]+$/.test(entry) || !/^[1-9]\d{7,14}$/.test(number)) {
            throw apiError(400, 'Use numbers with a country code, such as +923123456781, separated by commas or new lines.');
        }
        numbers.add(number);
    }
    if (!numbers.size || numbers.size > maxRecipients) throw apiError(400, 'Paste between 1 and 200 distinct numbers.');
    return [...numbers];
}

function inputText(value, label, limit) {
    if (typeof value !== 'string' || !value.trim() || value.length > limit) throw apiError(400, `Enter ${label}, up to ${limit} characters.`);
    return value.trim();
}

const action = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) {
        res.status(error.status || 500).json({ error: error.status ? error.message : 'Unable to complete the workspace action.' });
    }
};

function objectId(value) {
    if (!mongoose.isObjectIdOrHexString(value)) throw apiError(400, 'Invalid record ID.');
    return value;
}

export const listCampaigns = action(async (req, res) => {
    const campaigns = await Plan.find({ kind: 'campaign' }).select('-values -sourceKey').sort({ createdAt: -1 }).limit(30).lean();
    const ids = campaigns.flatMap(plan => plan.recipients.map(job => job.messageId).filter(Boolean));
    const messages = await Message.find({ messageId: { $in: ids } }).select('messageId status deliveryError').lean();
    const delivery = new Map(messages.map(message => [message.messageId, message]));
    res.json({ workerEnabled: workerEnabled(), campaigns: campaigns.map(plan => {
        return { ...plan, recipients: plan.recipients.map(job => {
            const message = delivery.get(job.messageId);
            return { ...job, delivery: message?.status, deliveryError: message?.deliveryError };
        }) };
    }) });
});

export const createCampaign = action(async (req, res) => {
    const name = inputText(req.body.name, 'a campaign name', 100);
    const pasted = req.body.numbers !== undefined;
    const numbers = pasted ? pastedRecipients(req.body.numbers) : [];
    const tag = pasted ? undefined : inputText(req.body.tag, 'a recipient tag', 36).toLowerCase();
    const templateName = inputText(req.body.templateName, 'a template', 512);
    const language = inputText(req.body.language, 'a template language', 15);
    const values = req.body.values ?? {};
    if (!values || typeof values !== 'object' || Array.isArray(values) ||
        Object.values(values).some(value => typeof value !== 'string' || value.length > 1024)) throw apiError(400, 'Enter valid template values.');
    const audience = pasted ? { phone: { $in: numbers } } : { tags: tag, phone: /^\d{8,15}$/ };
    const contacts = await Contact.find({ consent: 'opted_in', ...audience }).select('phone name')
        .sort({ phone: 1 }).limit(maxRecipients + 1).lean();
    if (!contacts.length) throw apiError(400, pasted ? 'None of the pasted numbers have recorded opt-in.' : 'No opted-in contacts have that tag.');
    if (contacts.length > maxRecipients) throw apiError(400, 'A campaign supports up to 200 contacts. Use a more specific audience.');
    const eligible = new Set(contacts.map(contact => contact.phone));
    const { fingerprint, preview } = await prepareCampaignTemplate(templateName, language, values);
    const plan = await Plan.create({
        kind: 'campaign', name, state: 'draft',
        template: { name: templateName, language, fingerprint }, values, previewText: preview,
        excluded: pasted ? numbers.filter(number => !eligible.has(number)) : undefined,
        recipients: contacts.map(contact => ({ phone: contact.phone, name: contact.name }))
    });
    res.status(201).json(plan);
});

export const changeCampaign = action(async (req, res) => {
    const id = objectId(req.params.id);
    const transition = req.body.action;
    const filters = { _id: id, kind: 'campaign' };
    const fields = {};
    const now = Date.now();
    let queueFilter;
    switch (transition) {
        case 'schedule': {
            if (!workerEnabled()) throw apiError(503, 'Enable the outbound worker on the backend before scheduling.');
            const runAt = new Date(req.body.runAt);
            if (typeof req.body.runAt !== 'string' || !Number.isFinite(runAt.getTime()) ||
                runAt.getTime() < now - 60000 || runAt.getTime() > now + 90 * day) {
                throw apiError(400, 'Choose a time within the next 90 days.');
            }
            filters.state = 'draft';
            const draft = await Plan.findOne(filters).select('template values').lean();
            if (!draft) throw apiError(409, 'Only a draft campaign can be scheduled.');
            await prepareCampaignTemplate(draft.template.name, draft.template.language, draft.values || {}, draft.template.fingerprint);
            fields.state = 'scheduled';
            fields.runAt = runAt;
            fields.expiresAt = new Date(runAt.getTime() + day);
            break;
        }
        case 'pause':
            filters.state = 'scheduled';
            fields.state = 'paused';
            break;
        case 'resume':
            if (!workerEnabled()) throw apiError(503, 'Enable the outbound worker before resuming.');
            filters.state = 'paused';
            filters.expiresAt = { $gt: new Date() };
            fields.state = 'scheduled';
            break;
        case 'cancel':
            filters.state = { $in: ['draft', 'scheduled', 'paused'] };
            fields.state = 'canceled';
            fields['recipients.$[queued].state'] = 'skipped';
            fields['recipients.$[queued].error'] = 'Campaign canceled.';
            queueFilter = [{ 'queued.state': 'queued' }];
            break;
        default: throw apiError(400, 'Choose a valid campaign action.');
    }
    const plan = await Plan.findOneAndUpdate(filters, { $set: fields }, {
        new: true, ...(queueFilter ? { arrayFilters: queueFilter } : {})
    });
    if (!plan) throw apiError(409, 'This action is no longer available. Refresh the campaign.');
    res.json(plan);
});

export const listRules = action(async (req, res) => {
    const [rules, recent] = await Promise.all([
        Rule.find().sort({ updatedAt: -1 }).limit(50).lean(),
        Plan.find({ kind: 'automation' }).select('name recipients state createdAt').sort({ createdAt: -1 }).limit(20).lean()
    ]);
    res.json({ workerEnabled: workerEnabled(), rules, recent });
});

export const saveRule = action(async (req, res) => {
    const { mode, enabled } = req.body;
    if (!['keyword', 'away'].includes(mode) || typeof enabled !== 'boolean') throw apiError(400, 'Choose an automation type and status.');
    if (enabled && !workerEnabled()) throw apiError(503, 'Enable the outbound worker on the backend before enabling rules.');
    const fields = { mode, enabled, name: inputText(req.body.name, 'a rule name', 100), reply: inputText(req.body.reply, 'a reply', 4000) };
    if (mode === 'keyword') {
        fields.keyword = normalizeKeyword(inputText(req.body.keyword, 'an exact keyword', 120));
        if (['stop', 'unsubscribe', 'opt out', 'opt-out'].includes(fields.keyword) || escalationWords.has(fields.keyword)) {
            throw apiError(400, 'This keyword is reserved for opt-outs or human handoff.');
        }
    } else {
        const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
        const { opensAt, closesAt, timezone } = req.body;
        if (!clock.test(opensAt) || !clock.test(closesAt) || opensAt === closesAt || typeof timezone !== 'string') {
            throw apiError(400, 'Choose different opening and closing times and a timezone.');
        }
        try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(); }
        catch { throw apiError(400, 'Enter a timezone such as Asia/Karachi.'); }
        Object.assign(fields, { opensAt, closesAt, timezone });
    }
    const id = req.body.id;
    if (!id && await Rule.countDocuments() >= 50) throw apiError(400, 'The workspace supports up to 50 rules.');
    const rule = id
        ? await Rule.findByIdAndUpdate(objectId(id), { $set: fields }, { new: true, runValidators: true })
        : await Rule.create(fields);
    if (!rule) throw apiError(404, 'Rule unavailable.');
    res.status(id ? 200 : 201).json(rule);
});
