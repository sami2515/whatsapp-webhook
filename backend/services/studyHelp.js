import { randomUUID } from 'node:crypto';
import { callBridge, getStudyQuestions, testTayarUrl } from './testTayarBridge.js';

const home = 'https://testtayar.pk';
const profile = home + '/profile#whatsapp';
const support = 'https://wa.me/923182402515';

export const studyOptions = [
    ['find', 'Find study material', 'Search MCQs, past papers and guides by exam or subject'],
    ['current_affairs', 'Latest Current Affairs', 'Read recent questions from TestTayar'],
    ['progress_menu', 'Progress & certificates', 'See typing speed, quiz results and earned certificates'],
    ['account', 'Account help', 'Sign in, reset your password or connect WhatsApp'],
    ['app', 'Get the Android app', 'Download from TestTayar or Uptodown'],
    ['handoff', 'Talk to support', 'Get help from the TestTayar team']
];
const optionIds = new Set(studyOptions.map(([id]) => id));
const replyActions = {
    tt_menu: { action: 'menu' },
    tt_progress: { action: 'progress_menu' },
    tt_check_link: { action: 'check_link' },
    tt_typing: { action: 'progress', query: 'wpm' },
    tt_quiz: { action: 'progress', query: 'quiz' },
    tt_certificates: { action: 'certificates' },
    tt_subjects: { action: 'subjects' },
    tt_papers: { action: 'directory', query: 'papers' },
    tt_guides: { action: 'directory', query: 'guides' },
    tt_typing_practice: { action: 'directory', query: 'typing' },
    tt_notes: { action: 'notes' },
    handoff: { action: 'handoff' },
    tt_next: { action: 'navigate', query: 'next' },
    tt_previous: { action: 'navigate', query: 'previous' }
};
const mainMenu = ['tt_menu', 'Main Menu'];
function replyButtons(text, buttons) {
    return { type: 'button', body: { text }, action: {
        buttons: buttons.map(([id, title]) => ({ type: 'reply', reply: { id, title } }))
    } };
}
function withButtons(text, buttons = [mainMenu]) {
    const fallback = buttons.map(([, title]) => title).join(' / ');
    return { text: text + '\n\n' + 'Reply ' + fallback, interactiveChoices: [replyButtons(text, buttons)] };
}
function withUrl(text, label, url) {
    return withButtons(text + '\n\n*' + label + '*\n' + url);
}
function listMessage(text, button, sections, header) {
    return { type: 'list', ...(header ? { header } : {}), body: { text }, action: {
        button,
        sections: sections.map(([title, rows]) => ({
            title,
            rows: rows.map(([id, title, description]) => ({ id, title, ...(description ? { description } : {}) }))
        }))
    } };
}
const subjects = [
    [/\b(?:computer(?: science| knowledge)?|computers|it)\b/i, 'Computer'],
    [/\benglish\b/i, 'English'], [/\b(?:maths?|mathematics)\b/i, 'Mathematics'],
    [/\bpakistan studies\b/i, 'Pakistan Studies'], [/\b(?:islamic studies|islamiat|islamiyat)\b/i, 'Islamic Studies'],
    [/\b(?:general knowledge|gk)\b/i, 'General Knowledge'], [/\b(?:urdu|science|physics|chemistry|biology)\b/i, null]
];
const examPattern = /\b(?:WAPDA|FPSC|PPSC|SPSC|KPPSC|BPSC|NTS|CSS|PMS|ETEA|SPSC|PTS|FIA|ASF|NADRA|ISSB|HEC|ECP|NAB|ANF|SIBA|Railways|MDCAT|ECAT|Police)\b/i;
const localeOf = text => /\b(?:meri|mera|mere|mujhe|sirf|wale|wali|taza|taaza|chahiye|chia|chaiye|kro|krni|krna|kon|kaun|ap|aap|per|ky|ha|kya|kese|kaise|hain|bhejo|dikhao|salam|assalam|nahi|karo|batao|karna|kholo|dijiye|walay|madad|agla|pichla)\b/i.test(text) ? 'ur' : 'en';
const textResult = (text, privateReply = false) => ({ text, privateReply });

export function linkCommand(text) {
    return typeof text === 'string' && /^LINK\b/i.test(text.trim());
}

export function redactLink(text) {
    if (typeof text !== 'string') return '';
    if (linkCommand(text)) return '[TestTayar account link request]';
    return text.replace(/\bLINK\s+[A-Za-z0-9_-]{32}(?![A-Za-z0-9_-])/gi, '[TestTayar account link request]');
}

export function linkCode(text) {
    // The site's prepared message contains a single 32-character URL-safe code.
    return /^LINK ([A-Za-z0-9_-]{32})$/.exec(text || '')?.[1];
}

export function studyInput(message) {
    const text = message.type === 'text' && typeof message.text?.body === 'string' ? message.text.body : '';
    if (linkCommand(text)) return { action: 'verify', locale: 'en', code: linkCode(text) };
    if (message.type === 'interactive') {
        const payload = message.interactive;
        let id;
        switch (payload?.type) {
            case 'button_reply': id = payload.button_reply?.id; break;
            case 'list_reply': id = payload.list_reply?.id; break;
            case 'nfm_reply':
                try { id = JSON.parse(payload.nfm_reply?.response_json || '{}')?.choice; }
                catch { return { action: 'menu', locale: 'en' }; }
                return optionIds.has(id) ? { action: id, locale: 'en' } : { action: 'menu', locale: 'en' };
            default: return null;
        }
        if (typeof id !== 'string') return null;
        if (Object.hasOwn(replyActions, id)) return { ...replyActions[id], locale: 'en' };
        if (payload.type === 'list_reply' && optionIds.has(id)) return { action: id, locale: 'en' };
        if (payload.type === 'list_reply' && subjectRows.some(([rowId]) => rowId === id)) {
            return { action: 'sample_mcqs', query: Object.keys(subjectSlugs).find(subject => 'tt_subject_' + subjectSlugs[subject] === id), locale: 'en' };
        }
        return null;
    }
    const trimmed = redactLink(text).trim()
        .replace(/^Study help\r?\nPage: https:\/\/testtayar\.pk\/[^\s]+$/i, 'Study help');
    if (!trimmed) return null;
    const query = trimmed.slice(0, 300);
    const chosen = query.toLowerCase();
    const locale = localeOf(query);
    const result = action => ({ action, locale });
    if (/^(?:agent|human|support|talk to support|human support|talk to (?:an? )?(?:agent|human)|support se baat)$/i.test(query)) return result('handoff');
    if (/^(?:stop|unsubscribe|opt out|opt-out)$/i.test(query)) return result('opt_out');
    if (/^(?:done|verified|linked|check verification|check (?:my )?link|verify ho (?:gaya|gya)|ho g(?:aya|ya))[!.? ]*$/i.test(query)) return result('check_link');
    if (/^(?:my )?(?:progress(?: menu)?|progress & certificates|view progress)[!.? ]*$/i.test(query)) return result('progress_menu');
    if (/^(?:find study material|mcqs|subjects)[!.? ]*$/i.test(query)) return result('find');
    const byNumber = studyOptions[Number(chosen) - 1]?.[0];
    if (/^[1-6]$/.test(chosen)) return result(byNumber);
    if (/^[\p{P}\p{S}\s]+$/u.test(query) || /^(?:hi|hello|hey|(?:main |show |open )?menu|main m(?:e|a|aa)nu|start|help|study help|a(?:s+)?s?alam(?:[ -]o)?(?:[ -]alaikum)?|salam)[!.? ]*$/i.test(query)) return result('menu');
    if (/\b(?:who are you|(?:ap|aap|tum) (?:kon|kaun|koun) (?:ho|hain)|website .{0,35}(?:available|kya)|what (?:is|s) available|what can (?:i|you) do)\b/i.test(query)) return result('about');
    if (/\b(?:notes?|pdfs?|handouts?|compendium|study material)\b/i.test(query) &&
        !/\b(?:current affairs|download (?:the )?app)\b/i.test(query)) return result('notes');
    if (/\b(?:app|apk|android|uptodown)\b/i.test(query) &&
        /(?:^(?:app|apk|android|uptodown)$|\b(?:download|install|uptodown|kahan|chahiye|chia)\b|android app)/i.test(query)) return result('app');
    const subject = findSubject(query);
    if (subject && /\bmcqs?\b/i.test(query) && !/\b(?:paper|papers|current affairs)\b/i.test(query) && !examPattern.test(query)) {
        return { ...result('sample_mcqs'), query: subject };
    }
    if (/\b(?:certificate|certificates)\b/i.test(query)) return result('certificates');
    if (/\b(?:typing|wpm|accuracy|progress|streak|mistakes|latest quiz|my results|my attempts)\b/i.test(query) &&
        !/\b(?:practice|paper|papers|[mq]cqs|how to|syllabus)\b/i.test(query)) {
        let metric = 'overview';
        if (/latest quiz/i.test(query)) metric = 'quiz';
        else if (/latest typing|last typing/i.test(query)) metric = 'typing';
        else if (/accuracy/i.test(query)) metric = 'accuracy';
        else if (/streak/i.test(query)) metric = 'streak';
        else if (/mistakes/i.test(query)) metric = 'mistakes';
        else if (/typing|wpm/i.test(query)) metric = 'wpm';
        return { ...result('progress'), query: metric };
    }
    if (/\b(?:current affairs|current events|taza khabrein|latest news)\b/i.test(query)) {
        return { ...result('current_affairs'), query };
    }
    if (/\b(?:login|log in|sign in|password|link account|verify number|account help)\b/i.test(query)) return result('account');
    if (/^(?:app|android|apk)$/i.test(query) || /\b(?:android app|download (?:the )?app|app download)\b/i.test(query)) return result('app');
    if (/^(?:next|more|previous|back|agla|pichla)(?: (?:result|page|paper|papers))?$/i.test(query)) {
        return { ...result('navigate'), query: /^(?:previous|back|pichla)/i.test(query) ? 'previous' : 'next' };
    }
    return { ...result('search'), query };
}

export function menuReply(locale) {
    const text = locale === 'ur' ? 'Papers, MCQs ya apni progress dekhne ke liye menu kholein. Aap apna sawal bhi likh sakte hain.' :
        'Find exam material, check your progress or get help from the TestTayar team. Open the menu or type your question.';
    const fallback = '*TestTayar Study Help*\n\n' + text + '\n\n' + studyOptions.map(([, title], i) => `${i + 1}. ${title}`).join('\n');
    const header = { type: 'text', text: 'TestTayar Study Help' };
    const list = listMessage(text, 'Open Main Menu', [
        [locale === 'ur' ? 'Tayari' : 'Exam preparation', studyOptions.slice(0, 2)],
        [locale === 'ur' ? 'Account aur madad' : 'Account & support', studyOptions.slice(2)]
    ], header);
    const flowId = process.env.TESTTAYAR_FLOW_ID;
    const flow = /^\d+$/.test(flowId || '') ? { type: 'flow', header, body: { text }, action: {
        name: 'flow', parameters: {
            flow_message_version: '3', flow_id: flowId, flow_cta: 'Explore Study Help', flow_token: randomUUID(),
            flow_action: 'navigate', flow_action_payload: { screen: 'STUDY_HELP' }
        }
    } } : null;
    return { text: fallback, interactiveChoices: [list, flow].filter(Boolean) };
}

const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
function signedInLink(value) {
    const link = testTayarUrl(value);
    if (!link) return '';
    const url = new URL(link);
    if (/(?:^|\/)(?:verify|verification|verify-certificate)(?:\/|$)/i.test(url.pathname) ||
        [...url.searchParams.keys()].some(key => /token|secret/i.test(key))) return '';
    return link;
}
const protectedLink = value => signedInLink(value) || profile;
const displayDate = value => clean(value, 28).match(/^\d{4}-\d{2}(?:-\d{2})?/)?.[0] || '';
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const metric = (label, value, suffix = '') => number(value) === null ? '' : `${label}: ${value}${suffix}`;

function unavailable(error, ur) {
    if (error === 'input') return ur ? 'Yeh request samajh nahi aayi. Chhota sawal dobara bhejein.' : 'I couldn’t use that request. Try a shorter question.';
    return ur ? 'TestTayar abhi jawab nahi de saka. Thori dair baad dobara koshish karein.' :
        'TestTayar couldn’t answer right now. Please try again shortly.';
}

function findSubject(query) {
    for (const [pattern, name] of subjects) {
        const match = query.match(pattern);
        if (match) return name || match[0].toLowerCase();
    }
    return '';
}

function searchState(query, previous, navigation) {
    const followup = Boolean(previous) && (/\b(?:sirf|only|just|wale|wali|walay)\b/i.test(query) || /^(?:english|computer|urdu|maths?|mathematics)$/i.test(query));
    const subject = findSubject(query) || ((followup || navigation) ? previous?.subject : '') || '';
    const exam = query.match(examPattern)?.[0]?.toUpperCase() || ((followup || navigation) ? previous?.exam : '') || '';
    const detectedKind = /\b(?:past papers?|paper)\b/i.test(query) ? 'past papers' :
        /\b(?:jobs?|vacanc(?:y|ies))\b/i.test(query) ? 'jobs' : 'MCQs';
    const kind = (followup || navigation) ? previous?.kind || detectedKind : detectedKind;
    const position = navigation ? Math.max(0, (previous?.position || 0) + (query === 'previous' ? -2 : 2)) : 0;
    const cleaned = query.replace(/\b(?:search|kro|karo|kar|do|dikhao|bhejo|mujhe|ky|ke|ka|ki|chahiye|chia|please)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    const lookup = navigation ? previous.lookup || [exam, subject, kind].filter(Boolean).join(' ')
        : followup ? [exam, subject, kind].filter(Boolean).join(' ') : cleaned || query;
    return { subject, exam, kind, position, lookup };
}

async function searchReply(action, query, previous, ur, bridge) {
    const navigation = action === 'navigate';
    if (navigation && !previous?.lookup && !previous?.kind) return withButtons(ur ? 'Pehle exam ya subject ka naam bhejein.' : 'First send an exam or subject to search.');
    const state = searchState(query, previous, navigation);
    const response = await bridge({ action: 'search', query: state.lookup });
    if (response.error || !Array.isArray(response.data?.items)) return withButtons(unavailable(response.error, ur));
    let items = response.data.items.filter(item => testTayarUrl(item?.url) && clean(item.title, 120));
    if (state.exam && state.kind === 'past papers') {
        const exam = state.exam.toLowerCase();
        items = items.filter(item => new RegExp('\\b' + exam + '\\b', 'i').test(item.title + ' ' + new URL(item.url).pathname));
    }
    if (!items.length) return withButtons(ur ? 'Is search ka match nahi mila. Exam ya subject ka naam bhejein.' :
        'No matching material. Try sending the exam or subject name.');
    const offset = Math.min(state.position, Math.floor((items.length - 1) / 2) * 2);
    const lines = items.slice(offset, offset + 2).map((item, i) =>
        [(offset + i + 1) + '. ' + bold(item.title, 100), brief(item.summary, 125), testTayarUrl(item.url)].filter(Boolean).join('\n'));
    if (state.kind === 'jobs') lines.push(ur ? 'Deadline original notice se confirm karein.' : 'Confirm the deadline in the original notice.');
    const prefix = '*Search results* · ' + (offset + 1) + '–' + Math.min(offset + 2, items.length) + ' of ' + items.length;
    const buttons = [...(offset > 0 ? [['tt_previous', 'Previous']] : []),
        ...(offset + 2 < items.length ? [['tt_next', 'Next']] : []), mainMenu];
    return { ...withButtons([prefix, ...lines].join('\n\n'), buttons),
        context: { subject: state.subject, exam: state.exam, kind: state.kind, position: offset, lookup: state.lookup } };
}

const bold = (value, limit) => '*' + clean(value, limit).replace(/[*_~\n]/g, ' ') + '*';
function brief(value, limit) {
    const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (text.length <= limit) return text;
    const sentence = text.slice(0, limit).match(/^.*[.!?](?=\s|$)/)?.[0];
    return sentence || text.slice(0, limit).replace(/\s+\S*$/, '') + '…';
}
function explanation(value) {
    const text = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
    if (text.length <= 130) return text;
    return text.slice(0, 130).match(/^.*[.!?](?=\s|$)/)?.[0] || '';
}
function questionList(questions) {
    return questions.slice(0, 2).map((item, i) => [
        (i + 1) + '. ' + bold(item.question, 185),
        '*Answer:* ' + clean(item.answer, 90),
        explanation(item.explanation)
    ].filter(Boolean).join('\n'));
}

async function affairsReply(query, ur, bridge) {
    const month = query?.match(/\b\d{4}-(?:0[1-9]|1[0-2])\b/)?.[0];
    const filter = (query || '').replace(/\b(?:latest|recent|taza|taaza|current affairs|current events|news|mcqs|questions|show|give|me|meri|sirf|wale|please|for|about|of|in|ke|ki|ka|today|kro|karo|do|bhejo|dikhao|ky|chahiye|chia|hai|ha|dijiye)\b/gi, ' ')
        .replace(/\b\d{4}-(?:0[1-9]|1[0-2])\b/g, ' ').replace(/[^\p{L}\p{N} -]/gu, ' ').replace(/\s+/g, ' ').trim();
    const result = await bridge({ action: 'current_affairs', ...(month ? { month } : {}), ...(filter ? { query: filter } : {}) });
    if (result.error || !Array.isArray(result.data?.questions)) return withButtons(unavailable(result.error, ur));
    const source = testTayarUrl(result.data.url) || home;
    const questions = result.data.questions.filter(item => clean(item?.question, 180) && clean(item?.answer, 90));
    const date = displayDate(questions[0]?.eventDate) || displayDate(questions[0]?.month) || displayDate(result.data.checkedAt);
    const lines = questionList(questions);
    const empty = ur ? 'Is filter ke liye published sawal nahi mila.' : 'No published questions matched that filter.';
    return withUrl(['*Latest Current Affairs*' + (date ? ' · ' + date : ''), ...(lines.length ? lines : [empty])].join('\n\n'),
        'Practise more', source);
}

const subjectSlugs = {
    Computer: 'computer', English: 'english', Mathematics: 'mathematics', 'Pakistan Studies': 'pakistan-studies',
    'Islamic Studies': 'islamiat', 'General Knowledge': 'general-knowledge', urdu: 'urdu',
    science: 'everyday-science', physics: 'physics', chemistry: 'chemistry', biology: 'biology'
};

const subjectRows = Object.entries(subjectSlugs).slice(0, 8)
    .map(([subject, slug]) => ['tt_subject_' + slug, subject.charAt(0).toUpperCase() + subject.slice(1), 'Open practice questions']);

const directory = {
    papers: ['Solved past papers', '/past-papers', 'Open past papers'],
    guides: ['Job and exam guides', '/guides', 'Open guides'],
    typing: ['Typing practice', '/typing-test', 'Open typing tests']
};

function studyMaterial(ur) {
    const body = ur ? 'Category select karein ya apne exam aur subject ka naam bhejein.' :
        'Choose a category or send the name of your exam and subject.';
    return {
        ...withButtons(body, [['tt_subjects', 'MCQ subjects'], mainMenu]),
        interactiveChoices: [listMessage(body, 'Study material', [['Choose a category', [
            ['tt_subjects', 'MCQ subjects', 'Choose a subject and see sample questions'],
            ['tt_papers', 'Solved past papers', 'Find papers by exam or testing agency'],
            ['tt_guides', 'Job and exam guides', 'Find application and preparation guides'],
            ['tt_typing_practice', 'Typing tests', 'Practise for clerical and data-entry tests'],
            ['tt_notes', 'Notes and PDFs', 'Ask Sami for material for your exam'],
            mainMenu
        ]]])]
    };
}

function subjectMenu(ur) {
    const body = ur ? 'MCQs ke liye subject select karein.' : 'Choose a subject to see sample questions.';
    return {
        ...withUrl(body, 'Browse all subjects', home + '/mcqs'),
        interactiveChoices: [listMessage(body, 'Choose subject', [
            ['Popular subjects', subjectRows],
            ['Navigation', [['find', 'Study material'], mainMenu]]
        ])]
    };
}

async function sampleQuestions(subject, readQuestions) {
    if (!Object.hasOwn(subjectSlugs, subject)) return menuReply('en');
    const slug = subjectSlugs[subject];
    const url = home + '/mcqs/' + slug;
    try {
        const questions = await readQuestions(slug);
        const lines = questionList(questions);
        if (lines.length) return withUrl([bold(subject + ' MCQs', 50), ...lines].join('\n\n'), 'Practise more', url);
    } catch { /* The website link remains useful if its question API is unavailable. */ }
    return withUrl('Open the published ' + subject + ' practice questions.', 'Open MCQs', url);
}

const accountNav = [['tt_progress', 'Progress Menu'], mainMenu];
const verifyNav = [['tt_check_link', 'Check verification'], mainMenu];

function privateButtons(text, buttons = accountNav) {
    return { ...withButtons(text, buttons), privateReply: true };
}

function progressMenu(ur, linked = false) {
    const text = (linked ? '*WhatsApp linked*\n\n' : '') +
        (ur ? 'Apna result dekhne ke liye option select karein.' : 'Choose the result you’d like to see.');
    const rows = [
        ['tt_typing', 'Typing Speed', 'Best speed and your latest typing result'],
        ['tt_quiz', 'Latest Quiz', 'Your most recent MCQ quiz score'],
        ['tt_certificates', 'Certificates', 'See your earned typing certificates']
    ];
    return {
        text: text + '\n\n' + [...rows, mainMenu].map(([, title]) => '• ' + title).join('\n'),
        privateReply: true,
        interactiveChoices: [listMessage(text, 'View My Results', [['My results', rows], ['Navigation', [mainMenu]]])]
    };
}

function verificationReply(ur, link, reason = '') {
    const instructions = ur
        ? '*WhatsApp verify karein*\nProfile link kholein, apna number save karein aur *Verify on WhatsApp* tap karein. Phir *Open WhatsApp to verify* tap karein aur tayyar message send karein.'
        : '*Verify your WhatsApp number*\nOpen your signed-in profile, save your number and tap *Verify on WhatsApp*. Then tap *Open WhatsApp to verify* and send the prepared message.';
    return privateButtons([reason, instructions, link].filter(Boolean).join('\n\n'), verifyNav);
}

async function accountReply(job, sender, code, ur, bridge) {
    const isVerify = job.action === 'verify';
    if (isVerify && !code) return verificationReply(ur, profile);
    const action = ['progress_menu', 'check_link'].includes(job.action) ? 'progress' : job.action;
    const response = await bridge({ action, sender, ...(isVerify ? { code } : {}) });
    const result = response.data;
    if (response.error || !result) return privateButtons(unavailable(response.error, ur),
        job.action === 'check_link' || isVerify ? verifyNav : accountNav);
    const link = protectedLink(result.profileUrl);
    if (isVerify) {
        if (result.status === 'linked') return progressMenu(ur, true);
        if (result.status === 'already_linked') return verificationReply(ur, link,
            'This number belongs to another TestTayar account. Disconnect it there before verifying it here.');
        if (result.status === 'invalid') return verificationReply(ur, link,
            'This link is invalid or expired for this number. Get a new verification message from your profile.');
        return privateButtons(unavailable(undefined, ur), verifyNav);
    }
    if (result.status === 'not_linked') return verificationReply(ur, link, job.action === 'check_link'
        ? (ur ? 'Is number ki verification abhi baqi hai.' : 'This number hasn’t been verified yet.') : '');
    if (result.status !== 'linked') return privateButtons(unavailable(undefined, ur));
    if (job.action === 'progress_menu' || job.action === 'check_link') {
        return progressMenu(ur, job.action === 'check_link');
    }
    if (job.action === 'certificates') {
        if (!Array.isArray(result.items)) return privateButtons(unavailable(undefined, ur));
        const items = result.items.slice(0, 3).map(item => {
            const details = [clean(item.mode, 45), metric('WPM', item.wpm), metric('Accuracy', item.accuracy, '%'),
                displayDate(item.issuedAt)].filter(Boolean).join(' · ');
            return [details, signedInLink(item.url)].filter(Boolean).join('\n');
        }).filter(Boolean);
        return privateButtons(['*My Certificates*', ...(items.length ? items :
            [ur ? 'Abhi koi certificate nahi mila.' : 'You have no certificates yet.']), protectedLink(result.url)].join('\n\n'));
    }
    const typing = result.latestTyping;
    const quiz = result.latestQuiz;
    const byMetric = {
        wpm: result.totalTypingAttempts === 0 ? [] : [
            metric(ur ? 'Behtareen typing speed' : 'Best typing speed', result.bestWpm, ' WPM'),
            metric('Latest typing speed', typing?.wpm, ' WPM'), metric('Latest accuracy', typing?.accuracy, '%'), signedInLink(typing?.url)
        ],
        accuracy: [metric('Average accuracy', result.averageAccuracy, '%')],
        streak: [metric('Current streak', result.currentStreak)],
        mistakes: [metric('Saved mistakes', result.savedMistakes)],
        typing: [metric('Latest typing', typing?.wpm, ' WPM'), metric('Accuracy', typing?.accuracy, '%'), signedInLink(typing?.url)],
        quiz: [number(quiz?.correct) !== null && number(quiz?.total) !== null
            ? 'Latest quiz score: ' + quiz.correct + '/' + quiz.total : metric('Latest quiz score', quiz?.score), signedInLink(quiz?.url)],
        overview: [clean(result.targetExam, 80), metric('Best typing', result.bestWpm, ' WPM'), metric('Average accuracy', result.averageAccuracy, '%'),
            metric('Typing attempts', result.totalTypingAttempts), metric('MCQs solved', result.totalMcqsSolved), metric('Current streak', result.currentStreak)]
    };
    const metrics = (byMetric[job.query] || byMetric.overview).filter(Boolean);
    const heading = { wpm: 'My Typing Speed', quiz: 'My Latest Quiz' }[job.query] || 'My Progress';
    const empty = ur ? 'Abhi koi result nahi mila.' : 'You have no saved results for this yet.';
    return privateButtons(['*' + heading + '*', (metrics.length ? metrics : [empty]).join('\n'), protectedLink(result.url)].join('\n\n'));
}

export async function buildStudyReply(job, sender, previous, code, bridge = callBridge, readQuestions = getStudyQuestions) {
    const ur = job.locale === 'ur';
    switch (job.action) {
        case 'menu': return menuReply(job.locale);
        case 'about': return withButtons((ur ? '*Main TestTayar Study Help hoon.*' : '*I’m TestTayar Study Help.*') +
            '\n\n1. MCQs and past papers\n2. Typing tests and exam guides\n3. Current Affairs\n4. My progress and certificates\n5. Account and Android app help');
        case 'notes': return withUrl(ur ?
            '*Preparation notes aur PDFs*\nSami ko apne exam, post ya department ka naam bhejein.\n*0318 2402515*' :
            '*Preparation notes and PDFs*\nSend Sami the name of your exam, post or department.\n*0318 2402515*',
            'Chat with Sami', support);
        case 'sample_mcqs': return sampleQuestions(job.query, readQuestions);
        case 'find': return studyMaterial(ur);
        case 'subjects': return subjectMenu(ur);
        case 'directory': {
            if (!Object.hasOwn(directory, job.query)) return studyMaterial(ur);
            const [title, path, label] = directory[job.query];
            return withUrl(bold(title, 40), label, home + path);
        }
        case 'search':
        case 'navigate': return searchReply(job.action, job.query, previous, ur, bridge);
        case 'current_affairs': return affairsReply(job.query, ur, bridge);
        case 'progress_menu':
        case 'check_link':
        case 'progress':
        case 'certificates':
        case 'verify': return accountReply(job, sender, code, ur, bridge);
        case 'account': return withButtons(['*Account help*', 'Sign in: ' + home + '/login',
            'Reset password: ' + home + '/forgot-password',
            'Manage your WhatsApp number: ' + profile].join('\n\n'),
            [['tt_check_link', 'Check verification'], ['handoff', 'Talk to support'], mainMenu]);
        case 'app': {
            const candidate = process.env.TESTTAYAR_UPTODOWN_URL || '';
            let mirror = '';
            try {
                const url = new URL(candidate);
                if (url.protocol === 'https:' && !url.username && !url.password && url.hostname.endsWith('.uptodown.com')) mirror = url.href;
            } catch { /* A store listing is optional until published. */ }
            const text = ['*TestTayar for Android*', mirror && ('Uptodown: ' + mirror)].filter(Boolean).join('\n\n');
            return withUrl(text, 'Download Android app', home + '/download');
        }
        case 'handoff': return textResult(ur ? `Aap ka chat team ke liye mark kar diya hai. Support se yahan rabta karein: ${support}` :
            `I’ve flagged this chat for our team. You can also contact support here: ${support}`);
        default: return withButtons(unavailable(undefined, ur));
    }
}
