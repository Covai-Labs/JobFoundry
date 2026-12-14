// Both extension surfaces get the same controls and direct, typed element references.
export function createReviewControls() {
  const panel = document.querySelector<HTMLDetailsElement>('#apply-review');
  if (!panel) throw new Error('Missing application review panel');

  const search = document.createElement('form');
  search.id = 'apply-search';
  const label = document.createElement('label');
  label.htmlFor = 'apply-query';
  label.textContent = 'Find a tracked job';
  const row = document.createElement('div');
  row.className = 'apply-row';
  const query = document.createElement('input');
  query.id = label.htmlFor;
  query.type = 'search';
  query.placeholder = 'Title or company';
  query.maxLength = 120;
  const submit = document.createElement('button');
  submit.className = 'btn btn-secondary';
  submit.type = 'submit';
  submit.textContent = 'Search';
  row.append(query, submit);
  search.append(label, row);

  const picker = document.createElement('label');
  picker.id = 'apply-picker';
  picker.hidden = true;
  const select = document.createElement('select');
  select.id = 'apply-job';
  picker.htmlFor = select.id;
  picker.append('Tracked job', select);

  const scan = document.createElement('button');
  scan.id = 'apply-scan';
  scan.type = 'button';
  scan.className = 'btn btn-secondary';
  scan.textContent = 'Review current tab';
  const message = document.createElement('output');
  message.id = 'apply-message';
  message.textContent =
    'Open a Greenhouse, Lever or Ashby form. Review reads field status without filling or submitting.';
  const warning = document.createElement('p');
  warning.id = 'apply-warning';
  warning.setAttribute('role', 'alert');
  const list = document.createElement('ul');
  list.id = 'apply-fields';
  panel.append(search, picker, scan, message, warning, list);
  return { panel, search, picker, select, query, scan, message, warning, list };
}
