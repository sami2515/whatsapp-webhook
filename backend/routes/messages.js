import express from 'express';
import multer from 'multer';
import { requireDashboard, requireManagement, verifyWebhook } from '../config/access.js';
import { businessOverview, reviseTemplate, saveBusinessProfile, submitTemplate } from '../controllers/businessController.js';
import { addContactNote, getContactDetails, listContacts, saveContactDetails, updateSupportState } from '../controllers/contactController.js';
import { changeCampaign, createCampaign, listCampaigns, listRules, saveRule } from '../controllers/outboundController.js';
import { mediaFormats } from '../../shared/media.js';
import {
    getConversations,
    getMessagesForContact,
    createMessage,
    uploadAndSendMessage,
    handleWebhook,
    deleteMessage,
    saveContact,
    markConversationRead,
    getMessageMedia,
    getTemplates,
    sendTemplate
} from '../controllers/messageController.js';

const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 10, fieldSize: 12 * 1024 },
    fileFilter(req, file, callback) {
        if (['image/jpeg', 'image/png'].includes(file.mimetype)) return callback(null, true);
        callback(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
    }
});
const attachmentUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 16 * 1024 * 1024, files: 1, fields: 4, fieldSize: 12 * 1024 },
    fileFilter(req, file, callback) {
        if (Object.hasOwn(mediaFormats, file.mimetype)) return callback(null, true);
        callback(new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname));
    }
});

// Conversations list
router.get('/session', requireDashboard, (req, res) => res.json({ passwordRequired: Boolean(process.env.DASHBOARD_PASSWORD) }));
router.get('/conversations', requireDashboard, getConversations);

// Messages for a specific contact
router.get('/messages/:phone', requireDashboard, getMessagesForContact);
router.post('/conversations/:phone/read', requireDashboard, markConversationRead);
router.post('/conversations/:phone/support', requireManagement, updateSupportState);
router.get('/media/:id', requireDashboard, getMessageMedia);
router.get('/templates', requireDashboard, getTemplates);
router.post('/templates/send', requireDashboard, upload.single('image'), sendTemplate);
router.post('/templates', requireManagement, upload.single('image'), submitTemplate);
router.post('/templates/:id/revision', requireManagement, upload.single('image'), reviseTemplate);
router.get('/business', requireManagement, businessOverview);
router.post('/business/profile', requireManagement, upload.single('image'), saveBusinessProfile);

// Send text / direct message
router.post('/messages', requireDashboard, createMessage);

// Upload image to Cloudinary and send message
router.post('/messages/send-image', requireDashboard, upload.single('image'), uploadAndSendMessage);
router.post('/messages/send-media', requireDashboard, attachmentUpload.single('file'), uploadAndSendMessage);

// Delete message
router.delete('/messages/:id', requireDashboard, deleteMessage);

// Contacts management
router.post('/contacts', requireDashboard, saveContact);
router.get('/contacts', requireManagement, listContacts);
router.get('/contacts/:phone', requireManagement, getContactDetails);
router.post('/contacts/:phone/details', requireManagement, saveContactDetails);
router.post('/contacts/:phone/notes', requireManagement, addContactNote);
router.get('/campaigns', requireManagement, listCampaigns);
router.post('/campaigns', requireManagement, createCampaign);
router.post('/campaigns/:id/action', requireManagement, changeCampaign);
router.get('/automations', requireManagement, listRules);
router.post('/automations', requireManagement, saveRule);

// Universal Webhook (for future mobile sync, forwarders, or Meta verification)
router.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const verifyToken = process.env.WEBHOOK_VERIFY_TOKEN || process.env.VERIFY_TOKEN;

    if (verifyToken && mode === 'subscribe' && token === verifyToken) {
        return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
});

router.post('/webhook', verifyWebhook, handleWebhook);

// Backwards compatibility with previous endpoints
router.post('/send', requireDashboard, createMessage);
router.post('/send-image', requireDashboard, upload.single('image'), uploadAndSendMessage);

router.use((error, req, res, next) => {
    if (error instanceof multer.MulterError) return res.status(400).json({
        error: req.path === '/messages/send-media'
            ? 'Select one JPG, PNG, MP3, M4A, Ogg Opus, MP4 or PDF within the upload limit.'
            : 'Upload one JPG or PNG image up to 5 MB.'
    });
    next(error);
});

export default router;
