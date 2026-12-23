import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import Contact from '../models/Contact.js';
import Plan from '../models/OutboundPlan.js';
import StudyLinkCode from '../models/StudyLinkCode.js';
import { bridgeSettings } from './testTayarBridge.js';
import { buildStudyReply, studyInput } from './studyHelp.js';
import { sendWhatsAppMessage } from './metaWhatsApp.js';

export const serviceWindow = 24 * 60 * 60 * 1000;
const linkLifetime = 5 * 60 * 1000;
const privateReplyLifetime = 2 * 60 * 1000;
const contextLifetime = 15 * 60 * 1000;
const phonePattern = /^[1-9]\d{7,14}$/;
const activeStates = ['needs_reply', 'agent', 'paused', 'resolved'];

export const studyEnabled = () => process.env.TESTTAYAR_STUDY_HELP_ENABLED === '1';
export const botPhoneId = () => process.env.PHONE_NUMBER_ID?.trim();
export const contactIsPaused = contact => activeStates.includes(contact?.supportState) || contact?.tags?.includes('needs-agent');

// Only the signed messages event for our actual sender can authorize a bridge lookup.
export function isStudySender(req, change, message, now = Date.now()) {
    const metadata = change.value?.metadata;
    const timestamp = Number(message.timestamp) * 1000;
    return req.verifiedMetaWebhook === true && req.body?.object === 'whatsapp_business_account' &&
        change.field === 'messages' && /^\d+$/.test(botPhoneId() || '') &&
        metadata?.phone_number_id === botPhoneId() &&
        typeof metadata?.display_phone_number === 'string' &&
        metadata.display_phone_number.replace(/[^\d]/g, '') === '923039512277' &&
        typeof message.from === 'string' && phonePattern.test(message.from) &&
        typeof message.id === 'string' && /^wamid\.[\w+/=-]{1,240}$/.test(message.id) &&
        !message.errors?.length && Number.isFinite(timestamp) &&
        timestamp > now - serviceWindow && timestamp <= now;
}

function linkKey() {
    return createHash('sha256').update('testtayar-link-code\0').update(bridgeSettings().secret).digest();
}

function sealCode(id, code) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', linkKey(), nonce);
    cipher.setAAD(Buffer.from(id));
    const encrypted = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64');
}

function unsealCode(id, sealed) {
    const bytes = Buffer.from(sealed, 'base64');
    const decipher = createDecipheriv('aes-256-gcm', linkKey(), bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(id));
    decipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
}

export async function queueStudyHelp(req, change, message, incoming) {
    if (!studyEnabled() || !isStudySender(req, change, message)) return false;
    const input = studyInput(message);
    if (!input) return true; // An inbound attachment or unrecognized interactive choice has no automated reply.
    if (input.action === 'opt_out') return false; // Existing automation owns opt-out handling.
    const { from: phone, messageId, timestamp } = incoming;
    const now = Date.now();
    if (await Plan.exists({ sourceEvent: messageId })) return true;

    let contact = await Contact.findOne({ phone }).select('tags consent supportState supportRevision supportUpdatedAt handoffMessageId').lean();
    if (!contact || contact.consent === 'opted_out') return true;
    if (input.action === 'handoff') {
        if (contact.handoffMessageId !== messageId) {
            if (contactIsPaused(contact)) return true;
            const revision = randomUUID();
            contact = await Contact.findOneAndUpdate({
                phone, supportRevision: contact.supportRevision ?? null,
                supportState: { $nin: activeStates }, tags: { $ne: 'needs-agent' },
                $or: [{ supportUpdatedAt: null }, { supportUpdatedAt: { $lte: timestamp } }]
            }, {
                $set: { supportState: 'needs_reply', supportRevision: revision, handoffMessageId: messageId, supportUpdatedAt: new Date() },
                $unset: { studyContext: '' }
            }, { new: true }).lean();
            if (!contact) return true;
            req.app.get('io')?.emit('conversation_updated', { phone });
        }
        if (contact.supportState !== 'needs_reply') return true;
    } else if (contactIsPaused(contact) || (contact.supportUpdatedAt && timestamp < contact.supportUpdatedAt)) return true;

    const isPrivate = ['progress_menu', 'check_link', 'progress', 'certificates', 'verify'].includes(input.action);
    const deadline = Math.min(timestamp.getTime() + serviceWindow,
        isPrivate ? timestamp.getTime() + (input.action === 'verify' ? linkLifetime : privateReplyLifetime) : Infinity);
    if (deadline <= now) return true;
    try {
        if (input.code) {
            let sealed;
            try { sealed = sealCode(messageId, input.code); }
            catch { /* If the secret is unavailable, the worker will request a fresh link. */ }
            if (sealed) await StudyLinkCode.updateOne({ _id: messageId }, {
                $setOnInsert: { sealed, expiresAt: new Date(deadline) }
            }, { upsert: true });
        }
        await Plan.updateOne({ sourceEvent: messageId }, { $setOnInsert: {
            kind: 'study_help', name: 'TestTayar Study Help', state: 'scheduled',
            runAt: new Date(now), expiresAt: new Date(deadline), recipients: [{ phone }],
            study: { action: input.action, query: input.query, locale: input.locale,
                revision: contact.supportRevision, receivedAt: timestamp }
        } }, { upsert: true, runValidators: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        // A concurrent webhook won. If only the code insert raced, ask Meta to retry.
        if (!await Plan.exists({ sourceEvent: messageId })) throw error;
    }
    return true;
}

async function eligible(plan, recipient) {
    if (!studyEnabled() || plan.expiresAt.getTime() <= Date.now() ||
        plan.study.receivedAt.getTime() + serviceWindow <= Date.now()) return null;
    const contact = await Contact.findOne({ phone: recipient.phone }).select('consent tags supportState supportRevision handoffMessageId studyContext').lean();
    if (!contact || contact.consent === 'opted_out' || (contact.supportRevision ?? null) !== (plan.study.revision ?? null)) return null;
    if (plan.study.action === 'handoff') {
        if (contact.supportState !== 'needs_reply' || contact.handoffMessageId !== plan.sourceEvent) return null;
    } else if (contactIsPaused(contact)) return null;
    if (!await Plan.exists({ _id: plan._id, state: 'scheduled', recipients: {
        $elemMatch: { claimId: recipient.claimId, state: 'sending' }
    } })) return null;
    return contact;
}

const fallbackCodes = new Set([100, 131009, 131026, 131051, 132000, 132001, 139000, 139001, 139002, 139004, 139006]);

export async function processStudyReply(plan, recipient, io, saveMessage) {
    const skipped = { state: 'skipped', error: 'Bot paused or service window expired.' };
    try {
        const contact = await eligible(plan, recipient);
        if (!contact) return skipped;
        let code;
        if (plan.study.action === 'verify') {
            const stored = await StudyLinkCode.findOne({ _id: plan.sourceEvent, expiresAt: { $gt: new Date() } }).lean();
            if (stored) {
                try { code = unsealCode(plan.sourceEvent, stored.sealed); }
                catch { /* The secret might have been rotated. Use a fresh website link. */ }
            }
        }
        const context = contact.studyContext?.expiresAt > new Date() ? contact.studyContext : undefined;
        const reply = await buildStudyReply(plan.study, recipient.phone, context, code);
        const choices = [...(reply.interactiveChoices || []), null];
        for (const interactive of choices) {
            if (!await eligible(plan, recipient) || plan.expiresAt.getTime() <= Date.now()) return skipped;
            let sent;
            try {
                sent = await sendWhatsAppMessage({ to: recipient.phone, text: reply.text.slice(0, 4096), interactive });
            } catch (error) {
                if (interactive && error.metaRejected && fallbackCodes.has(error.metaCode)) continue;
                return { state: error.metaRejected ? 'failed' : 'review', error: 'Meta could not confirm the Study Help reply.' };
            }
            try {
                await saveMessage(sent, {
                    type: interactive ? 'interactive' : 'text',
                    text: reply.privateReply ? '[Private TestTayar reply sent]' : reply.text.slice(0, 4096)
                }, plan, recipient, io);
                const resetSearch = ['menu', 'search'].includes(plan.study.action) && !reply.context;
                if (reply.context || resetSearch) await Contact.updateOne({
                    phone: recipient.phone, supportRevision: plan.study.revision ?? null,
                    $or: [{ 'studyContext.at': null }, { 'studyContext.at': { $lte: plan.study.receivedAt } }]
                }, { $set: { studyContext: {
                    ...reply.context, at: plan.study.receivedAt, expiresAt: resetSearch ? new Date(0) : new Date(Date.now() + contextLifetime)
                } } });
                return { state: 'accepted', messageId: sent.messageId };
            } catch {
                return { state: 'review', messageId: sent.messageId, error: 'Meta accepted the reply. Inbox update could not be confirmed.' };
            }
        }
        return { state: 'failed', error: 'Meta rejected the Study Help options.' };
    } finally {
        if (plan.study.action === 'verify') {
            await StudyLinkCode.deleteOne({ _id: plan.sourceEvent }).catch(() => {});
        }
    }
}
