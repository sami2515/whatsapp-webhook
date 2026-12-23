import { randomUUID } from 'node:crypto';
import { callBridge, testTayarUrl } from './testTayarBridge.js';

const home = 'https://testtayar.pk';
const profile = home + '/profile';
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
const subjects = [
    [/\b(?:computer(?: science| knowledge)?|computers|it)\b/i, 'Computer'],
    [/\benglish\b/i, 'English'], [/\b(?:maths?|mathematics)\b/i, 'Mathematics'],
    [/\bpakistan studies\b/i, 'Pakistan Studies'], [/\b(?:islamic studies|islamiat|islamiyat)\b/i, 'Islamic Studies'],
    [/\b(?:general knowledge|gk)\b/i, 'General Knowledge'], [/\b(?:urdu|science|physics|chemistry|biology)\b/i, null]
];
const examPattern = /\b(?:WAPDA|FPSC|PPSC|SPSC|KPPSC|BPSC|NTS|CSS|PMS|ETEA|SPSC|PTS|FIA|ASF|NADRA|ISSB|HEC|MDCAT|ECAT|Police)\b/i;
const localeOf = text => /\b(?:meri|mera|mere|mujhe|sirf|wale|wali|taza|taaza|chahiye|kya|kese|kaise|hain|bhejo|dikhao|salam|assalam|nahi|karo|batao|karna|kholo|dijiye|walay|madad|agla|pichla)\b/i.test(text) ? 'ur' : 'en';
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
        let action = payload?.list_reply?.id;
        if (payload?.type === 'nfm_reply') {
            try { action = JSON.parse(payload.nfm_reply?.response_json || '{}').choice; }
            catch { return null; }
        }
        return optionIds.has(action) ? { action, locale: 'en' } : null;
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
    const byNumber = ['find', 'current_affairs', 'progress_menu', 'account', 'app', 'handoff'][Number(chosen) - 1];
    if (/^[1-6]$/.test(chosen)) return result(byNumber);
    if (/^(?:hi|hello|hey|menu|start|help|study help|a(?:s+)?s?alam(?:[ -]o)?(?:[ -]alaikum)?|salam)[!. ]*$/i.test(query)) return result('menu');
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
    const rows = studyOptions.map(([id, title, description]) => ({ id, title, description }));
    const header = { type: 'text', text: 'TestTayar Study Help' };
    const list = { type: 'list', header, body: { text }, action: {
        button: locale === 'ur' ? 'Menu kholein' : 'Explore Study Help',
        sections: [
            { title: locale === 'ur' ? 'Tayari' : 'Exam preparation', rows: rows.slice(0, 2) },
            { title: locale === 'ur' ? 'Account aur madad' : 'Account & support', rows: rows.slice(2) }
        ]
    } };
    const flowId = process.env.TESTTAYAR_FLOW_ID;
    const flow = /^\d+$/.test(flowId || '') ? { type: 'flow', header, body: { text }, action: {
        name: 'flow', parameters: {
            flow_message_version: '3', flow_id: flowId, flow_cta: 'Explore Study Help', flow_token: randomUUID(),
            flow_action: 'navigate', flow_action_payload: { screen: 'STUDY_HELP' }
        }
    } } : null;
    return { text: fallback, interactiveChoices: [flow, list].filter(Boolean) };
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
    const followup = /\b(?:sirf|only|just|wale|wali|walay)\b/i.test(query) || /^(?:english|computer|urdu|maths?|mathematics)$/i.test(query);
    const subject = findSubject(query) || ((followup || navigation) ? previous?.subject : '') || '';
    const exam = query.match(examPattern)?.[0]?.toUpperCase() || ((followup || navigation) ? previous?.exam : '') || '';
    const detectedKind = /\b(?:past papers?|paper)\b/i.test(query) ? 'past papers' :
        /\b(?:jobs?|vacanc(?:y|ies))\b/i.test(query) ? 'jobs' : 'MCQs';
    const kind = (followup || navigation) ? previous?.kind || detectedKind : detectedKind;
    const position = navigation ? Math.max(0, (previous?.position || 0) + (query === 'previous' ? -2 : 2)) : 0;
    return { subject, exam, kind, position, lookup: followup || navigation ? [exam, subject, kind].filter(Boolean).join(' ') : query };
}

async function searchReply(action, query, previous, ur, bridge) {
    const navigation = action === 'navigate';
    if (navigation && !previous) return textResult(ur ? 'Pehle exam ya subject ka naam bhejein.' : 'First send an exam or subject to search.');
    const state = searchState(query, previous, navigation);
    const response = await bridge({ action: 'search', query: state.lookup });
    if (response.error || !Array.isArray(response.data?.items)) return textResult(unavailable(response.error, ur));
    const items = response.data.items.slice(0, 5).filter(item => testTayarUrl(item?.url) && clean(item.title, 120));
    if (!items.length) return textResult(ur ? `Match nahi mila. Kis exam ya subject ke papers chahiye? ${home}` :
        `I couldn’t find a match. Which exam or subject should I try? ${home}`);
    const offset = Math.min(state.position, Math.floor((items.length - 1) / 2) * 2);
    const lines = items.slice(offset, offset + 2).map(item =>
        [clean(item.title, 120), clean(item.summary, 155), testTayarUrl(item.url)].filter(Boolean).join('\n'));
    if (state.kind === 'jobs') lines.push(ur ? 'Deadline original notice se confirm karein.' : 'Confirm deadlines in the original notice linked by the guide.');
    lines.push(offset + 2 < items.length ? (ur ? 'Aur results ke liye NEXT likhein.' : 'Reply NEXT for more results.') :
        (ur ? 'Filter ke liye subject bhejein.' : 'Reply with a subject to narrow the search.'));
    return { text: lines.join('\n\n'), context: { subject: state.subject, exam: state.exam, kind: state.kind, position: offset } };
}

async function affairsReply(query, ur, bridge) {
    const month = query?.match(/\b\d{4}-(?:0[1-9]|1[0-2])\b/)?.[0];
    const filter = (query || '').replace(/\b(?:latest|recent|taza|taaza|current affairs|current events|news|mcqs|questions|show|give|me|meri|sirf|wale|please|for|about|of|in|ke|ki|ka|today)\b/gi, ' ')
        .replace(/\b\d{4}-(?:0[1-9]|1[0-2])\b/g, ' ').replace(/[^\p{L}\p{N} -]/gu, ' ').replace(/\s+/g, ' ').trim();
    const result = await bridge({ action: 'current_affairs', ...(month ? { month } : {}), ...(filter ? { query: filter } : {}) });
    if (result.error || !Array.isArray(result.data?.questions)) return textResult(unavailable(result.error, ur));
    const source = testTayarUrl(result.data.url) || home;
    const questions = result.data.questions.slice(0, 3).filter(item => clean(item?.question, 180));
    const lines = questions.map(item => {
        const date = displayDate(item.eventDate) || displayDate(item.month);
        return [clean(item.question, 180), clean(item.answer, 100), clean(item.explanation, 130), date].filter(Boolean).join('\n');
    });
    const checked = displayDate(result.data.checkedAt);
    const empty = ur ? 'Is filter ke liye published sawal nahi mila.' : 'No published questions matched that filter.';
    return textResult([...(lines.length ? lines : [empty]), checked ? `${ur ? 'Check kiya' : 'Checked'}: ${checked}` : '', source].filter(Boolean).join('\n\n'));
}

async function accountReply(job, sender, code, ur, bridge) {
    if (job.action === 'verify' && !code) {
        return textResult(`Open your signed-in profile and send the new LINK message it prepares. ${profile}`, true);
    }
    const response = await bridge({ action: job.action, sender, ...(job.action === 'verify' ? { code } : {}) });
    if (response.error) return textResult(unavailable(response.error, ur), true);
    const result = response.data;
    const link = protectedLink(result.profileUrl);
    if (job.action === 'verify') {
        if (result.status === 'linked') return textResult(`Your WhatsApp number is linked. Try “my typing speed” or “certificate”. ${link}`, true);
        if (result.status === 'already_linked') return textResult('This number is connected to another TestTayar account. Disconnect it from that account before verifying here.', true);
        if (result.status === 'invalid') return textResult(`This link is invalid or expired for this number. Open your signed-in profile and request a new link. ${link}`, true);
        return textResult(unavailable(undefined, ur), true);
    }
    if (result.status === 'not_linked') return textResult(ur ?
        `Profile mein apna WhatsApp number save aur verify karein: ${link}` : `Save and verify your own WhatsApp number in your signed-in profile: ${link}`, true);
    if (result.status !== 'linked') return textResult(unavailable(undefined, ur), true);
    if (job.action === 'certificates') {
        if (!Array.isArray(result.items)) return textResult(unavailable(undefined, ur), true);
        const items = result.items.slice(0, 3).map(item => [clean(item.mode, 45), metric('WPM', item.wpm), metric('Accuracy', item.accuracy, '%'),
            displayDate(item.issuedAt), signedInLink(item.url)].filter(Boolean).join(' · ')).filter(Boolean);
        return textResult([...(items.length ? items : [ur ? 'Abhi koi certificate nahi mila.' : 'You have no certificates yet.']), protectedLink(result.url)].join('\n'), true);
    }
    const typing = result.latestTyping;
    const quiz = result.latestQuiz;
    const byMetric = {
        wpm: [metric(ur ? 'Behtareen typing speed' : 'Best typing speed', result.bestWpm, ' WPM')],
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
    return textResult([...(metrics.length ? metrics : [ur ? 'Abhi is metric ka result nahi mila.' : 'No result is available for this metric yet.']), protectedLink(result.url)].join('\n'), true);
}

export async function buildStudyReply(job, sender, previous, code, bridge = callBridge) {
    const ur = job.locale === 'ur';
    switch (job.action) {
        case 'menu': return menuReply(job.locale);
        case 'find': return textResult(ur ? 'Exam, subject ya year bhejein. Misal: WAPDA computer past papers.' : 'Send an exam, subject, or year. Example: WAPDA computer past papers.');
        case 'search':
        case 'navigate': return searchReply(job.action, job.query, previous, ur, bridge);
        case 'current_affairs': return affairsReply(job.query, ur, bridge);
        case 'progress_menu': return textResult(ur ? '“meri typing speed”, “latest quiz” ya “certificate” bhejein.' : 'Ask for “my typing speed”, “latest quiz”, or “certificate”.');
        case 'progress':
        case 'certificates':
        case 'verify': return accountReply(job, sender, code, ur, bridge);
        case 'account': return textResult(ur ? `Sign in ke baad profile mein apna number save aur verify karein. ${profile}\nMadad: ${support}` :
            `Sign in to TestTayar, then save and verify your own number in your profile. ${profile}\nHelp: ${support}`);
        case 'app': {
            const candidate = process.env.TESTTAYAR_UPTODOWN_URL || '';
            let mirror = '';
            try {
                const url = new URL(candidate);
                if (url.protocol === 'https:' && !url.username && !url.password && url.hostname.endsWith('.uptodown.com')) mirror = url.href;
            } catch { /* A store listing is optional until published. */ }
            return textResult([ur ? 'Official download aur availability:' : 'Official download and availability:',
                home + '/download', mirror && `Uptodown: ${mirror}`].filter(Boolean).join('\n'));
        }
        case 'handoff': return textResult(ur ? `Aap ka chat team ke liye mark kar diya hai. Support se yahan rabta karein: ${support}` :
            `I’ve flagged this chat for our team. You can also contact support here: ${support}`);
        default: return textResult(unavailable(undefined, ur));
    }
}
