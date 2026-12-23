import { useEffect, useState } from 'react';
import ImagePicker from './ImagePicker';
import { errorText, getBusinessOverview, reviseTemplate, saveBusinessProfile, submitTemplate } from '../services/whatsapp';

const profileInputs = [
  ['about', 'About', 139],
  ['description', 'Description', 512],
  ['address', 'Address', 256],
  ['email', 'Email', 128],
  ['websites', 'Websites (one per line)', 520]
];
const metricNames = {
  received: 'Received', outgoing: 'Outgoing', delivered: 'Delivered', read: 'Read', failed: 'Failed'
};
const stamp = value => value ? new Date(value).toLocaleString() : 'Unavailable';

export function BusinessWorkspace() {
  const [state, setState] = useState({ loading: true, data: null, error: '' });
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    getBusinessOverview(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ loading: false, data, error: '' });
    }).catch(error => {
      if (!controller.signal.aborted) setState(previous => ({
        loading: false, data: previous.data, error: errorText(error, 'Unable to load business information.')
      }));
    });
    return () => controller.abort();
  }, [version]);

  function refresh() {
    setState(previous => ({ ...previous, loading: true, error: '' }));
    setVersion(value => value + 1);
  }

  const { data, loading, error } = state;
  const profile = data?.profile;
  const config = data?.configuration;
  return <section className="template-library business-page">
    <header className="library-title">
      <div><h1>Business</h1><p>WhatsApp account, public profile and inbox activity</p></div>
      <button className="secondary" disabled={loading} onClick={refresh}>{loading ? 'Refreshing…' : 'Refresh'}</button>
    </header>
    {error && <p className="notice error" role="alert">{error}</p>}
    {confirmation && <p className="notice" role="status">{confirmation}</p>}
    {data && <div className="business-grid">
      <section className="business-card">
        <h2>Business number</h2>
        {data.errors.phone ? <p className="notice error">{data.errors.phone}</p> : <dl>
          <dt>Display name</dt><dd>{data.phone?.verified_name || 'Unavailable'}</dd>
          <dt>WhatsApp number</dt><dd>{data.phone?.display_phone_number || 'Unavailable'}</dd>
          <dt>Phone Number ID</dt><dd>{data.phone?.id || 'Unavailable'}</dd>
          <dt>Number quality</dt><dd>{data.phone?.quality_rating || 'Unavailable'}</dd>
        </dl>}
        <dl><dt>Messaging Account ID</dt><dd>{data.messagingAccountId || 'Configure on the backend'}</dd></dl>
      </section>
      <section className="business-card">
        <h2>Connection and webhooks</h2>
        <dl>
          <dt>Webhook signature verification</dt><dd>{config.webhookSigning ? 'Enabled' : 'Setup required'}</dd>
          <dt>Latest Meta webhook on this process</dt><dd>{stamp(config.lastMetaWebhookAt)}</dd>
          <dt>Latest recorded incoming message</dt><dd>{stamp(config.lastIncomingAt)}</dd>
          <dt>Profile and review picture uploads</dt><dd>{config.appIdConfigured ? 'Meta App ID configured' : 'Set META_APP_ID on the backend'}</dd>
        </dl>
      </section>
      <section className="business-card span-all">
        <h2>Inbox activity · last 7 days</h2>
        {data.errors.metrics ? <p className="notice error">{data.errors.metrics}</p> : <dl className="metrics">
          {Object.entries(data.stats || {}).map(([key, value]) => <div key={key}><dt>{metricNames[key]}</dt><dd>{value}</dd></div>)}
        </dl>}
      </section>
      <section className="business-card span-all">
        <h2>Account setup</h2>
        <p>Use your Meta administrator account to manage credentials, business verification and billing.</p>
        <div className="toolbar-actions account-links">
          <a href="https://business.facebook.com/settings/system-users" target="_blank" rel="noreferrer">System users and tokens</a>
          <a href="https://business.facebook.com/settings/security" target="_blank" rel="noreferrer">Business verification</a>
          <a href="https://business.facebook.com/billing_hub" target="_blank" rel="noreferrer">Billing and payments</a>
        </div>
      </section>
      <section className="business-card span-all">
        <div className="library-title"><h2>Public WhatsApp profile</h2>
          {profile && !editing && <button className="secondary" onClick={() => setEditing(true)}>Edit profile</button>}
        </div>
        {data.errors.profile && <p className="notice error">{data.errors.profile}</p>}
        {profile?.profile_picture_url?.startsWith('https://') &&
          <img className="business-photo" src={profile.profile_picture_url} referrerPolicy="no-referrer" alt="Current WhatsApp business profile picture" />}
        {editing && profile ? <ProfileEditor profile={profile} uploadReady={config.appIdConfigured}
          onCancel={() => setEditing(false)} onSave={() => {
            setEditing(false);
            setConfirmation('Profile changes submitted to Meta.');
            refresh();
          }} /> : profile && <dl className="profile-details">
          {profileInputs.map(([key, title]) => <div key={key}><dt>{key === 'websites' ? 'Websites' : title}</dt><dd>{[].concat(profile[key] || []).join(', ') || '—'}</dd></div>)}
        </dl>}
      </section>
    </div>}
  </section>;
}

function ProfileEditor({ profile, uploadReady, onSave, onCancel }) {
  const initial = Object.fromEntries(profileInputs.map(([key]) => [key,
    key === 'websites' ? (Array.isArray(profile.websites) ? profile.websites.join('\n') : '') : profile[key] || ''
  ]));
  const [fields, setFields] = useState(initial);
  const [image, setImage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const changed = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== initial[key]));

  return <form className="stack" onSubmit={async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await saveBusinessProfile(changed, image);
      onSave();
    } catch (error) {
      setError(errorText(error, 'Unable to save changes to the public business profile.'));
    } finally {
      setBusy(false);
    }
  }}>
    <fieldset disabled={busy} className="profile-fields">
      {profileInputs.map(([key, title, limit]) => <label key={key}>{title}
        {['description', 'websites'].includes(key) ? <textarea maxLength={limit} value={fields[key]} onChange={event => setFields(previous => ({ ...previous, [key]: event.target.value }))} /> :
          <input type={key === 'email' ? 'email' : 'text'} maxLength={limit} value={fields[key]} onChange={event => setFields(previous => ({ ...previous, [key]: event.target.value }))} />}
      </label>)}
      {uploadReady && <ImagePicker label="Replace profile picture" image={image} onChange={setImage} disabled={busy} />}
    </fieldset>
    {error && <p className="notice error" role="alert">{error}</p>}
    <div className="toolbar-actions"><button className="secondary" type="button" disabled={busy} onClick={onCancel}>Cancel</button>
      <button className="primary" disabled={busy || (!Object.keys(changed).length && !image)}>{busy ? 'Saving…' : 'Save public profile'}</button>
    </div>
  </form>;
}

export function TemplateEditor({ onSubmitted }) {
  const [fields, setFields] = useState({ name: '', language: 'en_US', category: 'UTILITY', body: '', examples: '', footer: '', quickReplies: '' });
  const [image, setImage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const field = key => ({ value: fields[key], onChange: event => setFields(previous => ({ ...previous, [key]: event.target.value })) });

  return <form className="stack" onSubmit={async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await submitTemplate(fields, image);
      onSubmitted(result);
    } catch (error) {
      setError(errorText(error, 'Unable to submit. Check the library before trying again.'));
    } finally {
      setBusy(false);
    }
  }}>
    <fieldset className="stack" disabled={busy}>
      <label>Template name<input required pattern="[a-z0-9_]+" placeholder="class_reminder" {...field('name')} /></label>
      <label>Category<select {...field('category')}><option value="UTILITY">Utility</option><option value="MARKETING">Marketing</option></select></label>
      <label>Language code<input required maxLength={12} placeholder="en_US" {...field('language')} /></label>
      <label>Message body<textarea required maxLength={1024} placeholder="Hi {{1}}, your class starts at {{2}}." {...field('body')} /></label>
      {/\{\{\s*\d+\s*\}\}/.test(fields.body) && <label>Example for each variable (one per line)<textarea {...field('examples')} /></label>}
      <label>Footer<input maxLength={60} {...field('footer')} /></label>
      <label>Quick reply labels (up to 3, one per line)<textarea {...field('quickReplies')} /></label>
      <ImagePicker label="Sample picture for Meta review" image={image} onChange={setImage} disabled={busy} />
    </fieldset>
    {error && <p className="notice error" role="alert">{error}</p>}
    <button className="primary" disabled={busy}>{busy ? 'Submitting…' : 'Submit for Meta review'}</button>
  </form>;
}

export function TemplateRevision({ template, onSubmitted }) {
  const initialBody = template.components?.find(component => component.type === 'BODY')?.text || '';
  const initialFooter = template.components?.find(component => component.type === 'FOOTER')?.text || '';
  const imageHeader = template.components?.some(component => component.type === 'HEADER' && component.format === 'IMAGE');
  const [body, setBody] = useState(initialBody);
  const [footer, setFooter] = useState(initialFooter);
  const [image, setImage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <form className="stack" onSubmit={async event => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSubmitted(await reviseTemplate(template.id, { name: template.name, language: template.language, body, footer }, image));
    } catch (error) {
      setError(errorText(error, 'Template changes could not be submitted.'));
    } finally {
      setBusy(false);
    }
  }}>
    <p>Keep the existing variables. Meta reviews changes before they can be used.</p>
    <label>Message body<textarea value={body} maxLength={1024} required onChange={event => setBody(event.target.value)} /></label>
    <label>Footer<input value={footer} maxLength={60} onChange={event => setFooter(event.target.value)} /></label>
    {imageHeader && <ImagePicker label="Replace review picture" image={image} onChange={setImage} disabled={busy} />}
    {error && <p className="notice error" role="alert">{error}</p>}
    <button className="primary" disabled={busy || (!image && body === initialBody && footer === initialFooter)}>
      {busy ? 'Submitting…' : 'Submit changes for review'}
    </button>
  </form>;
}
