import mongoose from 'mongoose';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import Message from '../models/Message.js';
import Contact from '../models/Contact.js';
import MessageReceipt from '../models/MessageReceipt.js';
import { apiError, findMetaTemplate, getMetaMedia, getMetaTemplatePage, sendWhatsAppMessage, uploadMessageImage, uploadMessageMedia } from '../services/metaWhatsApp.js';
import { mediaFormats } from '../../shared/media.js';
import { buildTemplateComponents, templatePreview } from '../../shared/templates.js';
import { queueInboundAutomation } from '../services/outboundQueue.js';
import { linkCommand, redactLink } from '../services/studyHelp.js';
import { isStudySender, queueStudyHelp, studyEnabled } from '../services/studyHelpQueue.js';

const emit = (req, event, data) => req.app.get('io')?.emit(event, data);
const cleanPhone = (phone) => {
    const value = String(phone || '').trim();
    return /^[+\d\s().-]+$/.test(value) ? value.replace(/\D/g, '') : value;
};
const active = { deletedAt: null };

function participant(phone) {
    const value = cleanPhone(phone);
    const variants = [value, `+${value}`];
    if (value !== phone) variants.push(phone);
    return { $or: [
        { from: { $in: variants }, direction: 'incoming' },
        { to: { $in: variants }, direction: 'outgoing' }
    ] };
}

function fail(res, error, fallback) {
    console.error(fallback, error.status || 500, error.status ? error.message : error.name);
    return res.status(error.status || 500).json({ error: error.status ? error.message : fallback });
}

export async function getConversations(req, res) {
    try {
        const partner = { $cond: [{ $eq: ['$direction', 'outgoing'] }, '$to', '$from'] };
        const partners = await Message.aggregate([
            { $match: active },
            { $addFields: { partner: { $ltrim: { input: partner, chars: '+' } } } },
            { $sort: { timestamp: -1, _id: -1 } },
            { $group: {
                _id: '$partner',
                lastMessage: { $first: { text: '$text', type: '$type', status: '$status', direction: '$direction', timestamp: '$timestamp', messageId: '$messageId' } },
                profile: { $max: { $cond: [
                    { $and: [{ $eq: ['$direction', 'incoming'] }, { $ne: ['$senderName', ''] }] },
                    { timestamp: '$timestamp', name: '$senderName' },
                    null
                ] } },
                lastIncomingAt: { $max: { $cond: [{ $eq: ['$direction', 'incoming'] }, '$timestamp', null] } },
                unreadCount: { $sum: { $cond: [
                    { $and: [{ $eq: ['$direction', 'incoming'] }, { $ne: ['$status', 'read'] }] }, 1, 0
                ] } }
            } },
            { $sort: { 'lastMessage.timestamp': -1 } }
        ]);
        const aliases = partners.flatMap(({ _id }) => _id ? [_id, `+${_id}`] : []);
        const contacts = await Contact.find({ phone: { $in: aliases } }).select('phone name avatarUrl about tags assignee supportState studyInboundAt').lean();
        const byPhone = new Map(contacts.map(contact => [cleanPhone(contact.phone), contact]));
        res.json(partners.filter(row => row._id).map(({ _id: phone, profile, ...row }) => ({
            ...row,
            phone,
            name: byPhone.get(phone)?.name || profile?.name || phone,
            avatarUrl: byPhone.get(phone)?.avatarUrl || '',
            about: byPhone.get(phone)?.about || '',
            tags: byPhone.get(phone)?.tags || [],
            assignee: byPhone.get(phone)?.assignee || '',
            supportState: byPhone.get(phone)?.supportState || (byPhone.get(phone)?.tags?.includes('needs-agent') ? 'needs_reply' : 'bot'),
            studyInboundAt: byPhone.get(phone)?.studyInboundAt
        })));
    } catch (error) {
        fail(res, error, 'Failed to load inbox.');
    }
}

export async function getMessagesForContact(req, res) {
    try {
        const { phone } = req.params;
        const filter = { ...active, ...participant(phone) };
        if (!req.query.limit) {
            const messages = await Message.find(filter).sort({ timestamp: 1, _id: 1 }).lean();
            await markRead(phone, messages.at(-1)?._id);
            return res.json(messages);
        }

        const limit = Math.max(1, Math.min(100, Number.parseInt(req.query.limit, 10) || 50));
        if (req.query.before) {
            const anchor = await findCursor(phone, req.query.before);
            filter.$and = [{ $or: [
                { timestamp: { $lt: anchor.timestamp } },
                { timestamp: anchor.timestamp, _id: { $lt: anchor._id } }
            ] }];
        }
        const page = await Message.find(filter).sort({ timestamp: -1, _id: -1 }).limit(limit + 1).lean();
        res.json({ messages: page.slice(0, limit).reverse(), hasMore: page.length > limit });
    } catch (error) {
        fail(res, error, 'Failed to load conversation.');
    }
}

async function findCursor(phone, id) {
    if (!mongoose.isObjectIdOrHexString(id)) throw apiError(400, 'Invalid message cursor.');
    const message = await Message.findOne({ ...participant(phone), _id: id }).select('timestamp').lean();
    if (!message) throw apiError(404, 'The message cursor is unavailable. Refresh the conversation.');
    return message;
}

async function markRead(phone, through) {
    if (!through) return 0;
    const anchor = await findCursor(phone, through);
    const result = await Message.updateMany({
        ...active,
        from: { $in: [phone, cleanPhone(phone), `+${cleanPhone(phone)}`] },
        direction: 'incoming',
        status: { $ne: 'read' },
        $or: [
            { timestamp: { $lt: anchor.timestamp } },
            { timestamp: anchor.timestamp, _id: { $lte: anchor._id } }
        ]
    }, { status: 'read' });
    return result.modifiedCount;
}

export async function markConversationRead(req, res) {
    try {
        if (await markRead(req.params.phone, req.body.through)) {
            emit(req, 'conversation_read', { phone: req.params.phone });
        }
        res.sendStatus(204);
    } catch (error) {
        fail(res, error, 'Failed to mark conversation as read.');
    }
}

const statuses = ['', 'sent', 'failed', 'delivered', 'read'];

async function applyReceipt(req, messageId) {
    const receipt = await MessageReceipt.findById(messageId).lean();
    if (!receipt) return null;
    const status = statuses[receipt.rank];
    const updated = await Message.findOneAndUpdate({
        messageId, direction: 'outgoing',
        status: { $in: statuses.slice(1, receipt.rank) }
    }, {
        status,
        deliveryError: status === 'failed' ? receipt.error : ''
    }, { new: true });
    if (updated && !updated.deletedAt) emit(req, 'message_status', {
        messageId, status, deliveryError: updated.deliveryError, phone: updated.to
    });
    return updated;
}

async function saveReceipt(req, receipt) {
    const rank = statuses.indexOf(receipt.status);
    if (rank < 1 || !receipt.id) return;
    const details = receipt.errors?.[0];
    const update = {
        $max: { rank },
        $set: { expiresAt: new Date(Date.now() + 7 * 86400000) }
    };
    if (details) update.$set.error = details.error_data?.details || details.title || details.message || 'Delivery failed';
    try {
        await MessageReceipt.updateOne({ _id: receipt.id }, update, { upsert: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        await MessageReceipt.updateOne({ _id: receipt.id }, update);
    }
    await applyReceipt(req, receipt.id);
}

async function saveOutgoing(req, sent, fields) {
    const record = await Message.create({
        ...fields,
        from: process.env.PHONE_NUMBER_ID.trim(),
        to: sent.recipient,
        senderName: req.body.senderName || 'You',
        direction: 'outgoing',
        status: 'sent',
        messageId: sent.messageId
    });
    const current = await applyReceipt(req, sent.messageId) || record;
    emit(req, 'new_message', current);
    emit(req, 'conversation_updated', { phone: current.to, lastMessage: current });
    return current;
}

export async function createMessage(req, res) {
    try {
        const { to, text } = req.body;
        if (typeof text !== 'string' || !text.trim()) throw apiError(400, 'Enter a message.');
        if (text.trim().length > 4096) throw apiError(400, 'The message exceeds 4,096 characters.');
        const body = text.trim();
        const sent = await sendWhatsAppMessage({ to, text: body });
        res.status(201).json(await saveOutgoing(req, sent, { type: 'text', text: body }));
    } catch (error) {
        fail(res, error, 'Failed to send message. Check the conversation before retrying.');
    }
}

export async function uploadAndSendMessage(req, res) {
    try {
        const { to, text = '' } = req.body;
        if (!to || !req.file) throw apiError(400, 'Choose a recipient and a file.');
        if (typeof text !== 'string' || text.length > 1024) throw apiError(400, 'A caption can have up to 1,024 characters.');
        if (text && mediaFormats[req.file.mimetype]?.type === 'audio') {
            throw apiError(400, 'Send the audio by itself and add your text as a separate reply.');
        }
        const { id: mediaId, type, filename } = await uploadMessageMedia(req.file);
        const sent = await sendWhatsAppMessage({ to, text, mediaId, mediaType: type, filename });
        res.status(201).json(await saveOutgoing(req, sent, { type, text, mediaId, filename }));
    } catch (error) {
        fail(res, error, 'Failed to send attachment. Check the conversation before retrying.');
    }
}

export async function getTemplates(req, res) {
    try {
        const data = await getMetaTemplatePage(req.query.after);
        res.json({ templates: data.data || [], next: data.paging?.next ? data.paging.cursors?.after : null });
    } catch (error) {
        fail(res, error, 'Failed to sync templates.');
    }
}

export async function sendTemplate(req, res) {
    try {
        const { to, name, language } = req.body;
        let values = req.body.values ?? {};
        if (typeof values === 'string') {
            try { values = JSON.parse(values); }
            catch { throw apiError(400, 'Invalid template values.'); }
        }
        if (typeof name !== 'string' || typeof language !== 'string' || !values || typeof values !== 'object') {
            throw apiError(400, 'Choose a template and language.');
        }
        const template = await findMetaTemplate(name, language);
        if (template?.status !== 'APPROVED') throw apiError(409, 'Meta has not approved this template for sending.');
        if (req.file && !template.components?.some(component => component.type === 'HEADER' && component.format === 'IMAGE')) {
            throw apiError(400, 'This template does not accept an image header.');
        }
        let components;
        try { components = buildTemplateComponents(template, values, req.file ? { imageId: '0' } : {}); }
        catch (error) { throw apiError(400, error.message); }
        const mediaId = req.file ? await uploadMessageImage(req.file) : undefined;
        if (mediaId) components = buildTemplateComponents(template, values, { imageId: mediaId });
        const sent = await sendWhatsAppMessage({ to, template: { name, language: { code: language }, components } });
        res.status(201).json(await saveOutgoing(req, sent, {
            type: 'template', templateName: name, text: templatePreview(template, values), mediaId
        }));
    } catch (error) {
        fail(res, error, 'Failed to send template. Check the conversation before retrying.');
    }
}

const mediaTypes = ['image', 'video', 'audio', 'document', 'sticker'];

function normalizeMetaMessage(message, value) {
    const from = message.from || message.from_user_id;
    const payload = message[message.type] || {};
    const media = mediaTypes.includes(message.type);
    const known = [...mediaTypes, 'text', 'reaction', 'location', 'contacts', 'interactive', 'system'];
    const type = message.type === 'button' ? 'interactive' : known.includes(message.type) ? message.type : 'unsupported';
    const text = payload.body || payload.caption || payload.text || payload.emoji ||
        payload.button_reply?.title || payload.list_reply?.title || (payload.type === 'nfm_reply' ? 'Study Help selection' : '') ||
        payload.name || (type === 'location' && payload.latitude != null ? `${payload.latitude}, ${payload.longitude}` : '');
    const time = Number(message.timestamp) * 1000;
    return {
        from: cleanPhone(from),
        to: value.metadata?.phone_number_id || 'me',
        senderName: value.contacts?.find(contact => contact.wa_id === from || contact.user_id === from)?.profile?.name || '',
        text: redactLink(text),
        type,
        mediaId: media ? payload.id : undefined,
        filename: media ? payload.filename : undefined,
        replyTo: message.context?.id || (type === 'reaction' ? payload.message_id : undefined),
        messageId: message.id,
        timestamp: Number.isFinite(time) && time > 0 ? new Date(time) : new Date()
    };
}

async function insertIncoming(req, fields) {
    if (!fields.from || !fields.messageId) return null;
    const message = new Message({ ...fields, direction: 'incoming', status: 'received' });
    try {
        await message.save();
    } catch (error) {
        if (error.code === 11000) return null;
        throw error;
    }
    emit(req, 'new_message', message);
    emit(req, 'conversation_updated', { phone: message.from, lastMessage: message });
    return message;
}

export async function handleWebhook(req, res) {
    try {
        const body = req.body || {};
        if (Array.isArray(body.entry)) {
            for (const entry of body.entry) {
                for (const change of entry.changes || []) {
                    const value = change.value || {};
                    if (change.field?.startsWith('message_template_')) emit(req, 'templates_updated');
                    for (const receipt of value.statuses || []) await saveReceipt(req, receipt);
                    for (const message of value.messages || []) {
                        const incoming = normalizeMetaMessage(message, value);
                        await insertIncoming(req, incoming);
                        if (!incoming.messageId || !/^\d{8,15}$/.test(incoming.from)) continue;
                        const verifiedStudy = isStudySender(req, change, message);
                        try {
                            await Contact.updateOne({ phone: incoming.from }, {
                                $setOnInsert: { name: incoming.senderName || '' },
                                ...(verifiedStudy ? { $max: { studyInboundAt: incoming.timestamp } } : {})
                            }, { upsert: true, timestamps: false });
                        } catch (error) {
                            if (error.code !== 11000) throw error;
                        }
                        if (linkCommand(message.text?.body)) {
                            if (verifiedStudy) await queueStudyHelp(req, change, message, incoming);
                            continue;
                        }
                        if (verifiedStudy && await queueStudyHelp(req, change, message, incoming)) continue;
                        if (studyEnabled() && !verifiedStudy && incoming.to === process.env.PHONE_NUMBER_ID?.trim()) continue;
                        await queueInboundAutomation(req, incoming);
                    }
                }
            }
            if (req.app.locals) req.app.locals.lastMetaWebhookAt = new Date();
            return res.json({ success: true });
        }

        const mediaUrl = body.mediaUrl || body.imageUrl || '';
        const from = cleanPhone(body.from || body.sender || body.phone);
        const message = await insertIncoming(req, {
            from, to: body.to || 'me', senderName: body.senderName || body.name || '',
            text: redactLink(body.text || body.message || ''),
            mediaUrl: /^https?:\/\//i.test(mediaUrl) || mediaUrl.startsWith('/uploads/') ? mediaUrl : '',
            type: body.type || (mediaUrl ? 'image' : 'text'),
            messageId: body.messageId || body.id || randomUUID()
        });
        res.json({ success: true, ...(message ? { message } : {}) });
    } catch (error) {
        fail(res, error, 'Webhook processing failed.');
    }
}

export async function getMessageMedia(req, res) {
    try {
        const message = await Message.findOne({ ...active, _id: req.params.id }).select('mediaId mediaUrl type').lean();
        const localFile = /^\/uploads\/([\w.-]+)$/.exec(message?.mediaUrl || '');
        if (localFile && !['.', '..'].includes(localFile[1])) {
            res.set('X-Content-Type-Options', 'nosniff');
            const filename = localFile[1];
            const options = { root: path.resolve('uploads'), dotfiles: 'deny', cacheControl: false };
            if (/\.(jpg|jpeg|png|webp|gif)$/i.test(filename)) return res.sendFile(filename, options);
            return res.download(filename, filename, options);
        }
        if (!message?.mediaId) throw apiError(404, 'Media unavailable.');
        const { stream, mime } = await getMetaMedia(message.mediaId);
        const safeType = mime.split(';')[0].trim().toLowerCase();
        const playable = /^(image\/(jpeg|png|webp|gif)|audio\/[\w.+-]+|video\/(mp4|3gpp|webm))$/.test(safeType);
        res.set({
            'Content-Type': playable ? safeType : 'application/octet-stream',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, max-age=120'
        });
        if (!playable) res.set('Content-Disposition', 'attachment');
        await pipeline(stream, res);
    } catch (error) {
        if (!res.headersSent && !res.destroyed) fail(res, error, 'Media unavailable.');
    }
}

export async function deleteMessage(req, res) {
    try {
        const { id } = req.params;
        const identities = [{ messageId: id }];
        if (mongoose.isObjectIdOrHexString(id)) identities.push({ _id: id });
        const msg = await Message.findOneAndUpdate({ ...active, $or: identities }, { deletedAt: new Date() });
        if (msg) emit(req, 'message_deleted', {
            id: msg._id, messageId: msg.messageId, phone: msg.direction === 'outgoing' ? msg.to : msg.from
        });
        res.json({ success: true });
    } catch (error) {
        fail(res, error, 'Failed to remove message.');
    }
}

export async function saveContact(req, res) {
    try {
        const phone = cleanPhone(req.body.phone);
        if (!/^\d{8,15}$/.test(phone)) throw apiError(400, 'Enter a phone number with its country code.');
        const fields = Object.fromEntries(['name', 'avatarUrl', 'about']
            .filter(key => typeof req.body[key] === 'string')
            .map(key => [key, req.body[key].trim()]));
        const contact = await Contact.findOneAndUpdate({ phone }, fields, { upsert: true, new: true });
        emit(req, 'conversation_updated', { phone });
        res.json(contact);
    } catch (error) {
        fail(res, error, 'Failed to save contact.');
    }
}
