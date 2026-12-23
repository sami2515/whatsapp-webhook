import axios from 'axios';

export const sendWhatsAppMessage = async ({ to, text, imageUrl }) => {
    const token = process.env.WHATSAPP_TOKEN;
    const phoneNumberId = process.env.PHONE_NUMBER_ID;
    if (!token || !phoneNumberId) {
        const error = new Error('WhatsApp API is not configured. Set WHATSAPP_TOKEN and PHONE_NUMBER_ID on the backend.');
        error.status = 503;
        throw error;
    }

    const recipient = String(to || '').replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(recipient)) {
        const error = new Error('Use a phone number with country code, for example 923001234567.');
        error.status = 400;
        throw error;
    }

    if (imageUrl && !/^https:\/\//i.test(imageUrl)) {
        const error = new Error('WhatsApp images require a public HTTPS URL. Configure Cloudinary for image sending.');
        error.status = 503;
        throw error;
    }

    const version = process.env.GRAPH_API_VERSION || 'v27.0';
    const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: imageUrl ? 'image' : 'text',
        ...(imageUrl
            ? { image: { link: imageUrl, ...(text ? { caption: text } : {}) } }
            : { text: { body: text } })
    };

    try {
        const { data } = await axios.post(
            `https://graph.facebook.com/${version}/${phoneNumberId}/messages`,
            payload,
            { headers: { Authorization: `Bearer ${token}` }, timeout: 15000 }
        );
        const messageId = data?.messages?.[0]?.id;
        if (!messageId) throw new Error('Meta accepted the request without returning a message ID.');
        return { messageId, recipient };
    } catch (err) {
        if (err.response) {
            const metaError = err.response.data?.error;
            const message = metaError?.message || 'Meta rejected the message.';
            const code = metaError?.code ? ` (Meta code ${metaError.code})` : '';
            const error = new Error(`${message}${code}`);
            error.status = err.response.status;
            throw error;
        }
        throw err;
    }
};
