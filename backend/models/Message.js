import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema({
    from: {
        type: String,
        required: true,
        index: true
    },
    to: {
        type: String,
        required: true,
        index: true
    },
    senderName: {
        type: String,
        default: ''
    },
    text: {
        type: String,
        default: ''
    },
    type: {
        type: String,
        enum: ['text', 'image', 'audio', 'video', 'document', 'system', 'sticker', 'interactive', 'unsupported', 'template', 'reaction', 'location', 'contacts'],
        default: 'text'
    },
    mediaUrl: {
        type: String,
        default: ''
    },
    mediaId: String,
    filename: String,
    replyTo: String,
    templateName: String,
    deliveryError: String,
    cloudinaryPublicId: {
        type: String,
        default: ''
    },
    messageId: {
        type: String,
        unique: true,
        sparse: true
    },
    direction: {
        type: String,
        enum: ['incoming', 'outgoing'],
        default: 'incoming'
    },
    status: {
        type: String,
        enum: ['sent', 'delivered', 'read', 'received', 'failed'],
        default: 'received'
    },
    timestamp: {
        type: Date,
        default: Date.now,
        index: true
    },
    deletedAt: Date,
    outboundPlanId: mongoose.Schema.Types.ObjectId,
    outboundJobId: mongoose.Schema.Types.ObjectId
}, {
    timestamps: true
});

// Compound index for fast conversation retrieval
messageSchema.index({ from: 1, direction: 1, timestamp: -1, _id: -1 });
messageSchema.index({ to: 1, direction: 1, timestamp: -1, _id: -1 });

const Message = mongoose.model('Message', messageSchema);

export default Message;
