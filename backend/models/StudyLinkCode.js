import mongoose from 'mongoose';

const schema = new mongoose.Schema({
    _id: String,
    sealed: String,
    expiresAt: { type: Date, expires: 0 }
});

export default mongoose.model('StudyLinkCode', schema);
