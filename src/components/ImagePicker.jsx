import { useEffect, useState } from 'react';

export default function ImagePicker({ label, image, onChange, disabled }) {
  const [selection, setSelection] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => () => {
    if (selection) URL.revokeObjectURL(selection.url);
  }, [selection]);

  return <div className="picture-picker">
    <label>{label} <small>JPG or PNG, up to 5 MB</small>
      <input type="file" accept="image/jpeg,image/png" disabled={disabled} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 5 * 1024 * 1024) {
          setError('Choose a JPG or PNG image up to 5 MB.');
          return;
        }
        setError('');
        setSelection({ file, url: URL.createObjectURL(file) });
        onChange(file);
      }} />
    </label>
    {error && <p className="notice error" role="alert">{error}</p>}
    {image && selection?.file === image && <div className="picture-preview">
      <img src={selection.url} alt="Selected picture preview" />
      <button type="button" className="text-button" disabled={disabled} onClick={() => { setSelection(null); onChange(null); }}>Remove picture</button>
    </div>}
  </div>;
}
