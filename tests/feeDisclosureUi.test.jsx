import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import OperationFeeFields, { selectedFeeConfig } from '../src/components/OperationFeeFields.jsx';
import TransactionsSection from '../src/components/TransactionsSection.jsx';

const ui = vi.hoisted(() => ({ cursor: 0, state: [], controls: [] }));
vi.mock('react', async importOriginal => {
  const react = await importOriginal();
  return {
  ...react,
  default: { ...react.default, createElement(type, props, ...children) {
    if (typeof type === 'string' && (props?.onChange || props?.onClick)) ui.controls.push({ ...props, children: children[0] });
    return react.default.createElement(type, props, ...children);
  } },
  useState(initial) {
    const index = ui.cursor++;
    if (!(index in ui.state)) ui.state[index] = typeof initial === 'function' ? initial() : initial;
    return [ui.state[index], value => {
      ui.state[index] = typeof value === 'function' ? value(ui.state[index]) : value;
    }];
  },
  };
});
vi.mock('react-router-dom', async importOriginal => ({ ...await importOriginal(), useNavigate: () => () => {} }));

const tags = [{ id: 8, name: 'Servicios bancarios', kind: 'EXPENSE' }];
const feeProps = { id: 'fee', currency: 'VES', amount: 500, currencies: [], tariff: { feeFixed: 14 }, tags, onChange() {} };
const parent = { id: 1, type: 'OUT', accountId: 1, date: '2026-12-02', currency: 'VES', amount: 500, description: 'Compra', feeTransactionId: 2 };
const child = { ...parent, id: 2, amount: 14, description: 'Comisión bancaria', tagId: 8, isOperationFee: true, feeParentTransactionId: 1, feeTransactionId: null };
const history = <TransactionsSection transactions={[child, parent]} accounts={[{ id: 1, name: 'Banco', currency: 'VES' }, { id: 2, name: 'Otra cuenta', currency: 'VES' }]} tags={tags} />;

beforeEach(() => { ui.state = []; });
function render(element) {
  ui.cursor = 0;
  ui.controls = [];
  return renderToStaticMarkup(element);
}

it('shows a collapsed fee with its amount and toggles the controls', () => {
  const value = selectedFeeConfig({ automatic: true, manual: '' }, 8, tags);
  const panel = <OperationFeeFields {...feeProps} value={value} />;
  expect(render(panel)).toMatch(/aria-expanded="false"[^]*Comisión bancaria[^]*14\.00/);
  const toggle = ui.controls.find(control => control['aria-expanded'] === false);
  toggle.onClick();
  expect(render(panel)).toMatch(/aria-expanded="true"[^]*Comisión adicional \/ manual/);
  ui.controls.find(control => control['aria-expanded'] === true).onClick();
  expect(render(panel)).not.toContain('Comisión adicional / manual');
});

it('opens for a positive fee with a missing category and stays closed for a zero fee', () => {
  expect(render(<OperationFeeFields {...feeProps} value={{ automatic: true }} />)).toMatch(/aria-expanded="true"[^]*Categoría de la comisión/);
  expect(render(<OperationFeeFields {...feeProps} value={{ automatic: false }} />)).toMatch(/aria-expanded="false"[^]*0\.00/);
});

it('discloses the linked fee under the net expense without a duplicate row', () => {
  const closed = render(history);
  expect(closed).toContain('-500.00 VES');
  expect(closed).toContain('Comisión 14.00 VES');
  expect(closed).not.toContain('Comisión bancaria');
  ui.controls.find(control => control['aria-label'] === 'Ver comisión bancaria').onClick();
  const opened = render(history);
  expect(opened).toMatch(/aria-label="Ocultar comisión bancaria"[^>]*aria-expanded="true"/);
  expect(opened.match(/Comisión bancaria/g)).toHaveLength(1);
  expect(opened).toMatch(/Comisión bancaria[^]*Servicios bancarios[^]*-14\.00 VES/);
});

it.each(['category', 'search'])('shows a matching fee independently by %s and honors the account filter', mode => {
  render(history);
  const filter = mode === 'category'
    ? ui.controls.find(control => control.id === 'history-category-filter')
    : ui.controls.find(control => control.type === 'text');
  expect(filter).toBeDefined();
  filter.onChange({ target: { value: mode === 'category' ? '8' : 'servicios bancarios' } });
  const result = render(history);
  expect(result.match(/Comisión bancaria/g)).toHaveLength(1);
  expect(result).not.toContain('Compra');
  ui.controls.find(control => control.children === 'CUSTOM').onClick();
  render(history);
  ui.controls.find(control => control.type === 'date').onChange({ target: { value: '2027-01-01' } });
  expect(render(history)).not.toContain('Comisión bancaria');
  ui.controls.find(control => control.children === 'TODO').onClick();
  render(history);
  ui.controls.find(control => control.id === 'history-account-filter').onChange({ target: { value: '2' } });
  expect(render(history)).not.toContain('Comisión bancaria');
});
