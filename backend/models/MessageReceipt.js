import mongoose from 'mongoose';

const schema = new mongoose.Schema({
    _id: String,
    rank: Number,
    error: String,
    expiresAt: { type: Date, expires: 0 }
});

export default mongoose.model('MessageReceipt', schema);
