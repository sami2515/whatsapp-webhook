import { useCallback, useEffect, useState } from 'react';
import { describeTemplate, templatePreview } from '../../shared/templates';
import {
  addContactNote, changeCampaign, createCampaign, errorText, getCampaigns, getContactDetails,
  getContacts, getRules, saveContact, saveRule, updateContactDetails
} from '../services/whatsapp';

function useResource(read, interval = 0) {
  const [state, setState] = useState({ data: null, error: '' });
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function load() {
      if (pending) return;
      pending = true;
      try {
        const data = await read(controller.signal);
        if (!controller.signal.aborted) setState({ data, error: '' });
      } catch (error) {
        if (!controller.signal.aborted) setState(previous => ({ ...previous, error: errorText(error) }));
      } finally {
        pending = false;
      }
    }
    const initial = setTimeout(load, 100);
    const timer = interval ? setInterval(() => { if (!document.hidden) load(); }, interval) : null;
    return () => { clearTimeout(initial); clearInterval(timer); controller.abort(); };
  }, [read, interval, refreshCount]);
  return { ...state, refresh: () => setRefreshCount(value => value + 1) };
}

export function ContactsWorkspace({ onOpen, onConversation }) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const contacts = useResource(useCallback(signal => getContacts(query, page, signal), [query, page]));
  return <section className="template-library">
    <header className="library-title"><div><h1>Contacts</h1><p>Find contacts by name, phone, tag or assignee.</p></div>
      <button className="primary" onClick={() => setAdding(value => !value)}>{adding ? 'Close form' : 'Add contact'}</button>
    </header>
    {adding && <form className="business-card stack operation-form" onSubmit={async event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      setBusy(true);
      setError('');
      try {
        const contact = await saveContact(String(form.get('phone')).replace(/\D/g, ''), String(form.get('name')));
        setAdding(false);
        contacts.refresh();
        onOpen(contact, contacts.refresh);
      } catch (error) {
        setError(errorText(error, 'Could not save contact.'));
      } finally {
        setBusy(false);
      }
    }}>
      <label>WhatsApp number<input name="phone" type="tel" required /></label>
      <label>Name<input name="name" required maxLength={100} /></label>
      {error && <p className="notice error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>Save contact</button>
    </form>}
    <div className="operation-form"><input aria-label="Search contacts" placeholder="Search contacts…" value={query}
      onChange={event => { setPage(1); setQuery(event.target.value); }} /></div>
    {contacts.error && <p className="notice error" role="alert">{contacts.error}</p>}
    {contacts.data && !contacts.data.contacts.length && <p className="notice">No saved contacts match this view.</p>}
    <div className="template-grid">
      {contacts.data?.contacts.map(contact => <article className="business-card stack" key={contact.phone}>
        <strong>{contact.name || contact.phone}</strong><span>{contact.phone}</span>
        <small>{(contact.tags || []).join(', ') || 'No tags'} · {contact.assignee || 'Unassigned'}</small>
        <div className="toolbar-actions"><button className="secondary" onClick={() => onOpen(contact, contacts.refresh)}>Details</button>
          <button className="secondary" onClick={() => onConversation(contact)}>Chat</button></div>
      </article>)}
    </div>
    <div className="toolbar-actions operation-form">
      <button className="secondary" disabled={page === 1} onClick={() => setPage(value => value - 1)}>Previous</button>
      <button className="secondary" disabled={!contacts.data?.hasMore} onClick={() => setPage(value => value + 1)}>Next</button>
    </div>
  </section>;
}

export function ContactTools({ phone, onChanged }) {
  const contact = useResource(useCallback(signal => getContactDetails(phone, signal), [phone]));
  if (contact.error) return <p className="notice error" role="alert">{contact.error}</p>;
  if (!contact.data) return <p className="notice">Loading contact…</p>;
  return <ContactForm contact={contact.data} onChanged={onChanged} />;
}

function ContactForm({ contact, onChanged }) {
  const [tags, setTags] = useState((contact.tags || []).join(', '));
  const [assignee, setAssignee] = useState(contact.assignee || '');
  const [consent, setConsent] = useState(contact.consent || 'unknown');
  const [source, setSource] = useState(contact.consentSource || '');
  const [saved, setSaved] = useState(contact);
  const [notes, setNotes] = useState(contact.notes || []);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({});
  return <div className="stack">
    <form className="stack" onSubmit={async event => {
      event.preventDefault();
      setBusy(true);
      try {
        const fields = { tags: tags.split(',').map(tag => tag.trim()).filter(Boolean), assignee };
        if (consent !== (saved.consent || 'unknown') || source !== (saved.consentSource || '')) {
          Object.assign(fields, { consent, consentSource: source });
        }
        setSaved(await updateContactDetails(contact.phone, fields));
        setFeedback({ message: 'Contact updated.' });
        onChanged?.();
      } catch (error) {
        setFeedback({ error: errorText(error, 'Contact update failed.') });
      } finally {
        setBusy(false);
      }
    }}>
      <label>Tags <small>Separate with commas</small><input value={tags} onChange={event => setTags(event.target.value)} /></label>
      <label>Assigned to<input value={assignee} maxLength={100} onChange={event => setAssignee(event.target.value)} /></label>
      <label>Campaign consent<select value={consent} onChange={event => {
        setConsent(event.target.value);
        if (event.target.value !== saved.consent) setSource('');
      }}>
        <option value="unknown">Unknown</option><option value="opted_in">Opted in</option><option value="opted_out">Opted out</option>
      </select></label>
      {consent === 'opted_in' && <label>Where they opted in<input required value={source} maxLength={250} onChange={event => setSource(event.target.value)} /></label>}
      <button className="primary" disabled={busy}>Save contact details</button>
    </form>
    <form className="stack" onSubmit={async event => {
      event.preventDefault();
      setBusy(true);
      try {
        setNotes(await addContactNote(contact.phone, note));
        setNote('');
        setFeedback({ message: 'Note added.' });
      } catch (error) {
        setFeedback({ error: errorText(error, 'The note could not be saved.') });
      } finally {
        setBusy(false);
      }
    }}>
      <label>Internal note<textarea required maxLength={2000} value={note} onChange={event => setNote(event.target.value)} /></label>
      <button className="secondary" disabled={busy || !note.trim()}>Add note</button>
    </form>
    {feedback.error && <p className="notice error" role="alert">{feedback.error}</p>}
    {feedback.message && <p className="notice" role="status">{feedback.message}</p>}
    {notes.length > 0 && <div className="stack note-list">{notes.map(entry => <article key={entry._id}>
      <small>{new Date(entry.createdAt).toLocaleString()}</small><p>{entry.text}</p>
    </article>)}</div>}
  </div>;
}

export function CampaignsWorkspace({ catalog }) {
  const campaigns = useResource(getCampaigns, 8000);
  const [drafting, setDrafting] = useState(false);
  const [revealed, setRevealed] = useState('');
  return <section className="template-library">
    <header className="library-title"><div><h1>Campaigns</h1><p>Preview tagged contacts, then schedule an approved template.</p></div>
      <button className="primary" onClick={() => setDrafting(value => !value)}>{drafting ? 'Close draft form' : 'New campaign'}</button>
    </header>
    {campaigns.data && !campaigns.data.workerEnabled && <p className="notice">The outbound worker is disabled. You can prepare drafts while it is disabled.</p>}
    {campaigns.error && <p className="notice error" role="alert">{campaigns.error}</p>}
    {drafting && <CampaignDraft catalog={catalog} onCreated={plan => {
      setDrafting(false);
      setRevealed(plan._id);
      campaigns.refresh();
    }} />}
    <div className="stack operation-form">
      {campaigns.data?.campaigns.map(plan => <CampaignCard key={plan._id} plan={plan} shown={revealed === plan._id}
        onToggle={() => setRevealed(value => value === plan._id ? '' : plan._id)} onRefresh={campaigns.refresh} />)}
      {campaigns.data && !campaigns.data.campaigns.length && <p className="notice">No campaigns yet.</p>}
    </div>
  </section>;
}

function CampaignDraft({ catalog, onCreated }) {
  const [name, setName] = useState('');
  const [tag, setTag] = useState('');
  const [audience, setAudience] = useState('numbers');
  const [numbers, setNumbers] = useState('');
  const [selected, setSelected] = useState('');
  const [values, setValues] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const templates = catalog.items.filter(item => item.status === 'APPROVED' &&
    ['UTILITY', 'MARKETING'].includes(item.category) && !describeTemplate(item).unsupported);
  const template = templates.find(item => item.id === selected);
  return <form className="business-card stack operation-form" onSubmit={async event => {
    event.preventDefault();
    if (!template) return;
    setBusy(true);
    setError('');
    try {
      const recipients = audience === 'numbers' ? { numbers } : { tag };
      const plan = await createCampaign({ name, ...recipients, templateName: template.name, language: template.language, values });
      onCreated(plan);
    } catch (error) {
      setError(errorText(error, 'Campaign draft could not be created.'));
    } finally {
      setBusy(false);
    }
  }}>
    <label>Campaign name<input required maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
    <label>Recipients<select value={audience} onChange={event => setAudience(event.target.value)}>
      <option value="numbers">Paste phone numbers</option><option value="tag">Select by contact tag</option>
    </select></label>
    {audience === 'numbers' ? <label>WhatsApp numbers
      <small>Up to 200 distinct numbers with country codes, separated by commas or new lines.</small>
      <textarea required rows={4} maxLength={12000} placeholder="+923123456781, +923123456782"
        value={numbers} onChange={event => setNumbers(event.target.value)} />
    </label> : <label>Recipient tag<input required maxLength={36} value={tag} onChange={event => setTag(event.target.value)} /></label>}
    <label>Approved template<select required value={selected} onChange={event => {
      const id = event.target.value;
      setSelected(id);
      const choice = templates.find(item => item.id === id);
      setValues(Object.fromEntries((choice ? describeTemplate(choice).fields : []).map(field => [field.key, field.initial || ''])));
    }}>
      <option value="">{catalog.loading ? 'Loading templates…' : 'Choose a template'}</option>
      {templates.map(item => <option value={item.id} key={item.id}>{item.name} · {item.language}</option>)}
    </select></label>
    {catalog.error && <p className="notice error" role="alert">{catalog.error}</p>}
    {template && describeTemplate(template).fields.map(field => <label key={field.key}>{field.label}
      <input required value={values[field.key] || ''} onChange={event => setValues(current => ({ ...current, [field.key]: event.target.value }))} />
    </label>)}
    {template && <p className="template-preview">{templatePreview(template, values)}</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    <button className="primary" disabled={busy || !template}>{busy ? 'Preparing…' : 'Preview recipients'}</button>
  </form>;
}

function CampaignCard({ plan, shown, onToggle, onRefresh }) {
  const [runAt, setRunAt] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const counts = plan.recipients.reduce((summary, item) => {
    const state = item.delivery || item.state;
    return { ...summary, [state]: (summary[state] || 0) + 1 };
  }, {});
  async function run(action, sendNow = false) {
    if (action === 'schedule' && !runAt && !sendNow) return setError('Choose the send date and time.');
    setBusy(true);
    setError('');
    try {
      const scheduledTime = action === 'schedule' ? (sendNow ? new Date() : new Date(runAt)).toISOString() : undefined;
      await changeCampaign(plan._id, action, scheduledTime);
      onRefresh();
    } catch (error) {
      setError(errorText(error, 'Campaign action failed.'));
    } finally {
      setBusy(false);
    }
  }
  return <article className="business-card stack">
    <div className="library-title"><div><h2>{plan.name}</h2><p>{plan.state} · {plan.recipients.length} contacts {plan.runAt && `· ${new Date(plan.runAt).toLocaleString()}`}</p></div>
      <button className="secondary" aria-expanded={shown} onClick={onToggle}>{shown ? 'Hide recipients' : 'View recipients'}</button>
    </div>
    {shown && <>
      <p className="template-preview">{plan.previewText}</p>
      {!!plan.excluded?.length && <details className="notice">
        <summary>{plan.excluded.length} numbers excluded because campaign opt-in is missing</summary>
        <ul className="recipient-list">{plan.excluded.map(phone => <li key={phone}>+{phone}</li>)}</ul>
      </details>}
      <p>{Object.entries(counts).map(([status, count]) => `${count} ${status}`).join(' · ')}</p>
      <ul className="recipient-list">{plan.recipients.map(job => <li key={job._id}>
        <strong>{job.name || job.phone}</strong> · {job.delivery || job.state}
        {(job.deliveryError || job.error) && <small>{job.deliveryError || job.error}</small>}
      </li>)}</ul>
      {plan.state === 'draft' && <form className="stack" onSubmit={event => { event.preventDefault(); run('schedule'); }}>
        <label>Send date and time (local timezone)<input type="datetime-local" required value={runAt} onChange={event => setRunAt(event.target.value)} /></label>
        <div className="toolbar-actions">
          <button className="primary" disabled={busy}>Schedule for {plan.recipients.length} contacts</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => run('schedule', true)}>Queue {plan.recipients.length} now</button>
        </div>
      </form>}
      <div className="toolbar-actions">
        {plan.state === 'scheduled' && <button className="secondary" disabled={busy} onClick={() => run('pause')}>Pause</button>}
        {plan.state === 'paused' && <button className="secondary" disabled={busy} onClick={() => run('resume')}>Resume</button>}
        {['draft', 'paused', 'scheduled'].includes(plan.state) && <button className="secondary" disabled={busy} onClick={() => run('cancel')}>Cancel campaign</button>}
      </div>
      {error && <p className="notice error" role="alert">{error}</p>}
    </>}
  </article>;
}

const newRule = { name: '', mode: 'keyword', keyword: '', reply: '', enabled: false, timezone: 'Asia/Karachi', opensAt: '09:00', closesAt: '18:00' };

export function AutomationWorkspace() {
  const rules = useResource(getRules, 10000);
  const [selected, setSelected] = useState(null);
  return <section className="template-library">
    <header className="library-title"><div><h1>Automations</h1><p>Reply to an exact keyword or outside business hours.</p></div>
      <button className="primary" onClick={() => setSelected({ ...newRule })}>New rule</button>
    </header>
    {rules.data && !rules.data.workerEnabled && <p className="notice">Enable the outbound worker to turn rules on.</p>}
    {rules.error && <p className="notice error" role="alert">{rules.error}</p>}
    {selected && <RuleEditor key={selected._id || 'new'} rule={selected} onClose={() => setSelected(null)}
      onSaved={() => { setSelected(null); rules.refresh(); }} />}
    <div className="template-grid operation-form">{rules.data?.rules.map(rule => <article className="business-card stack" key={rule._id}>
      <strong>{rule.name}</strong><p>{rule.mode === 'away' ? 'Away reply' : `Keyword · ${rule.keyword}`} · {rule.enabled ? 'Enabled' : 'Disabled'}</p>
      <button className="secondary" onClick={() => setSelected(rule)}>Edit rule</button>
    </article>)}</div>
    {!!rules.data?.recent.length && <section className="business-card operation-form">
      <h2>Recent runs</h2><ul className="recipient-list">{rules.data.recent.map(run => <li key={run._id}>
        {run.name} · {run.recipients[0]?.phone} · {run.recipients[0]?.state}<small>{run.recipients[0]?.error}</small>
      </li>)}</ul>
    </section>}
  </section>;
}

function RuleEditor({ rule, onClose, onSaved }) {
  const [fields, setFields] = useState({ ...newRule, ...rule });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = key => ({ value: fields[key], onChange: event => setFields(current => ({ ...current, [key]: event.target.value })) });
  return <form className="business-card stack operation-form" onSubmit={async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await saveRule({ ...fields, id: rule._id });
      onSaved();
    } catch (error) {
      setError(errorText(error, 'The rule could not be saved.'));
    } finally {
      setBusy(false);
    }
  }}>
    <label>Rule name<input required maxLength={100} {...field('name')} /></label>
    <label>Trigger<select {...field('mode')}><option value="keyword">Exact keyword</option><option value="away">Outside business hours</option></select></label>
    {fields.mode === 'keyword' ? <label>Match text<input required maxLength={120} {...field('keyword')} /></label> : <>
      <label>Timezone<input required {...field('timezone')} /></label>
      <label>Opening time<input required type="time" {...field('opensAt')} /></label>
      <label>Closing time<input required type="time" {...field('closesAt')} /></label>
    </>}
    <label>Reply<textarea required maxLength={4000} {...field('reply')} /></label>
    <label className="checkbox-label"><input type="checkbox" checked={fields.enabled} onChange={event => setFields(current => ({ ...current, enabled: event.target.checked }))} /> Enable this rule</label>
    <p>Each rule can reply once per contact per UTC day. Customers can reply AGENT to request a person.</p>
    {error && <p className="notice error" role="alert">{error}</p>}
    <div className="toolbar-actions">
      <button className="secondary" type="button" disabled={busy} onClick={onClose}>Cancel</button>
      <button className="primary" disabled={busy}>Save rule</button>
    </div>
  </form>;
}
