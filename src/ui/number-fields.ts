import { settings, type Settings } from '../core/settings';
import { el, toast } from './dom';

export interface FieldSpec {
  key: keyof Settings;
  label: string;
  min: number;
  max: number;
  step?: number;
  suffix: string;
}

const apply = (key: keyof Settings, value: number) => settings.patch({ [key]: value } as Partial<Settings>);

/**
 * A grid of number settings, each saved as its field is left. An entry out of
 * range is refused and the value in force shown again. The fields follow the
 * settings, so a reset or a restored backup shows at once.
 */
export function buildNumberFields(
  fields: readonly FieldSpec[],
  save: (key: keyof Settings, value: number) => void = apply,
): HTMLElement {
  const grid = el('div', { class: 'field-grid' });
  const inputs = fields.map((field) => {
    const input = el('input', {
      type: 'number', min: String(field.min), max: String(field.max), step: String(field.step ?? 1),
      dataset: { setting: field.key }, attrs: { 'aria-label': field.label },
    }) as HTMLInputElement;
    input.addEventListener('change', () => {
      const value = input.value.trim() === '' ? NaN : Number(input.value);
      if (!Number.isFinite(value) || value < field.min || value > field.max) {
        show();
        toast(`${field.label} must be between ${field.min} and ${field.max}`, 'error');
        return;
      }
      save(field.key, value);
    });
    grid.append(el('div', { class: 'field' }, [
      el('label', { text: field.label }), input, el('div', { class: 'suffix', text: field.suffix }),
    ]));
    return input;
  });
  const show = () => inputs.forEach((input, i) => { input.value = String(settings.current[fields[i].key]); });
  show();
  // Only a field whose own value changed, so typing in one is never wiped by another setting.
  let before = settings.current;
  settings.on('change', (now) => {
    inputs.forEach((input, i) => { if (before[fields[i].key] !== now[fields[i].key]) input.value = String(now[fields[i].key]); });
    before = now;
  });
  return grid;
}
