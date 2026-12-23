import mongoose from 'mongoose';

const rule = new mongoose.Schema({
    name: { type: String, required: true },
    enabled: { type: Boolean, default: false },
    mode: { type: String, enum: ['keyword', 'away'], required: true },
    keyword: String,
    reply: { type: String, required: true },
    timezone: String,
    opensAt: String,
    closesAt: String
}, { timestamps: true });

export default mongoose.model('AutomationRule', rule);
