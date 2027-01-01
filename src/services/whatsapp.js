import axios from 'axios';
import { io } from 'socket.io-client';
import vercelConfig from '../../vercel.json';

function configuredEndpoint(value) {
    const endpoint = value?.trim();
    return import.meta.env.DEV || !/^(?:http|ws):\/\//i.test(endpoint || '') ? endpoint : undefined;
}

const deployedSocketOrigin = window.location.hostname === 'whatsapp-webhook-three-ashy.vercel.app'
    ? new URL(vercelConfig.rewrites[0].destination).origin : undefined;
const apiBase = configuredEndpoint(import.meta.env.VITE_API_BASE_URL) || '/api/messages';
const api = axios.create({ baseURL: apiBase, timeout: 25000 });
const socketUrl = configuredEndpoint(import.meta.env.VITE_SOCKET_URL) || (
    /^https?:\/\//i.test(apiBase) ? new URL(apiBase).origin :
        import.meta.env.DEV ? 'http://localhost:5000' : deployedSocketOrigin
);
const authKey = 'whatsapp_dashboard_password';
const password = () => sessionStorage.getItem(authKey) || '';

api.interceptors.request.use(config => {
    const current = password();
    if (current && !config.headers.has('x-dashboard-password')) config.headers.set('x-dashboard-password', current);
    return config;
});

export const socket = io(socketUrl || window.location.origin, {
    autoConnect: false,
    auth: callback => callback({ password: password() }),
    timeout: 8000
});

export const canConnectLive = Boolean(socketUrl);
const response = promise => promise.then(result => result.data);

export function errorText(error, fallback = 'The workspace could not reach the server.') {
    const message = error.response?.data?.error;
    return typeof message === 'string' ? message : fallback;
}

export const getSession = (candidate, signal) => response(api.get('/session', {
    headers: candidate === undefined ? {} : { 'x-dashboard-password': candidate },
    signal
}));
export const storePassword = value => {
    if (value) sessionStorage.setItem(authKey, value);
    else sessionStorage.removeItem(authKey);
};
export const getConversations = signal => response(api.get('/conversations', { signal }));
export const getChatHistory = (phone, before, signal) => response(api.get(`/messages/${encodeURIComponent(phone)}`, {
    params: { before, limit: 45 }, signal
}));
export const markChatRead = (phone, through, signal) => api.post(`/conversations/${encodeURIComponent(phone)}/read`, { through }, { signal });
export const updateSupportState = (phone, action) =>
    response(api.post(`/conversations/${encodeURIComponent(phone)}/support`, { action }));
export const getMessageMedia = (id, signal) => response(api.get(`/media/${id}`, { signal, responseType: 'blob' }));
export const sendTextMessage = (to, text) => response(api.post('/messages', { to, text }));
export const sendMediaMessage = (to, file, text) => {
    const body = new FormData();
    body.append('file', file);
    body.append('to', to);
    body.append('text', text);
    return response(api.post('/messages/send-media', body, { timeout: 65000 }));
};
export const deleteLocalMessage = id => api.delete(`/messages/${encodeURIComponent(id)}`);
export const saveContact = (phone, name) => response(api.post('/contacts', { phone, name }));
export const getTemplatePage = (after, signal) => response(api.get('/templates', { params: { after }, signal }));
function withImage(fields, image) {
    if (!image) return fields;
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) {
        body.append(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
    body.append('image', image);
    return body;
}
export const sendTemplateMessage = (to, name, language, values, image) =>
    response(api.post('/templates/send', withImage({ to, name, language, values }, image), { timeout: 65000 }));
export const submitTemplate = (fields, image) =>
    response(api.post('/templates', withImage(fields, image), { timeout: 65000 }));
export const reviseTemplate = (id, fields, image) =>
    response(api.post(`/templates/${encodeURIComponent(id)}/revision`, withImage(fields, image), { timeout: 65000 }));
export const getBusinessOverview = signal => response(api.get('/business', { signal }));
export const saveBusinessProfile = (fields, image) =>
    response(api.post('/business/profile', withImage(fields, image), { timeout: 65000 }));
export const getContacts = (q, page, signal) => response(api.get('/contacts', { params: { q, page }, signal }));
export const getContactDetails = (phone, signal) => response(api.get(`/contacts/${encodeURIComponent(phone)}`, { signal }));
export const updateContactDetails = (phone, fields) => response(api.post(`/contacts/${encodeURIComponent(phone)}/details`, fields));
export const addContactNote = (phone, text) => response(api.post(`/contacts/${encodeURIComponent(phone)}/notes`, { text }));
export const getCampaigns = signal => response(api.get('/campaigns', { signal }));
export const createCampaign = fields => response(api.post('/campaigns', fields));
export const changeCampaign = (id, action, runAt) => response(api.post(`/campaigns/${id}/action`, { action, runAt }));
export const getRules = signal => response(api.get('/automations', { signal }));
export const saveRule = fields => response(api.post('/automations', fields));
export const mediaLink = url => {
    if (!url) return '';
    return /^https?:\/\//i.test(url) ? url : '';
};
