import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  canConnectLive, deleteLocalMessage, errorText, getMessageMedia, mediaLink,
  saveContact, sendMediaMessage, sendTextMessage, socket, updateSupportState
} from '../services/whatsapp';
import { TemplateComposer, TemplateLibrary } from './TemplateLibrary';
import { BusinessWorkspace, TemplateEditor, TemplateRevision } from './BusinessWorkspace';
import { AutomationWorkspace, CampaignsWorkspace, ContactsWorkspace, ContactTools } from './WorkspaceOperations';
import { useTemplates } from './useTemplates';
import { useConversation, useInbox } from './useInboxSync';
import { mediaFormats } from '../../shared/media';
import './ChatDashboard.css';

const EmojiPicker = lazy(() => import('emoji-picker-react'));
const typeLabels = {
  image: 'Photo', audio: 'Voice message', video: 'Video', document: 'Document',
  sticker: 'Sticker', interactive: 'Interactive reply', unsupported: 'Unsupported message',
  template: 'Template', reaction: 'Reaction', location: 'Location', contacts: 'Contact card', system: 'System message'
};
const statusLabels = {
  sent: ['✓', 'Accepted by Meta'], delivered: ['✓✓', 'Delivered'], read: ['✓✓', 'Read'], failed: ['!', 'Delivery failed']
};
const supportLabels = { needs_reply: 'Needs reply', agent: 'Agent handling', paused: 'Bot paused', resolved: 'Resolved' };
const date = value => value ? new Date(value) : null;
const time = value => date(value)?.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) || '';
const day = value => date(value)?.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) || '';
const summary = message => message?.text || typeLabels[message?.type] || 'Message';
const label = contact => contact.name || contact.phone;

function Avatar({ contact }) {
  const words = label(contact).trim().split(/\s+/);
  return <span className="avatar" aria-hidden="true">{words.length > 1 ? `${words[0][0]}${words.at(-1)[0]}`.toUpperCase() : words[0].slice(0, 2).toUpperCase()}</span>;
}

function Delivery({ message }) {
  const state = statusLabels[message.status];
  if (!state) return null;
  const detail = message.deliveryError || state[1];
  if (message.status === 'sent' && !message.messageId?.startsWith('wamid.')) {
    return <span className="delivery" title="This record has no Meta delivery confirmation">Saved</span>;
  }
  return <span className={`delivery ${message.status}`} title={detail} aria-label={detail}>{state[0]}</span>;
}

function Modal({ title, onClose, children, wide }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className={wide ? 'workspace-modal wide' : 'workspace-modal'} ref={ref} onCancel={event => {
    event.preventDefault();
    onClose();
  }}>
    <header><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}>×</button></header>
    {children}
  </dialog>;
}

function MessageAttachment({ message }) {
  const [media, setMedia] = useState({ loading: false, url: '', error: '' });
  const controller = useRef(null);
  const objectUrl = useRef('');
  useEffect(() => () => {
    controller.current?.abort();
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
  }, []);

  async function load() {
    const request = new AbortController();
    controller.current = request;
    setMedia({ loading: true, url: '', error: '' });
    try {
      const blob = await getMessageMedia(message._id, request.signal);
      if (request.signal.aborted) return;
      objectUrl.current = URL.createObjectURL(blob);
      setMedia({ loading: false, url: objectUrl.current, error: '' });
    } catch (error) {
      if (!request.signal.aborted) setMedia({ loading: false, url: '', error: errorText(error, 'Attachment unavailable.') });
    }
  }

  const url = media.url || mediaLink(message.mediaUrl);
  const hasProtectedMedia = message.mediaId || message.mediaUrl?.startsWith('/uploads/');
  if (!url && !hasProtectedMedia) return null;
  if (!url) return <div className="attachment-action">
    <button className="secondary" disabled={media.loading} onClick={load}>{media.loading ? 'Loading…' : `Open ${summary({ type: message.type }).toLowerCase()}`}</button>
    {media.error && <small role="alert">{media.error}</small>}
  </div>;
  if (['image', 'sticker', 'template'].includes(message.type)) return <a href={url} target="_blank" rel="noreferrer"><img className="message-image" loading="lazy" src={url} alt="Message picture" /></a>;
  if (message.type === 'audio') return <audio controls preload="metadata" src={url} />;
  if (message.type === 'video') return <video controls preload="metadata" src={url} />;
  return <a className="attachment-link" href={url} download={message.filename || 'whatsapp-attachment'} target="_blank" rel="noreferrer">{message.filename || 'Download attachment'}</a>;
}

function SelectedAttachment({ file, sending, onRemove }) {
  const [preview, setPreview] = useState('');
  useEffect(() => {
    const url = URL.createObjectURL(file);
    const timer = setTimeout(() => setPreview(url), 0);
    return () => { clearTimeout(timer); URL.revokeObjectURL(url); };
  }, [file]);
  return <div className="selected-file">
    {preview && file.type.startsWith('image/') && <img className="draft-picture" src={preview} alt="Picture to send" />}
    <span>{file.name}</span>
    <button className="text-button" type="button" disabled={sending} onClick={onRemove}>Remove</button>
  </div>;
}

function Conversation({ contact, onBack, onTemplates, onRead, onContactChange, onContactTools }) {
  const { phone } = contact;
  const history = useConversation(phone, onRead);
  const [draft, setDraft] = useState('');
  const [image, setImage] = useState(null);
  const [emoji, setEmoji] = useState(false);
  const [sending, setSending] = useState(false);
  const [actionError, setActionError] = useState('');
  const [details, setDetails] = useState(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [remove, setRemove] = useState(null);
  const [saving, setSaving] = useState(false);
  const [supportBusy, setSupportBusy] = useState(false);
  const [supportFeedback, setSupportFeedback] = useState('');
  const scroll = useRef(null);
  const fileInput = useRef(null);
  const followBottom = useRef(true);
  const loadPosition = useRef(null);

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!node) return;
    if (loadPosition.current && !history.loading) {
      const position = loadPosition.current;
      node.scrollTop = position.top + node.scrollHeight - position.height;
      loadPosition.current = null;
    } else if (followBottom.current) {
      node.scrollTop = node.scrollHeight;
    }
  }, [history.messages, history.loading]);

  async function send(event) {
    event.preventDefault();
    if (sending || (!draft.trim() && !image)) return;
    setSending(true);
    setActionError('');
    try {
      if (image) await sendMediaMessage(phone, image, draft.trim());
      else await sendTextMessage(phone, draft.trim());
      setDraft('');
      setImage(null);
      setEmoji(false);
      followBottom.current = true;
      history.refresh();
      onRead();
    } catch (error) {
      setActionError(errorText(error, 'Send could not be confirmed. Check the conversation before retrying.'));
    } finally {
      setSending(false);
    }
  }

  function selectAttachment(event) {
    const selected = event.target.files?.[0];
    event.target.value = '';
    if (!selected) return;
    const format = mediaFormats[selected.type];
    if (!format || selected.size > format.mb * 1024 * 1024) {
      setActionError('Choose a JPG or PNG up to 5 MB, or an MP3, M4A, Ogg Opus, MP4 or PDF up to 16 MB.');
      return;
    }
    setActionError('');
    setImage(selected);
  }

  async function commitRemove() {
    setSaving(true);
    try {
      await deleteLocalMessage(remove._id);
      setRemove(null);
      history.refresh();
      onRead();
    } catch (error) {
      setActionError(errorText(error, 'Unable to remove the message.'));
      setRemove(null);
    } finally {
      setSaving(false);
    }
  }

  const latestIncoming = history.messages.findLast(message => message.direction === 'incoming')?.timestamp || contact.lastIncomingAt;
  const lastInbound = date(latestIncoming);
  const windowClosed = lastInbound && history.syncedAt - lastInbound.getTime() >= 86400000;
  const verifiedInbound = date(contact.studyInboundAt);
  const serviceEnds = verifiedInbound ? new Date(verifiedInbound.getTime() + 86400000) : null;
  const windowLabel = serviceEnds && history.syncedAt
    ? (serviceEnds.getTime() > history.syncedAt ? `Service window open until ${day(serviceEnds)} · ${time(serviceEnds)}` : 'Service window closed')
    : 'Verified service window unavailable';
  const supportState = contact.supportState || 'bot';

  async function setSupport(action) {
    setSupportBusy(true);
    setSupportFeedback('');
    setActionError('');
    try {
      const result = await updateSupportState(phone, action);
      setSupportFeedback(result.supportState === 'bot' ? 'Bot mode resumed for new inbound messages.' : supportLabels[result.supportState]);
      onRead();
    } catch (error) {
      setActionError(errorText(error, 'Could not update support status.'));
    } finally {
      setSupportBusy(false);
    }
  }

  const audio = image && mediaFormats[image.type]?.type === 'audio';

  return <div className={`thread-layout ${details ? 'with-details' : ''}`}>
    <section className="thread">
      <header className="thread-header">
        <button className="icon-button mobile-back" onClick={onBack} aria-label="Back to inbox">‹</button>
        <Avatar contact={contact} />
        <div><h2>{label(contact)}</h2><p>{phone}</p>
          {supportLabels[supportState] && <span className={`support-badge ${supportState}`}>{supportLabels[supportState]}</span>}
        </div>
        <button className="secondary detail-toggle" onClick={() => setDetails(value => !value)} aria-expanded={details}>Contact</button>
      </header>
      <div className="thread-body" ref={scroll} onScroll={() => {
        const node = scroll.current;
        followBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 120;
      }}>
        {history.hasMore && <button className="secondary load-older" disabled={history.loading} onClick={() => {
          const node = scroll.current;
          loadPosition.current = { top: node.scrollTop, height: node.scrollHeight };
          followBottom.current = false;
          history.loadOlder();
        }}>Load older messages</button>}
        {history.error && <div className="notice error" role="alert">{history.error} <button className="text-button" onClick={history.refresh}>Retry</button></div>}
        {!history.messages.length && !history.error && <div className="thread-empty">{history.loading ? 'Loading conversation…' : 'No messages yet.'}</div>}
        {history.messages.map((message, index) => {
          const currentDay = day(message.timestamp);
          const showDay = currentDay !== day(history.messages[index - 1]?.timestamp);
          const outgoing = message.direction === 'outgoing';
          return <div key={message._id}>
            {showDay && <div className="date-divider"><span>{currentDay}</span></div>}
            <div className={`message-row ${outgoing ? 'outgoing' : ''}`}>
              <article className="bubble">
                {message.templateName && <span className="bubble-label">{message.templateName}</span>}
                {message.replyTo && <span className="bubble-label">Reply</span>}
                <MessageAttachment message={message} />
                <div className="bubble-text">{message.text || (!message.mediaId && !mediaLink(message.mediaUrl) ? summary(message) : '')}</div>
                <footer>
                  <time dateTime={message.timestamp}>{time(message.timestamp)}</time>
                  {outgoing && <Delivery message={message} />}
                  <button className="message-options" title="Remove from inbox" aria-label="Remove message from inbox" onClick={() => setRemove(message)}>···</button>
                </footer>
                {message.status === 'failed' && message.deliveryError && <p className="delivery-error">{message.deliveryError}</p>}
              </article>
            </div>
          </div>;
        })}
      </div>
      <form className="composer" onSubmit={send}>
        {windowClosed && <div className="notice">The 24-hour reply window is closed. <button className="text-button" type="button" onClick={onTemplates}>Choose a template</button></div>}
        {actionError && <div className="notice error" role="alert">{actionError}</div>}
        <div className="support-controls" role="group" aria-label="Support controls">
          <span className="service-window">{windowLabel}</span>
          {supportState !== 'agent' && <button type="button" className="text-button" disabled={supportBusy} onClick={() => setSupport('takeover')}>Take over</button>}
          {supportState === 'bot' ? <button type="button" className="text-button" disabled={supportBusy} onClick={() => setSupport('pause')}>Pause bot</button> :
            <button type="button" className="text-button" disabled={supportBusy} onClick={() => setSupport('resume')}>Resume bot</button>}
          {supportState !== 'bot' && supportState !== 'resolved' && <button type="button" className="text-button" disabled={supportBusy} onClick={() => setSupport('resolve')}>Resolve</button>}
        </div>
        {supportFeedback && <p className="notice" role="status">{supportFeedback}</p>}
        {image && <SelectedAttachment key={`${image.name}:${image.lastModified}`} file={image} sending={sending} onRemove={() => setImage(null)} />}
        {audio && draft.trim() && <div className="notice">Audio has no caption. Remove the draft text or send it as a separate reply.</div>}
        <textarea aria-label="Reply" placeholder="Write a reply…" value={draft} disabled={sending} maxLength={4096}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form.requestSubmit();
            }
          }} />
        <div className="composer-tools">
          <input ref={fileInput} type="file" accept={Object.keys(mediaFormats).join(',')} hidden onChange={selectAttachment} />
          <button className="text-button" type="button" disabled={sending} onClick={() => fileInput.current.click()}>Attach file</button>
          <button className="text-button" type="button" disabled={sending} aria-expanded={emoji} onClick={() => setEmoji(value => !value)}>Emoji</button>
          <button className="text-button" type="button" onClick={onTemplates}>Templates</button>
          <button className="primary send-button" disabled={sending || (!draft.trim() && !image) || (audio && Boolean(draft.trim()))}>{sending ? 'Sending…' : 'Send reply'}</button>
        </div>
        {emoji && <div className="emoji-popover"><Suspense fallback={<p>Loading emoji…</p>}>
          <EmojiPicker width="100%" height={310} onEmojiClick={entry => setDraft(value => `${value}${entry.emoji}`)} />
        </Suspense></div>}
      </form>
    </section>
    {details && <aside className="contact-panel">
      <div className="contact-top"><h3>Contact details</h3><button className="icon-button" aria-label="Close contact details" onClick={() => setDetails(false)}>×</button></div>
      <Avatar contact={contact} /><h3>{label(contact)}</h3>
      <dl><dt>WhatsApp number</dt><dd>{phone}</dd>
        <dt>Last incoming message</dt><dd>{lastInbound ? `${day(latestIncoming)} · ${time(latestIncoming)}` : 'No incoming messages yet'}</dd>
        {contact.about && <><dt>About</dt><dd>{contact.about}</dd></>}
      </dl>
      <div className="contact-meta">
        {!!contact.tags?.length && <p>{contact.tags.join(' · ')}</p>}
        {contact.assignee && <p>Assigned to {contact.assignee}</p>}
        <button className="secondary" onClick={onContactTools}>Tags, assignment and notes</button>
      </div>
      {editing ? <form className="stack" onSubmit={async event => {
        event.preventDefault();
        setSaving(true);
        try {
          const saved = await saveContact(phone, name);
          onContactChange(saved);
          setEditing(false);
        } catch (error) {
          setActionError(errorText(error, 'Contact could not be saved.'));
        } finally {
          setSaving(false);
        }
      }}>
        <label>Contact name<input value={name} onChange={event => setName(event.target.value)} required /></label>
        <button className="primary" disabled={saving}>Save name</button>
      </form> : <button className="secondary" onClick={() => { setName(contact.name || ''); setEditing(true); }}>Edit contact</button>}
    </aside>}
    {remove && <Modal title="Remove from inbox?" onClose={() => { if (!saving) setRemove(null); }}>
      <p>This removes the message from your dashboard history.</p>
      <div className="modal-actions"><button className="secondary" disabled={saving} onClick={() => setRemove(null)}>Cancel</button><button className="primary" disabled={saving} onClick={commitRemove}>Remove</button></div>
    </Modal>}
  </div>;
}

function NewChat({ onOpen }) {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <form className="stack" onSubmit={async event => {
    event.preventDefault();
    const recipient = phone.replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(recipient)) return setError('Enter a phone number with its country code.');
    setBusy(true);
    try {
      if (name.trim()) await saveContact(recipient, name);
      onOpen({ phone: recipient, name: name.trim() });
    } catch (error) {
      setError(errorText(error, 'Unable to save contact.'));
    } finally {
      setBusy(false);
    }
  }}>
    <label>WhatsApp number<input type="tel" value={phone} onChange={event => setPhone(event.target.value)} placeholder="+92…" required /></label>
    <label>Contact name <small>optional</small><input value={name} onChange={event => setName(event.target.value)} /></label>
    {error && <p className="notice error" role="alert">{error}</p>}
    <button className="primary" disabled={busy}>Open conversation</button>
  </form>;
}

export default function ChatDashboard({ onLogout }) {
  const [page, setPage] = useState('inbox');
  const [selected, setSelected] = useState(null);
  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [needsReplyOnly, setNeedsReplyOnly] = useState(false);
  const [live, setLive] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [templateNotice, setTemplateNotice] = useState('');
  const inbox = useInbox();
  const catalog = useTemplates(['templates', 'campaigns'].includes(page) || ['browse', 'template', 'revision'].includes(dialog?.kind));
  const active = selected && (inbox.rows.find(row => row.phone === selected.phone) || selected);

  useEffect(() => {
    if (!canConnectLive) return;
    const online = () => setLive(true);
    const offline = () => setLive(false);
    socket.on('connect', online);
    socket.on('disconnect', offline);
    socket.on('connect_error', offline);
    socket.connect();
    return () => {
      socket.off('connect', online);
      socket.off('disconnect', offline);
      socket.off('connect_error', offline);
      socket.disconnect();
    };
  }, []);

  const unread = inbox.rows.filter(row => row.unreadCount > 0).length;
  const visible = inbox.rows.filter(row => (!unreadOnly || row.unreadCount) && (!needsReplyOnly || row.supportState === 'needs_reply') &&
    `${row.phone} ${label(row)} ${summary(row.lastMessage)} ${(row.tags || []).join(' ')} ${row.assignee || ''}`.toLowerCase().includes(query.trim().toLowerCase()));
  const needsReplyCount = inbox.rows.filter(row => row.supportState === 'needs_reply').length;
  const syncLabel = inbox.error ? (inbox.syncedAt ? 'Sync delayed' : 'API unavailable') : live ? 'Live sync' : inbox.syncedAt ? 'Auto refresh' : 'Connecting';

  function open(contact) {
    setSelected(contact);
    setPage('inbox');
    setDialog(null);
    inbox.refresh();
  }

  return <div className="workspace">
    <header className="workspace-header">
      <div className="brand"><span className="brand-mark" aria-hidden="true">T</span><strong>TestTayar Admin</strong></div>
      <nav aria-label="Workspace">
        {['Inbox', 'Templates', 'Contacts', 'Campaigns', 'Automations', 'Business'].map(name => <button key={name}
          className={page === name.toLowerCase() ? 'current' : ''}
          onClick={event => {
            setPage(name.toLowerCase());
            event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }}>{name}</button>)}
      </nav>
      <div className="workspace-actions"><span className={`sync-state ${inbox.error ? 'degraded' : live ? 'live' : ''}`} title={inbox.syncedAt ? `Last inbox sync ${time(inbox.syncedAt)}` : undefined}>{syncLabel}</span>
        {onLogout && <button className="text-button" onClick={onLogout}>Sign out</button>}
      </div>
    </header>
    {page === 'business' ? <BusinessWorkspace /> : page === 'campaigns' ? <CampaignsWorkspace catalog={catalog} /> :
      page === 'automations' ? <AutomationWorkspace /> : page === 'contacts' ? <ContactsWorkspace
        onOpen={(contact, onChanged) => setDialog({ kind: 'contact', contact, onChanged })}
        onConversation={open} /> : page === 'templates' ? <TemplateLibrary catalog={catalog}
      onSelect={template => setDialog({ kind: 'template', template })}
      onCreate={() => setDialog({ kind: 'create-template' })}
      notice={templateNotice} /> :
      <main className={`inbox-layout ${active ? 'has-thread' : ''}`}>
        <aside className="inbox-pane">
          <div className="inbox-controls">
            <div className="inbox-title"><h1>Inbox</h1><button className="primary" onClick={() => setDialog({ kind: 'new' })}>+ New chat</button></div>
            <input className="inbox-search" aria-label="Search conversations" placeholder="Search conversations…" value={query} onChange={event => setQuery(event.target.value)} />
            <div className="inbox-filters">
              <button aria-pressed={!unreadOnly && !needsReplyOnly} onClick={() => { setUnreadOnly(false); setNeedsReplyOnly(false); }}>All</button>
              <button aria-pressed={unreadOnly} onClick={() => { setUnreadOnly(true); setNeedsReplyOnly(false); }}>Unread {unread || ''}</button>
              <button aria-pressed={needsReplyOnly} onClick={() => { setUnreadOnly(false); setNeedsReplyOnly(true); }}>Needs reply {needsReplyCount || ''}</button>
            </div>
          </div>
          {inbox.error && <div className="notice error" role="alert">{inbox.error} <button className="text-button" onClick={inbox.refresh}>Retry</button></div>}
          <div className="conversation-list">
            {!visible.length && !inbox.error && <p className="notice">{inbox.loading ? 'Loading inbox…' : 'No conversations found.'}</p>}
            {visible.map(contact => <button key={contact.phone} className={`conversation-item ${active?.phone === contact.phone ? 'active' : ''}`} onClick={() => open(contact)}>
              <Avatar contact={contact} />
              <span className="conversation-copy"><strong>{label(contact)}</strong>
                {supportLabels[contact.supportState] && <span className={`support-badge ${contact.supportState}`}>{supportLabels[contact.supportState]}</span>}
                <span>{contact.lastMessage?.direction === 'outgoing' && <Delivery message={contact.lastMessage} />} {summary(contact.lastMessage)}</span>
              </span>
              <span className="conversation-right"><time>{time(contact.lastMessage?.timestamp)}</time>{contact.unreadCount > 0 && <span className="unread">{contact.unreadCount}</span>}</span>
            </button>)}
          </div>
        </aside>
        {active ? <Conversation key={active.phone} contact={active} onBack={() => setSelected(null)}
          onTemplates={() => setDialog({ kind: 'browse', phone: active.phone })}
          onContactTools={() => setDialog({ kind: 'contact', contact: active, onChanged: inbox.refresh })}
          onRead={inbox.refresh} onContactChange={saved => { setSelected(saved); inbox.refresh(); }} /> :
          <section className="inbox-empty"><div>
            <h2>Choose a conversation</h2><p>Open a chat to read messages, reply, or send a template.</p>
            <button className="secondary" onClick={() => setDialog({ kind: 'new' })}>Start a new chat</button>
          </div></section>}
      </main>}
    {dialog?.kind === 'new' && <Modal title="New conversation" onClose={() => setDialog(null)}><NewChat onOpen={open} /></Modal>}
    {dialog?.kind === 'contact' && <Modal title={label(dialog.contact)} onClose={() => setDialog(null)}>
      <ContactTools key={dialog.contact.phone} phone={dialog.contact.phone} onChanged={dialog.onChanged} />
    </Modal>}
    {dialog?.kind === 'revision' && <Modal title={`Edit ${dialog.template.name}`} onClose={() => setDialog(null)}>
      <TemplateRevision template={dialog.template} onSubmitted={result => {
        setTemplateNotice(`${result.name} changes submitted for Meta review.`);
        setDialog(null);
        catalog.sync();
      }} />
    </Modal>}
    {dialog?.kind === 'create-template' && <Modal title="New WhatsApp template" onClose={() => setDialog(null)}>
      <TemplateEditor onSubmitted={result => {
        setTemplateNotice(`${result.name} submitted · ${result.status || 'Awaiting Meta review'}`);
        setDialog(null);
        catalog.sync();
      }} />
    </Modal>}
    {dialog?.kind === 'browse' && <Modal title="Choose a template" wide onClose={() => setDialog(null)}>
      <TemplateLibrary catalog={catalog} onSelect={template => setDialog({ kind: 'template', phone: dialog.phone, template })} />
    </Modal>}
    {dialog?.kind === 'template' && <Modal title={dialog.template.name} onClose={() => setDialog(null)}>
      {!dialog.phone && ['UTILITY', 'MARKETING'].includes(dialog.template.category) &&
        ['APPROVED', 'REJECTED', 'PAUSED'].includes(dialog.template.status) &&
        <button className="secondary edit-template" onClick={() => setDialog({ kind: 'revision', template: dialog.template })}>Edit template</button>}
      <TemplateComposer key={`${dialog.template.name}:${dialog.template.language}`} phone={dialog.phone}
        template={catalog.items.find(item => item.name === dialog.template.name && item.language === dialog.template.language) || dialog.template}
        onSent={message => {
          open({ phone: message.to });
          window.dispatchEvent(new Event('whatsapp_refresh'));
        }} />
    </Modal>}
  </div>;
}
