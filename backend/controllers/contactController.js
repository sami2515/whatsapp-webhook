import Contact from '../models/Contact.js';
import { randomUUID } from 'node:crypto';
import { apiError } from '../services/metaWhatsApp.js';

function validPhone(value) {
    const phone = String(value || '').replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(phone)) throw apiError(400, 'Enter a WhatsApp number with its country code.');
    return phone;
}

function report(res, error) {
    res.status(error.status || 500).json({ error: error.status ? error.message : 'Contact information could not be saved or loaded.' });
}

export async function listContacts(req, res) {
    try {
        const filter = {};
        const query = String(req.query.q || '').trim().slice(0, 100);
        if (query) {
            const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const search = new RegExp(escaped, 'i');
            filter.$or = [{ name: search }, { phone: search }, { tags: search }, { assignee: search }];
        }
        const page = Math.min(1000, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
        const list = await Contact.find(filter).select('phone name tags assignee consent').sort({ updatedAt: -1, _id: -1 }).skip((page - 1) * 50).limit(51).lean();
        res.json({ contacts: list.slice(0, 50), hasMore: list.length > 50 });
    } catch (error) {
        report(res, error);
    }
}

export async function getContactDetails(req, res) {
    try {
        const phone = validPhone(req.params.phone);
        const contact = await Contact.findOne({ phone }).lean();
        res.json(contact || { phone, tags: [], notes: [], consent: 'unknown' });
    } catch (error) {
        report(res, error);
    }
}

export async function saveContactDetails(req, res) {
    try {
        const phone = validPhone(req.params.phone);
        const { tags, assignee, consent, consentSource } = req.body;
        const fields = {};
        if (tags !== undefined) {
            if (!Array.isArray(tags) || tags.length > 15 || tags.some(tag => typeof tag !== 'string' || tag.trim().length > 36)) {
                throw apiError(400, 'Use up to 15 tags of 36 characters each.');
            }
            fields.tags = [...new Set(tags.map(tag => tag.trim().toLowerCase()).filter(Boolean))];
        }
        if (assignee !== undefined) {
            if (typeof assignee !== 'string' || assignee.length > 100) throw apiError(400, 'Enter an assignee name up to 100 characters.');
            fields.assignee = assignee.trim();
        }
        if (consent !== undefined) {
            if (!['unknown', 'opted_in', 'opted_out'].includes(consent)) throw apiError(400, 'Choose a consent status.');
            if (consent === 'opted_in' && (typeof consentSource !== 'string' || !consentSource.trim() || consentSource.length > 250)) {
                throw apiError(400, 'Record where the contact gave permission to receive campaigns.');
            }
            fields.consent = consent;
            fields.consentSource = typeof consentSource === 'string' ? consentSource.trim().slice(0, 250) : '';
            fields.consentAt = new Date();
        }
        if (!Object.keys(fields).length) throw apiError(400, 'Choose a contact change.');
        const contact = await Contact.findOneAndUpdate({ phone }, { $set: fields }, { upsert: true, new: true });
        req.app.get('io')?.emit('conversation_updated', { phone });
        res.json(contact);
    } catch (error) {
        report(res, error);
    }
}

export async function addContactNote(req, res) {
    try {
        const phone = validPhone(req.params.phone);
        const text = typeof req.body.text === 'string' ? req.body.text.trim() : '';
        if (!text || text.length > 2000) throw apiError(400, 'Write a note up to 2,000 characters.');
        const contact = await Contact.findOneAndUpdate({ phone }, {
            $push: { notes: { $each: [{ text, createdAt: new Date() }], $position: 0, $slice: 100 } }
        }, { upsert: true, new: true, setDefaultsOnInsert: false });
        req.app.get('io')?.emit('contact_updated', { phone });
        res.status(201).json(contact.notes);
    } catch (error) {
        report(res, error);
    }
}

export async function updateSupportState(req, res) {
    try {
        const phone = validPhone(req.params.phone);
        const states = { takeover: 'agent', pause: 'paused', resume: 'bot', resolve: 'resolved' };
        const action = req.body.action;
        if (typeof action !== 'string' || !Object.hasOwn(states, action)) throw apiError(400, 'Choose a support action.');
        const supportState = states[action];
        const updated = await Contact.findOneAndUpdate({ phone }, {
            $set: { supportState, supportUpdatedAt: new Date(), supportRevision: randomUUID() },
            $unset: { studyContext: '', handoffMessageId: '' },
            $pull: { tags: 'needs-agent' }
        }, { upsert: true, new: true, setDefaultsOnInsert: false }).select('supportState').lean();
        req.app.get('io')?.emit('conversation_updated', { phone });
        res.json({ supportState: updated.supportState });
    } catch (error) {
        report(res, error);
    }
}
