import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';
import axios from 'axios';
import { verifyWebhook } from '../config/access.js';
import Contact from '../models/Contact.js';
import Message from '../models/Message.js';
import Plan from '../models/OutboundPlan.js';
import Rule from '../models/AutomationRule.js';
import LinkCode from '../models/StudyLinkCode.js';
import { handleWebhook } from '../controllers/messageController.js';
import { updateSupportState } from '../controllers/contactController.js';
import { buildStudyReply, menuReply, studyInput, studyOptions } from '../services/studyHelp.js';
import { isStudySender, processStudyReply, queueStudyHelp, serviceWindow } from '../services/studyHelpQueue.js';
import { callBridge } from '../services/testTayarBridge.js';

const sender = '923000000001';
const botId = '1184051911449283';
const code = '1234567890abcdef1234567890abcdef';
const timestamp = () => String(Math.floor(Date.now() / 1000) - 2);
const metadata = { phone_number_id: botId, display_phone_number: '+92 303 9512277' };
const textMessage = (body, id = 'wamid.test') => ({ from: sender, id, type: 'text', text: { body }, timestamp: timestamp() });
const bodyFor = message => ({
    object: 'whatsapp_business_account',
    entry: [{ changes: [{ field: 'messages', value: { metadata, messages: [message] } }] }]
});
const env = {
    NODE_ENV: 'production', META_APP_SECRET: 'fixture-signing-secret',
    OUTBOUND_WORKER_ENABLED: 'true', DASHBOARD_PASSWORD: 'fixture-password',
    PHONE_NUMBER_ID: botId, TESTTAYAR_STUDY_HELP_ENABLED: '1',
    WHATSAPP_BRIDGE_SECRET: 'fixture-bridge-secret-with-32-characters',
    TESTTAYAR_BASE_URL: 'https://testtayar.pk', WHATSAPP_TOKEN: 'fixture-api'
};
Object.assign(process.env, env);
delete process.env.TESTTAYAR_FLOW_ID;

function middleware(req, signature) {
    let status = 200;
    req.get = () => signature;
    verifyWebhook(req, { status(value) { status = value; return this; }, json() {} }, () => {});
    return status;
}

test('signature, configured phone, real sender, event type and timestamp gate routing', () => {
    const message = textMessage('hello');
    const body = bodyFor(message);
    const req = { body, rawBody: Buffer.from(JSON.stringify(body)) };
    const digest = createHmac('sha256', env.META_APP_SECRET).update(req.rawBody).digest('hex');
    const change = body.entry[0].changes[0];
    assert.equal(middleware(req, 'sha256=incorrect'), 403);
    assert.equal(isStudySender(req, change, message), false);
    assert.equal(middleware(req, 'sha256=' + digest), 200);
    assert.equal(isStudySender(req, change, message), true);
    assert.equal(isStudySender(req, { ...change, field: 'smb_message_echoes' }, message), false);
    assert.equal(isStudySender(req, { ...change, value: { metadata: { ...metadata, phone_number_id: '1' } } }, message), false);
    assert.equal(isStudySender(req, change, { ...message, from: undefined, from_user_id: sender }), false);
    assert.equal(isStudySender(req, change, { ...message, timestamp: '1' }), false);
});

test('fresh search, short context, current affairs and unavailable bridge response', async () => {
    const queries = [];
    const bridge = async input => {
        queries.push(input);
        return input.action === 'search'
            ? { data: { items: [{ title: 'Current WAPDA English guide', summary: 'Fresh result', url: 'https://testtayar.pk/guides/wapda' }] } }
            : { data: { url: 'https://testtayar.pk', checkedAt: '2026-12-23', questions: [{ question: 'Fixture question', answer: 'Fixture answer' }] } };
    };
    const first = await buildStudyReply(studyInput(textMessage('WAPDA computer past papers')), sender, null, null, bridge);
    const next = await buildStudyReply(studyInput(textMessage('sirf English wale')), sender, first.context, null, bridge);
    assert.equal(queries[1].query, 'WAPDA English past papers');
    assert.match(next.text, /Fresh result/);
    const affairs = await buildStudyReply(studyInput(textMessage('taza current affairs')), sender, null, null, bridge);
    assert.deepEqual(queries[2], { action: 'current_affairs' });
    assert.match(affairs.text, /2026-12-23/);
    await buildStudyReply(studyInput(textMessage('current affairs science 2026-11')), sender, null, null, bridge);
    assert.deepEqual(queries[3], { action: 'current_affairs', query: 'science', month: '2026-11' });
    const failure = await buildStudyReply(studyInput(textMessage('WAPDA papers')), sender, null, null, async () => ({ error: 'unavailable' }));
    assert.match(failure.text, /couldn’t answer/);
});

test('account responses use the envelope sender and recheck linkage on every lookup', async () => {
    const other = '923000000002';
    let linked;
    let used = false;
    let calls = 0;
    const bridge = async input => {
        calls++;
        if (input.action === 'verify') {
            if (input.sender !== sender || input.code !== code || used) return { data: { status: 'invalid' } };
            linked = sender;
            used = true;
            return { data: { status: 'linked' } };
        }
        if (input.sender !== linked) return { data: { status: 'not_linked', profileUrl: 'https://testtayar.pk/profile' } };
        return input.action === 'certificates'
            ? { data: { status: 'linked', items: [{ mode: 'Typing', wpm: 67, url: 'https://testtayar.pk/results/c1' }] } }
            : { data: { status: 'linked', bestWpm: 68, latestQuiz: { score: 91, url: 'https://testtayar.pk/results/q1' } } };
    };
    const verify = studyInput(textMessage('LINK ' + code));
    assert.match((await buildStudyReply(verify, other, null, code, bridge)).text, /invalid or expired/);
    const linkedReply = await buildStudyReply(verify, sender, null, code, bridge);
    assert.equal(linkedReply.privateReply, true);
    assert.ok(!linkedReply.text.includes(code));
    assert.match((await buildStudyReply(verify, sender, null, code, bridge)).text, /expired/);
    const progress = studyInput(textMessage('meri typing speed +923000000002'));
    assert.match((await buildStudyReply(progress, sender, null, null, bridge)).text, /68 WPM/);
    assert.match((await buildStudyReply(studyInput(textMessage('latest quiz')), sender, null, null, bridge)).text, /results\/q1/);
    const certificates = studyInput(textMessage('certificate'));
    assert.match((await buildStudyReply(certificates, sender, null, null, bridge)).text, /results\/c1/);
    linked = other;
    assert.match((await buildStudyReply(certificates, sender, null, null, bridge)).text, /Verify your WhatsApp number/);
    linked = undefined;
    assert.match((await buildStudyReply(certificates, other, null, null, bridge)).text, /Verify your WhatsApp number/);
    assert.equal(calls, 8);
});

test('website read failures retry, verify does not retry, and bearer secrets stay on the bridge origin', async t => {
    const original = axios.post;
    t.after(() => { axios.post = original; });
    const calls = [];
    axios.post = async (url, data, options) => {
        calls.push({ url, data, options });
        return { status: 503 };
    };
    assert.deepEqual(await callBridge({ action: 'search', query: 'WAPDA' }), { error: 'unavailable' });
    assert.equal(calls.length, 2);
    assert.deepEqual(await callBridge({ action: 'verify', sender, code }), { error: 'unavailable' });
    assert.equal(calls.length, 3);
    assert.ok(calls.every(call => call.url === 'https://testtayar.pk/api/integrations/whatsapp' &&
        call.options.maxRedirects === 0 && call.options.headers.Authorization === 'Bearer ' + env.WHATSAPP_BRIDGE_SECRET));
});

test('ingress redacts LINK, reserves handoff before queuing, deduplicates and preserves human takeover', async t => {
    const plans = new Map();
    const codes = new Map();
    const stored = [];
    let contact = { phone: sender, tags: [] };
    t.mock.method(Message.prototype, 'save', async function () {
        if (stored.some(record => record.messageId === this.messageId)) throw Object.assign(new Error('duplicate'), { code: 11000 });
        stored.push(this.toObject());
    });
    t.mock.method(Contact, 'updateOne', async () => ({}));
    t.mock.method(Contact, 'findOne', () => ({ select: () => ({ lean: async () => ({ ...contact }) }) }));
    t.mock.method(Contact, 'findOneAndUpdate', (filter, update) => ({ lean: async () => {
        assert.equal(filter.supportRevision, contact.supportRevision ?? null);
        contact = { ...contact, ...update.$set };
        return contact;
    } }));
    t.mock.method(Plan, 'exists', async filter => plans.has(filter.sourceEvent));
    t.mock.method(Plan, 'updateOne', async (filter, update) => {
        if (!plans.has(filter.sourceEvent)) plans.set(filter.sourceEvent, update.$setOnInsert);
    });
    t.mock.method(Rule, 'find', () => { throw new Error('An ordinary automation tried to own a Study Help reply'); });
    t.mock.method(LinkCode, 'updateOne', async (filter, update) => codes.set(filter._id, update.$setOnInsert.sealed));
    const app = { locals: {}, get: () => ({ emit() {} }) };
    const message = textMessage('LINK ' + code, 'wamid.link');
    const body = bodyFor(message);
    const request = { body, app, verifiedMetaWebhook: true };
    const response = { status() { return this; }, json(data) { assert.equal(data.success, true); } };
    await handleWebhook(request, response);
    await handleWebhook(request, response);
    assert.equal(plans.size, 1);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].text, '[TestTayar account link request]');
    assert.ok(!JSON.stringify([...plans.values(), ...codes.values()]).includes(code));

    const handoff = textMessage('Talk to support', 'wamid.handoff');
    const event = bodyFor(handoff).entry[0].changes[0];
    const ingress = { ...request, body: bodyFor(handoff) };
    const received = { from: sender, messageId: handoff.id, timestamp: new Date(Number(handoff.timestamp) * 1000) };
    await queueStudyHelp(ingress, event, handoff, received);
    await queueStudyHelp(ingress, event, handoff, received);
    assert.equal(plans.size, 2);
    assert.equal(contact.supportState, 'needs_reply');
    const question = textMessage('WAPDA paper', 'wamid.paused');
    const queryEvent = bodyFor(question).entry[0].changes[0];
    await queueStudyHelp(ingress, queryEvent, question, { ...received, messageId: question.id });
    assert.equal(plans.size, 2);

    contact = { ...contact, supportState: 'bot', supportRevision: 'resumed', supportUpdatedAt: new Date(Date.now() - 10000) };
    const resumed = textMessage('WAPDA paper', 'wamid.resumed');
    await handleWebhook({ ...ingress, body: bodyFor(resumed) }, response);
    assert.equal(plans.get(resumed.id).study.revision, 'resumed');
    await queueStudyHelp(ingress, event, handoff, received);
    assert.equal(contact.supportState, 'bot');
});

test('queue guard blocks expired and taken-over replies and treats ambiguous sends as uncertain', async t => {
    const now = Date.now();
    const plan = {
        _id: 'plan', sourceEvent: 'wamid.fixture', expiresAt: new Date(now + 10000),
        study: { action: 'app', receivedAt: new Date(now - 10000), revision: 'r' }
    };
    const recipient = { phone: sender, claimId: 'claim' };
    let contact = { supportRevision: 'r', supportState: 'bot' };
    let sends = 0;
    let uncertain = false;
    let stored;
    t.mock.method(Contact, 'findOne', () => ({ select: () => ({ lean: async () => contact }) }));
    t.mock.method(Plan, 'exists', async () => true);
    t.mock.method(axios, 'create', () => ({ request: async () => {
        sends++;
        if (uncertain) throw new Error('network interrupted');
        return { data: { messages: [{ id: 'wamid.accepted' }] } };
    } }));
    const save = async (sent, fields) => { stored = { sent, fields }; };
    const send = (job = plan) => processStudyReply(job, recipient, {}, save);
    assert.equal((await send({ ...plan, study: { ...plan.study, receivedAt: new Date(now - serviceWindow - 50) } })).state, 'skipped');
    contact = { ...contact, supportState: 'agent' };
    assert.equal((await send()).state, 'skipped');
    assert.equal(sends, 0);
    contact = { ...contact, supportState: 'bot' };
    assert.equal((await send()).state, 'accepted');
    assert.match(stored.fields.text, /testtayar.pk\/download/);
    uncertain = true;
    assert.equal((await send()).state, 'review');
    assert.equal(sends, 2);
});

test('operator resume invalidates old jobs and clears the handoff without touching account consent', async t => {
    t.mock.method(Contact, 'findOneAndUpdate', (filter, update) => ({ select: () => ({ lean: async () => {
        assert.equal(filter.phone, sender);
        assert.deepEqual(update.$pull, { tags: 'needs-agent' });
        assert.equal(update.$unset.studyContext, '');
        assert.equal(update.$unset.handoffMessageId, '');
        assert.ok(update.$set.supportRevision);
        assert.ok(!Object.hasOwn(update.$set, 'consent'));
        return { supportState: update.$set.supportState };
    } }) }));
    const req = { params: { phone: sender }, body: { action: 'resume' }, app: { get: () => ({ emit() {} }) } };
    await updateSupportState(req, { json(result) { assert.deepEqual(result, { supportState: 'bot' }); } });
});

test('native list falls back to Flow and text only after definite rejections', async t => {
    const now = Date.now();
    process.env.TESTTAYAR_FLOW_ID = '9999';
    t.after(() => { delete process.env.TESTTAYAR_FLOW_ID; });
    const contact = { supportState: 'bot' };
    t.mock.method(Contact, 'findOne', () => ({ select: () => ({ lean: async () => contact }) }));
    t.mock.method(Plan, 'exists', async () => true);
    t.mock.method(Contact, 'updateOne', async () => ({}));
    const types = [];
    t.mock.method(axios, 'create', () => ({ request: async ({ data }) => {
        types.push(data.interactive?.type || data.type);
        if (data.interactive) throw {
            isAxiosError: true, response: { status: 400, data: { error: { code: 131009 } } }
        };
        return { data: { messages: [{ id: 'wamid.accepted' }] } };
    } }));
    const plan = { _id: 'fixture', expiresAt: new Date(now + 10000), study: { action: 'menu', receivedAt: new Date(now - 100) } };
    const result = await processStudyReply(plan, { phone: sender, claimId: 'claim' }, {}, async () => {});
    assert.equal(result.state, 'accepted');
    assert.deepEqual(types, ['list', 'flow', 'text']);
});

test('Flow and list use the same six menu routes and the list fits WhatsApp limits', () => {
    process.env.TESTTAYAR_FLOW_ID = '9999';
    const reply = menuReply('en');
    delete process.env.TESTTAYAR_FLOW_ID;
    const [list, flow] = reply.interactiveChoices;
    assert.equal(flow.action.parameters.flow_action_payload.screen, 'STUDY_HELP');
    const rows = list.action.sections.flatMap(section => section.rows);
    assert.deepEqual(rows.map(row => row.id), studyOptions.map(([id]) => id));
    assert.ok(rows.every(row => row.title.length <= 24 && row.description.length <= 72));
    assert.ok(list.action.button.length <= 20);
    assert.equal(list.header.text, "TestTayar Study Help");
    assert.equal(studyInput({ type: 'interactive', interactive: { type: 'nfm_reply', nfm_reply: { response_json: '{"choice":"handoff"}' } } }).action, 'handoff');
});

test('reported WhatsApp messages open the right actions and keep pagination on the same query', async () => {
    const open = body => studyInput(textMessage(body));
    const tap = id => studyInput({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id } } });
    assert.equal(open('main menu').action, 'menu');
    assert.equal(open('.').action, 'menu');
    assert.equal(tap('tt_menu').action, 'menu');
    assert.equal(open('ap kon ho').action, 'about');
    assert.equal(open('website per kya kya available ha ?').action, 'about');
    assert.equal(open('download krni ha app').action, 'app');
    for (const prompt of ['preparation notes chia', 'PDF chahiye', 'tyari ke notes bhejo']) {
        const reply = await buildStudyReply(open(prompt), sender);
        assert.match(reply.text, /0318 2402515/);
        assert.match(reply.interactiveChoices[0].body.text, /https:\/\/wa.me\/923182402515/);
        assert.equal(reply.interactiveChoices[0].action.buttons[0].reply.title, 'Main Menu');
    }
    const english = await buildStudyReply(open('search kro English ky mcqs do'), sender, null, null, undefined, async slug => {
        assert.equal(slug, 'english');
        return [{ question: 'Test question?', answer: 'Test answer.' }];
    });
    assert.match(english.text, /\*Answer:\* Test answer/);
    const queries = [];
    const bridge = async request => {
        queries.push(request.query);
        return { data: { items: ['Guide', 'Paper', 'Practice'].map((word, index) => ({ title: 'ECP ' + word, url: 'https://testtayar.pk/guides/ecp-' + index })).concat(
            [{ title: 'Chemistry MCQs', url: 'https://testtayar.pk/mcqs/chemistry' }]) } };
    };
    const first = await buildStudyReply(open('search kro ECP English past papers 2024'), sender, null, null, bridge);
    assert.deepEqual(first.interactiveChoices[0].action.buttons.map(button => button.reply.title), ['Next', 'Main Menu']);
    const second = await buildStudyReply(tap('tt_next'), sender, first.context, null, bridge);
    assert.match(second.text, /ECP Practice/);
    assert.doesNotMatch(second.text, /Chemistry/);
    assert.deepEqual(second.interactiveChoices[0].action.buttons.map(button => button.reply.title), ['Previous', 'Main Menu']);
    const previous = await buildStudyReply(tap('tt_previous'), sender, second.context, null, bridge);
    assert.match(previous.text, /ECP Guide/);
    assert.deepEqual(queries, Array(3).fill('ECP English past papers 2024'));
});


test('screenshot flow returns tappable options for verification, progress and the main menu', async () => {
    const tap = (type, id) => studyInput({ type: 'interactive', interactive: { type, [type]: { id } } });
    const rows = reply => reply.interactiveChoices[0].action.sections.flatMap(section => section.rows);
    const buttons = reply => reply.interactiveChoices[0].action.buttons.map(button => button.reply.title);
    const requests = [];
    let linked = false;
    const bridge = async request => {
        requests.push(request);
        if (!linked && request.action !== 'verify') return { data: { status: 'not_linked' } };
        if (request.action === 'verify') linked = true;
        return { data: { status: 'linked', bestWpm: 44, latestTyping: { wpm: 40, accuracy: 95 },
            latestQuiz: { correct: 9, total: 10 }, items: [] } };
    };
    const run = job => buildStudyReply(job, sender, null, code, bridge);
    const menu = await run(tap('button_reply', 'tt_menu'));
    assert.equal(menu.interactiveChoices[0].action.button, 'Open Main Menu');
    const progress = rows(menu).find(row => row.id === 'progress_menu');
    const verify = await run(tap('list_reply', progress.id));
    assert.deepEqual(buttons(verify), ['Check verification', 'Main Menu']);
    assert.equal(verify.privateReply, true);
    assert.match(verify.text, /profile#whatsapp/);
    const stillPending = await run(studyInput(textMessage('done')));
    assert.match(stillPending.text, /hasn’t been verified/);
    assert.ok(requests.every(request => request.action === 'progress' && request.sender === sender));
    const linkedReply = await run(studyInput(textMessage('LINK ' + code)));
    const linkedCheck = await run(tap('button_reply', 'tt_check_link'));
    assert.deepEqual(rows(linkedReply).map(row => row.title), ['Typing Speed', 'Latest Quiz', 'Certificates', 'Main Menu']);
    assert.deepEqual(rows(linkedReply), rows(linkedCheck));
    assert.equal(linkedReply.privateReply, true);
    assert.doesNotMatch(linkedReply.text, /Ask for/);
    const typing = await run(tap('list_reply', 'tt_typing'));
    assert.match(typing.text, /44 WPM/);
    assert.match(typing.text, /40 WPM/);
    assert.deepEqual(buttons(typing), ['Progress Menu', 'Main Menu']);
    assert.match((await run(tap('list_reply', 'tt_quiz'))).text, /9\/10/);
    assert.match((await run(tap('list_reply', 'tt_certificates'))).text, /no certificates yet/);
    assert.equal((await run(tap('list_reply', 'tt_menu'))).interactiveChoices[0].action.button, 'Open Main Menu');
    const app = await run(tap('list_reply', 'app'));
    assert.deepEqual(buttons(app), ['Main Menu']);
    assert.match(app.interactiveChoices[0].body.text, /https:\/\/testtayar.pk\/download/);
    const find = await run(tap('list_reply', 'find'));
    assert.ok(rows(find).some(row => row.id === 'tt_subjects'));
    const subjectList = await run(tap('list_reply', 'tt_subjects'));
    assert.equal(rows(subjectList).length, 10);
    assert.deepEqual(tap('list_reply', 'tt_subject_english'), { action: 'sample_mcqs', query: 'English', locale: 'en' });
    const staleNext = await run(tap('button_reply', 'tt_next'));
    assert.deepEqual(buttons(staleNext), ['Main Menu']);
});
