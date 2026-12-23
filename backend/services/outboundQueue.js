import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Contact from '../models/Contact.js';
import Message from '../models/Message.js';
import Receipt from '../models/MessageReceipt.js';
import Plan from '../models/OutboundPlan.js';
import Rule from '../models/AutomationRule.js';
import { apiError, findMetaTemplate, sendWhatsAppMessage } from './metaWhatsApp.js';
import { buildTemplateComponents, templatePreview } from '../../shared/templates.js';
import { contactIsPaused, processStudyReply, studyEnabled } from './studyHelpQueue.js';

const day = 86400000;
const optOutWords = new Set(['stop', 'unsubscribe', 'opt out', 'opt-out']);
export const escalationWords = new Set(['agent', 'human']);
const escalationText = '\n\nReply AGENT to request a person.';
export const workerEnabled = () => process.env.OUTBOUND_WORKER_ENABLED === 'true' &&
    Boolean(process.env.DASHBOARD_PASSWORD && process.env.META_APP_SECRET);
const studyWorkerEnabled = () => studyEnabled() && Boolean(process.env.DASHBOARD_PASSWORD && process.env.META_APP_SECRET);
export const normalizeKeyword = text => String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');

export function templateFingerprint(template) {
    return createHash('sha256').update(JSON.stringify({
        id: template.id,
        category: template.category,
        parameterFormat: template.parameter_format,
        components: template.components
    })).digest('hex');
}

export async function prepareCampaignTemplate(name, language, values, fingerprint) {
    const template = await findMetaTemplate(name, language);
    if (template.status !== 'APPROVED' || !['UTILITY', 'MARKETING'].includes(template.category)) {
        throw apiError(409, 'Choose an approved Utility or Marketing template.');
    }
    const current = templateFingerprint(template);
    if (fingerprint && current !== fingerprint) throw apiError(409, 'The template changed after campaign preview. Create a new draft.');
    let components;
    try { components = buildTemplateComponents(template, values); }
    catch (error) { throw apiError(400, error.message); }
    return { template, fingerprint: current, components, preview: templatePreview(template, values) };
}

function isAway(rule, at) {
    const time = new Intl.DateTimeFormat('en-GB', {
        timeZone: rule.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(at);
    const open = rule.opensAt < rule.closesAt
        ? time >= rule.opensAt && time < rule.closesAt
        : time >= rule.opensAt || time < rule.closesAt;
    return !open;
}

export async function queueInboundAutomation(req, message) {
    if (!['text', 'interactive'].includes(message.type) || !/^\d{8,15}$/.test(message.from)) return;
    const keyword = normalizeKeyword(message.text);
    if (optOutWords.has(keyword)) {
        try {
            await Contact.updateOne({
                phone: message.from,
                $or: [{ consentAt: null }, { consentAt: { $lt: message.timestamp } }]
            }, { $set: { consent: 'opted_out', consentSource: 'WhatsApp opt-out', consentAt: message.timestamp } }, { upsert: true });
        } catch (error) {
            if (error.code !== 11000) throw error;
        }
        req.app.get('io')?.emit('contact_updated', { phone: message.from });
        return;
    }
    if (escalationWords.has(keyword)) {
        try {
            await Contact.updateOne({
                phone: message.from,
                $or: [{ handoffRequestedAt: null }, { handoffRequestedAt: { $lt: message.timestamp } }]
            }, {
                $addToSet: { tags: 'needs-agent' }, $set: { handoffRequestedAt: message.timestamp }
            }, { upsert: true, setDefaultsOnInsert: false });
        } catch (error) {
            if (error.code !== 11000) throw error;
        }
        req.app.get('io')?.emit('conversation_updated', { phone: message.from });
        return;
    }
    if (message.type !== 'text' || !workerEnabled() || message.timestamp.getTime() < Date.now() - 5 * 60000) return;

    const contact = await Contact.findOne({ phone: message.from }).select('consent tags supportState').lean();
    if (contact?.consent === 'opted_out' || contactIsPaused(contact)) return;
    const rules = await Rule.find({ enabled: true, $or: [{ mode: 'keyword', keyword }, { mode: 'away' }] }).sort({ _id: 1 }).lean();
    const rule = rules.find(item => item.mode === 'keyword') || rules.find(item => isAway(item, message.timestamp));
    if (!rule) return;
    const date = message.timestamp.toISOString().slice(0, 10);
    const sourceKey = `rule:${rule._id}:${message.from}:${date}`;
    try {
        await Plan.updateOne({ sourceKey }, { $setOnInsert: {
            kind: 'automation', name: rule.name, state: 'scheduled', runAt: new Date(), expiresAt: new Date(message.timestamp.getTime() + day),
            text: rule.reply + escalationText, sourceEvent: message.messageId, ruleId: rule._id, ruleVersion: rule.updatedAt, recipients: [{ phone: message.from }]
        } }, { upsert: true, runValidators: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
}

async function handleJob(plan, recipient, io) {
    if (plan.kind === 'study_help') return processStudyReply(plan, recipient, io, saveWorkerMessage);
    const phone = recipient.phone;
    const contact = await Contact.findOne({ phone }).select('consent tags supportState').lean();
    const consent = contact?.consent;
    let payload;
    let fields;
    if (plan.kind === 'campaign') {
        if (consent !== 'opted_in') return { state: 'skipped', error: 'Contact does not have active campaign consent.' };
        const { template, components, preview } = await prepareCampaignTemplate(
            plan.template.name, plan.template.language, plan.values || {}, plan.template.fingerprint
        );
        payload = { template: { name: template.name, language: { code: template.language }, components } };
        fields = { type: 'template', text: preview, templateName: template.name };
    } else {
        const current = await Rule.findOne({ _id: plan.ruleId, enabled: true, updatedAt: plan.ruleVersion }).lean();
        if (!current || consent === 'opted_out' || contactIsPaused(contact)) {
            return { state: 'skipped', error: 'Automation is disabled for this rule or contact.' };
        }
        payload = { text: plan.text };
        fields = { type: 'text', text: plan.text };
    }

    const currentPlan = await Plan.findById(plan._id).select('state expiresAt').lean();
    if (currentPlan?.state === 'paused') return { state: 'queued', error: '' };
    if (currentPlan?.state !== 'scheduled' || currentPlan.expiresAt <= new Date()) {
        return { state: 'skipped', error: 'Send was canceled or the send window expired.' };
    }
    if (plan.kind === 'campaign' && !await Contact.exists({ phone, consent: 'opted_in' })) {
        return { state: 'skipped', error: 'Contact withdrew campaign consent.' };
    }
    if (plan.kind === 'automation' && await Contact.exists({
        phone, $or: [{ consent: 'opted_out' }, { tags: 'needs-agent' },
            { supportState: { $in: ['needs_reply', 'agent', 'paused', 'resolved'] } }]
    })) {
        return { state: 'skipped', error: 'Contact opted out or requested a person.' };
    }

    let sent;
    try {
        sent = await sendWhatsAppMessage({ to: phone, ...payload });
    } catch (error) {
        return { state: error.metaRejected ? 'failed' : 'review', error: error.message };
    }
    try {
        await saveWorkerMessage(sent, fields, plan, recipient, io);
        return { state: 'accepted', messageId: sent.messageId };
    } catch {
        return { state: 'review', messageId: sent.messageId, error: 'Meta accepted the message but the inbox write failed.' };
    }
}

async function saveWorkerMessage(sent, fields, plan, recipient, io) {
    const statuses = ['', 'sent', 'failed', 'delivered', 'read'];
    const record = await Message.create({
        ...fields, from: process.env.PHONE_NUMBER_ID, to: sent.recipient, senderName: plan.name,
        direction: 'outgoing', status: 'sent', messageId: sent.messageId, outboundPlanId: plan._id, outboundJobId: recipient._id
    });
    const receipt = await Receipt.findById(sent.messageId).lean();
    if (receipt?.rank > 1) {
        await Message.updateOne({ _id: record._id, status: { $in: statuses.slice(1, receipt.rank) } }, {
            status: statuses[receipt.rank], deliveryError: receipt.error || ''
        });
    }
    io.emit('new_message', record);
}

export async function processOutboundQueue(io, now = new Date()) {
    const otherJobsEnabled = workerEnabled();
    const studyJobsEnabled = studyWorkerEnabled();
    if (mongoose.connection.readyState !== 1 || (!otherJobsEnabled && !studyJobsEnabled)) return;
    const scope = otherJobsEnabled ? {} : { kind: 'study_help' };
    await Plan.updateMany({ ...scope, recipients: { $elemMatch: { state: 'sending', claimedAt: { $lt: new Date(now.getTime() - 300000) } } } }, {
        $set: { 'recipients.$[stale].state': 'review', 'recipients.$[stale].error': 'Worker interrupted. Check delivery before sending again.' }
    }, { arrayFilters: [{ 'stale.state': 'sending', 'stale.claimedAt': { $lt: new Date(now.getTime() - 300000) } }] });
    await Plan.updateMany({ ...scope, state: { $in: ['scheduled', 'paused'] }, expiresAt: { $lte: now } }, {
        $set: { state: 'completed', 'recipients.$[queued].state': 'skipped', 'recipients.$[queued].error': 'Send window expired.' }
    }, { arrayFilters: [{ 'queued.state': 'queued' }] });

    const claimId = randomUUID();
    const ready = {
        state: 'scheduled', runAt: { $lte: now }, expiresAt: { $gt: now }, 'recipients.state': 'queued'
    };
    const claim = kind => Plan.findOneAndUpdate({ ...ready, ...kind }, { $set: {
        'recipients.$.state': 'sending', 'recipients.$.claimId': claimId, 'recipients.$.claimedAt': now
    } }, { new: true, sort: { runAt: 1, _id: 1 } }).lean();
    const study = studyJobsEnabled ? await claim({ kind: 'study_help' }) : null;
    const plan = study || (otherJobsEnabled ? await claim({ kind: { $ne: 'study_help' } }) : null);
    if (plan) {
        const recipient = plan.recipients.find(job => job.claimId === claimId);
        let result;
        try { result = await handleJob(plan, recipient, io); }
        catch (error) { result = { state: 'failed', error: error.status ? error.message : 'Campaign preparation failed.' }; }
        const fields = Object.fromEntries(Object.entries(result).map(([key, value]) => [`recipients.$.${key}`, value]));
        await Plan.updateOne({ _id: plan._id, recipients: { $elemMatch: { claimId, state: 'sending' } } }, {
            $set: fields, $unset: {
                'recipients.$.claimId': '', 'recipients.$.claimedAt': '',
                ...(plan.kind === 'study_help' && result.state !== 'queued' ? { 'study.query': '' } : {})
            }
        });
    }
    await Plan.updateMany({
        ...scope, state: 'scheduled', runAt: { $lte: now }, 'recipients.state': { $nin: ['queued', 'sending'] }
    }, { $set: { state: 'completed' } });
}

export function startOutboundWorker(io) {
    if (!workerEnabled() && !studyWorkerEnabled()) return;
    let running = false;
    let lastCleanup = 0;
    const timer = setInterval(async () => {
        if (running) return;
        running = true;
        try {
            await processOutboundQueue(io);
            const now = Date.now();
            if (mongoose.connection.readyState === 1 && now - lastCleanup >= 60000) {
                await Contact.updateMany({ 'studyContext.expiresAt': { $lte: new Date(now) } }, { $unset: { studyContext: '' } });
                await Plan.updateMany({
                    kind: 'study_help', state: 'completed', 'study.query': { $exists: true }
                }, { $unset: { 'study.query': '' } });
                lastCleanup = now;
            }
        }
        catch (error) { console.error('[Outbound worker]', error.name); }
        finally { running = false; }
    }, 3000);
    timer.unref();
}
