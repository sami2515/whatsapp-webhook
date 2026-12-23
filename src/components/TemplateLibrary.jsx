import { useMemo, useState } from 'react';
import { describeTemplate, templatePreview } from '../../shared/templates';
import { errorText, sendTemplateMessage } from '../services/whatsapp';
import ImagePicker from './ImagePicker';

export function TemplateLibrary({ catalog, onSelect, onCreate, notice }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [language, setLanguage] = useState('');
  const [category, setCategory] = useState('');
  const items = useMemo(() => catalog.items.filter(item =>
    (!status || status === item.status) && (!language || language === item.language) &&
    (!category || category === item.category) &&
    `${item.name} ${templatePreview(item)}`.toLowerCase().includes(query.toLowerCase())
  ), [catalog.items, query, status, language, category]);
  const choices = key => [...new Set(catalog.items.map(item => item[key]).filter(Boolean))].sort();

  return <section className="template-library">
    <header className="library-title">
      <div><h1>Templates</h1><p>{catalog.syncedAt ? `Synced with Meta at ${catalog.syncedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'WhatsApp message templates from your Meta account'}</p></div>
      <div className="toolbar-actions">
        <button className="secondary" onClick={catalog.sync} disabled={catalog.loading}>{catalog.loading ? 'Syncing…' : 'Sync templates'}</button>
        {onCreate && <button className="primary" onClick={onCreate}>New template</button>}
      </div>
    </header>
    <div className="template-filters">
      <input aria-label="Search templates" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search templates…" />
      {[
        ['status', 'All statuses', status, setStatus],
        ['language', 'All languages', language, setLanguage],
        ['category', 'All categories', category, setCategory]
      ].map(([key, label, value, set]) => <select key={key} aria-label={key} value={value} onChange={event => set(event.target.value)}>
        <option value="">{label}</option>
        {choices(key).map(option => <option key={option}>{option}</option>)}
      </select>)}
    </div>
    {catalog.error && <p className="notice error" role="alert">{catalog.error}{catalog.syncedAt && ' Showing the last successful sync.'}</p>}
    {notice && <p className="notice" role="status">{notice}</p>}
    {!items.length && !catalog.error && <p className="notice">{catalog.loading ? 'Loading templates…' : 'No templates match these filters.'}</p>}
    <div className="template-grid">
      {items.map(item => <button className="template-card" key={`${item.name}:${item.language}`} onClick={() => onSelect(item)}>
        <span className={`status-tag ${item.status === 'APPROVED' ? 'approved' : ''}`}>{item.status}</span>
        <strong>{item.name}</strong>
        <span>{item.category} · {item.language}</span>
        <p>{templatePreview(item) || 'Open to view template details.'}</p>
      </button>)}
    </div>
  </section>;
}

export function TemplateComposer({ template, phone, onSent }) {
  const { fields, unsupported } = describeTemplate(template);
  const [values, setValues] = useState(() => Object.fromEntries(fields.map(field => [field.key, field.initial || ''])));
  const [target, setTarget] = useState(phone || '');
  const [image, setImage] = useState(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const approved = template.status === 'APPROVED';

  async function send(event) {
    event.preventDefault();
    if (!approved || unsupported || sending) return;
    const recipient = target.replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(recipient)) return setError('Enter a phone number with its country code.');
    setSending(true);
    setError('');
    try {
      const message = await sendTemplateMessage(recipient, template.name, template.language, values, image);
      onSent(message);
    } catch (error) {
      setError(errorText(error, 'Unable to send this template. Check the conversation before retrying.'));
    } finally {
      setSending(false);
    }
  }

  return <form className="stack" onSubmit={send}>
    <p className="template-meta">{template.category} · {template.language} · {template.status}</p>
    {approved && !unsupported && <label>Recipient<input inputMode="tel" required value={target} readOnly={Boolean(phone)} onChange={event => setTarget(event.target.value)} placeholder="+92…" /></label>}
    {approved && !unsupported && fields.some(field => field.kind === 'image') &&
      <ImagePicker label="Template header picture" image={image} onChange={setImage} disabled={sending} />}
    {approved && !unsupported && fields.filter(field => !image || field.kind !== 'image').map(field => <label key={field.key}>{field.label}
      <input required value={values[field.key]} onChange={event => setValues(previous => ({ ...previous, [field.key]: event.target.value }))} />
    </label>)}
    <div className="template-preview">{templatePreview(template, values) || 'No text preview is available.'}</div>
    {unsupported && <p className="notice">Sending templates with {unsupported} is unavailable in this composer.</p>}
    {error && <p className="notice error" role="alert">{error}</p>}
    {approved && !unsupported && <button className="primary" disabled={sending}>{sending ? 'Sending…' : 'Send template'}</button>}
  </form>;
}
