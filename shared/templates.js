const placeholders = (text = '') => [...new Set(
    [...text.matchAll(/{{\s*([\w]+)\s*}}/g)].map(match => match[1])
)];

export function describeTemplate(template) {
    const groups = [];
    let unsupported = null;
    for (const component of template.components || []) {
        if (component.type === 'BODY' || (component.type === 'HEADER' && component.format === 'TEXT')) {
            const type = component.type.toLowerCase();
            const variables = placeholders(component.text);
            if (template.parameter_format !== 'NAMED') variables.sort((a, b) => Number(a) - Number(b));
            groups.push({
                type,
                fields: variables.map(variable => ({
                    key: `${type}.${variable}`, label: `${component.type} · ${variable}`, variable, kind: 'text'
                }))
            });
        } else if (component.type === 'HEADER' && ['IMAGE', 'VIDEO', 'DOCUMENT'].includes(component.format)) {
            const kind = component.format.toLowerCase();
            groups.push({ type: 'header', fields: [{ key: 'header.media', label: `${component.format} HTTPS URL`, kind }] });
        } else if (component.type === 'BUTTONS') {
            for (const [index, button] of (component.buttons || []).entries()) {
                if (button.type === 'QUICK_REPLY') {
                    groups.push({ type: 'button', sub_type: 'quick_reply', index: String(index), fields: [
                        { key: `button.${index}`, label: `Reply payload · ${button.text}`, kind: 'payload', initial: button.text }
                    ] });
                } else if (button.type === 'URL' && placeholders(button.url).length) {
                    groups.push({ type: 'button', sub_type: 'url', index: String(index), fields: [
                        { key: `button.${index}`, label: `URL suffix · ${button.text}`, kind: 'text' }
                    ] });
                } else if (!['URL', 'PHONE_NUMBER'].includes(button.type)) {
                    unsupported = `${button.type} button`;
                }
            }
        } else if (component.type !== 'FOOTER') {
            unsupported = component.format || component.type;
        }
    }
    return { groups, fields: groups.flatMap(group => group.fields), unsupported };
}

export function templatePreview(template, values = {}) {
    return (template.components || []).flatMap(component => {
        if (component.type === 'BUTTONS') return (component.buttons || []).map(button => button.text).filter(Boolean);
        if (!component.text) return [];
        return [component.text.replace(/{{\s*([\w]+)\s*}}/g, (original, key) => (
            typeof values[`${component.type.toLowerCase()}.${key}`] === 'string'
                ? values[`${component.type.toLowerCase()}.${key}`].trim() || original
                : original
        ))];
    }).join('\n');
}

export function buildTemplateComponents(template, values, { imageId } = {}) {
    const { groups, unsupported } = describeTemplate(template);
    if (unsupported) throw new Error(`This template uses ${unsupported}, which this composer does not support yet.`);
    return groups.filter(group => group.fields.length).map(({ fields, ...component }) => ({
        ...component,
        parameters: fields.map(field => {
            if (field.kind === 'image' && imageId) return { type: 'image', image: { id: imageId } };
            const value = typeof values[field.key] === 'string' ? values[field.key].trim() : '';
            if (!value) throw new Error(`Enter ${field.label}.`);
            if (field.kind === 'text') {
                const named = template.parameter_format === 'NAMED' && field.variable;
                return { type: 'text', text: value, ...(named ? { parameter_name: field.variable } : {}) };
            }
            if (field.kind === 'payload') return { type: 'payload', payload: value };
            let url;
            try { url = new URL(value); } catch { throw new Error(`Enter a valid HTTPS link for ${field.label}.`); }
            if (url.protocol !== 'https:' || url.username || url.password) throw new Error(`Enter a public HTTPS link for ${field.label}.`);
            return { type: field.kind, [field.kind]: { link: url.href } };
        })
    }));
}
