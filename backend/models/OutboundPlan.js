import mongoose from 'mongoose';

const recipient = new mongoose.Schema({
    phone: { type: String, required: true },
    name: String,
    state: { type: String, enum: ['queued', 'sending', 'accepted', 'failed', 'skipped', 'review'], default: 'queued' },
    claimId: String,
    claimedAt: Date,
    messageId: String,
    error: String
});

const plan = new mongoose.Schema({
    kind: { type: String, enum: ['campaign', 'automation', 'study_help'], required: true },
    name: String,
    state: { type: String, enum: ['draft', 'scheduled', 'paused', 'completed', 'canceled'], required: true },
    runAt: Date,
    expiresAt: Date,
    template: { name: String, language: String, fingerprint: String },
    values: mongoose.Schema.Types.Mixed,
    text: String,
    previewText: String,
    excluded: { type: [String], default: undefined },
    sourceKey: { type: String, unique: true, sparse: true },
    sourceEvent: { type: String, unique: true, sparse: true },
    ruleId: mongoose.Schema.Types.ObjectId,
    ruleVersion: Date,
    study: {
        action: String,
        query: String,
        locale: String,
        revision: String,
        receivedAt: Date
    },
    recipients: [recipient]
}, { timestamps: true });

plan.index({ kind: 1, state: 1, runAt: 1 });
plan.index({ state: 1, 'recipients.state': 1, runAt: 1 });

export default mongoose.model('OutboundPlan', plan);
