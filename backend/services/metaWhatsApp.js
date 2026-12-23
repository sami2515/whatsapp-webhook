import axios from 'axios';
import { mediaFormats } from '../../shared/media.js';

export const apiError = (status, message) => Object.assign(new Error(message), { status });

function graphClient() {
    const token = process.env.WHATSAPP_TOKEN?.trim();
    if (!token) throw apiError(503, 'Set WHATSAPP_TOKEN on the backend.');
    const version = process.env.GRAPH_API_VERSION || 'v27.0';
    return axios.create({
        baseURL: `https://graph.facebook.com/${version}`,
        headers: { Authorization: `Bearer ${token}` },
        timeout: 15000,
        maxRedirects: 0
    });
}

async function graphRequest(options) {
    try {
        return (await graphClient().request(options)).data;
    } catch (err) {
        if (err.status && !err.isAxiosError) throw err;
        const meta = err.response?.data?.error;
        if (meta?.code === 190) throw Object.assign(apiError(502, 'Meta rejected the server access token (190). Check the token used by the running backend.'), { metaRejected: true });
        if (meta?.code === 131047) throw Object.assign(apiError(409, 'The 24-hour reply window closed. Send an approved template.'), { metaRejected: true });
        if (meta) {
            const details = meta.error_data?.details || meta.message || 'Meta rejected the request.';
            const error = apiError(502, `${details}${meta.code ? ` (Meta ${meta.code})` : ''}`);
            error.metaRejected = err.response.status < 500;
            error.metaCode = meta.code;
            throw error;
        }
        throw apiError(502, 'Meta did not return a usable response. Check the conversation before retrying a send.');
    }
}

function senderId() {
    const phoneNumberId = process.env.PHONE_NUMBER_ID?.trim();
    if (!/^\d+$/.test(phoneNumberId || '')) throw apiError(503, 'Set the numeric PHONE_NUMBER_ID on the backend.');
    return phoneNumberId;
}

export const sendWhatsAppMessage = async ({ to, text, mediaId, mediaType = 'image', filename, template, interactive }) => {
    const phoneNumberId = senderId();

    const recipient = String(to || '').replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(recipient)) {
        const error = new Error('Use a phone number with country code, for example 923001234567.');
        error.status = 400;
        throw error;
    }

    const content = interactive ? { interactive } : template ? { template } : mediaId
        ? { [mediaType]: {
            id: mediaId,
            ...(text && mediaType !== 'audio' ? { caption: text } : {}),
            ...(mediaType === 'document' && filename ? { filename } : {})
        } }
        : { text: { body: text } };
    const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: Object.keys(content)[0],
        ...content
    };

    const data = await graphRequest({ method: 'post', url: `/${phoneNumberId}/messages`, data: payload });
    const messageId = data?.messages?.[0]?.id;
    if (!messageId) throw apiError(502, 'Meta did not return a message ID. Check the conversation before retrying.');
    return { messageId, recipient };
};

export async function getMetaMedia(mediaId) {
    if (!/^\d+$/.test(mediaId || '')) throw apiError(404, 'Media unavailable.');
    const media = await graphRequest({ url: `/${mediaId}` });
    const url = new URL(media.url);
    if (url.protocol !== 'https:' || !['lookaside.fbsbx.com', 'lookaside.facebook.com'].includes(url.hostname)) {
        throw apiError(502, 'Meta returned an unsupported media URL.');
    }
    const response = await graphClient().get(url.href, { responseType: 'stream' }).catch(() => {
        throw apiError(502, 'Media is no longer available from Meta.');
    });
    return { stream: response.data, mime: media.mime_type || 'application/octet-stream' };
}

const templateFields = 'id,name,status,category,language,parameter_format,components';

function messagingAccountId() {
    const id = process.env.WHATSAPP_MESSAGING_ACCOUNT_ID?.trim() || process.env.WABA_ID?.trim();
    if (!/^\d+$/.test(id || '')) throw apiError(503, 'Set WHATSAPP_MESSAGING_ACCOUNT_ID on the backend to sync templates.');
    return id;
}

export async function getMetaTemplatePage(after, { name } = {}) {
    return graphRequest({
        url: `/${messagingAccountId()}/message_templates`,
        params: { fields: templateFields, limit: 100, after, name }
    });
}

export async function findMetaTemplate(name, language) {
    const cursors = new Set();
    let after;
    do {
        const page = await getMetaTemplatePage(after, { name });
        const template = page.data?.find(item => item.name === name && item.language === language);
        if (template) return template;
        after = page.paging?.next && page.paging.cursors?.after;
        if (after && cursors.has(after)) throw apiError(502, 'Meta returned a repeated template cursor.');
        cursors.add(after);
    } while (after);
    throw apiError(404, 'The template is unavailable in this messaging account.');
}

export function validateImage(file) {
    const bytes = file?.buffer;
    const png = bytes?.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpeg = bytes?.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    if (!bytes || !((png && file.mimetype === 'image/png') || (jpeg && file.mimetype === 'image/jpeg'))) {
        throw apiError(400, 'Choose a valid JPG or PNG image.');
    }
}

export async function uploadMessageImage(file) {
    validateImage(file);
    return (await uploadMessageMedia(file)).id;
}

export async function uploadMessageMedia(file) {
    const format = mediaFormats[file?.mimetype];
    if (!format || !file.buffer?.length || file.buffer.length > format.mb * 1024 * 1024) {
        throw apiError(400, 'Choose a supported file within its upload limit.');
    }
    if (format.type === 'image') validateImage(file);
    if (format.type === 'document' && file.buffer.toString('ascii', 0, 5) !== '%PDF-') {
        throw apiError(400, 'Choose a valid PDF document.');
    }
    if (file.mimetype.endsWith('/mp4') && file.buffer.toString('ascii', 4, 8) !== 'ftyp') {
        throw apiError(400, 'Choose a valid MP4 or M4A file.');
    }
    if (file.mimetype === 'audio/ogg' && !file.buffer.subarray(0, 100).includes('OpusHead')) {
        throw apiError(400, 'Choose an Ogg file encoded with Opus.');
    }
    const cleanName = String(file.originalname || 'attachment').split(/[\\/]/).at(-1)
        .replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(0, 150);
    const filename = cleanName || `attachment.${format.extension}`;
    const body = new FormData();
    body.append('messaging_product', 'whatsapp');
    body.append('type', file.mimetype);
    body.append('file', new Blob([file.buffer], { type: file.mimetype }), filename);
    const data = await graphRequest({ method: 'post', url: `/${senderId()}/media`, data: body });
    if (!/^\d+$/.test(data?.id || '')) throw apiError(502, 'Meta did not return a media ID.');
    return { id: data.id, type: format.type, filename };
}

async function uploadImageHandle(file) {
    validateImage(file);
    const appId = process.env.META_APP_ID?.trim();
    if (!/^\d+$/.test(appId || '')) throw apiError(503, 'Set META_APP_ID on the backend to upload review and profile images.');
    const session = await graphRequest({
        method: 'post', url: `/${appId}/uploads`,
        params: {
            file_name: file.mimetype === 'image/png' ? 'image.png' : 'image.jpg',
            file_type: file.mimetype, file_length: file.size
        }
    });
    if (!/^upload:[\w.:=%&?+~-]+$/.test(session?.id || '')) throw apiError(502, 'Meta did not return an upload session.');
    const result = await graphRequest({
        method: 'post', url: `/${session.id}`, data: file.buffer,
        headers: {
            Authorization: `OAuth ${process.env.WHATSAPP_TOKEN.trim()}`,
            'Content-Type': 'application/octet-stream',
            file_offset: '0'
        }
    });
    if (!result?.h) throw apiError(502, 'Meta did not return an image handle.');
    return result.h;
}

const profileFields = 'about,address,description,email,profile_picture_url,vertical,websites';

export async function getMetaPhone() {
    return graphRequest({ url: `/${senderId()}`, params: { fields: 'id,display_phone_number,verified_name,quality_rating' } });
}

export async function getBusinessProfile() {
    const data = await graphRequest({ url: `/${senderId()}/whatsapp_business_profile`, params: { fields: profileFields } });
    return data.data?.[0] || {};
}

export async function updateBusinessProfile(fields, file) {
    const phone = senderId();
    const body = { messaging_product: 'whatsapp', ...fields };
    if (file) body.profile_picture_handle = await uploadImageHandle(file);
    return graphRequest({ method: 'post', url: `/${phone}/whatsapp_business_profile`, data: body });
}

export async function createMetaTemplate(template, file) {
    const account = messagingAccountId();
    const components = [...template.components];
    if (file) components.unshift({ type: 'HEADER', format: 'IMAGE', example: { header_handle: [await uploadImageHandle(file)] } });
    return graphRequest({ method: 'post', url: `/${account}/message_templates`, data: { ...template, components } });
}

export async function updateMetaTemplate(id, components, file) {
    if (!/^\d+$/.test(id || '')) throw apiError(400, 'Invalid template ID.');
    if (file) {
        const header = components.find(component => component.type === 'HEADER');
        if (header?.format !== 'IMAGE') throw apiError(400, 'Only an image header can accept a replacement picture.');
        header.example = { header_handle: [await uploadImageHandle(file)] };
    }
    return graphRequest({ method: 'post', url: `/${id}`, data: { components } });
}
