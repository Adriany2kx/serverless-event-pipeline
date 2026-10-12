import { z } from 'zod';
async function main() {
  const form = document.querySelector<HTMLFormElement>('#upload');
  const editor = document.querySelector<HTMLTextAreaElement>('#json');
  const file = document.querySelector<HTMLInputElement>('#file');
  const submit = document.querySelector<HTMLButtonElement>('#submit');
  const refresh = document.querySelector<HTMLButtonElement>('#refresh');
  const badge = document.querySelector<HTMLElement>('#status');
  const message = document.querySelector<HTMLElement>('#message');
  const summary = document.querySelector<HTMLElement>('#summary');
  const count = document.querySelector<HTMLElement>('#count');
  const sum = document.querySelector<HTMLElement>('#sum');
  const job = document.querySelector<HTMLElement>('#job');
  const tries = document.querySelector<HTMLElement>('#tries');
  if (!form || !editor || !file || !submit || !refresh || !badge || !message || !summary || !count || !sum || !job || !tries) throw new Error('Missing page elements');
  submit.disabled = true;
  let id = '';
  let busy = false;
  let remaining = 0;
  const show = (title: string, detail: string, state = '') => { badge.textContent = title; badge.dataset.state = state; message.textContent = detail; }
  async function request(path: string, options?: RequestInit): Promise<unknown> {
    const response = await fetch(path, { ...options, signal: AbortSignal.timeout(12000) });
    const data: unknown = await response.json();
    if (!response.ok) { const error = z.object({ error: z.string() }).safeParse(data); throw new Error(error.success ? error.data.error : 'Too many requests. Please wait a moment and try again.'); }
    return data;
  }
  const updateTries = async () => {
    remaining = z.object({ remaining: z.number().int().min(0).max(5) }).parse(await request('/api/tries')).remaining;
    tries.textContent = `${remaining} of 5 shared demo tries remaining. Every upload uses one try.`;
    submit.disabled = busy || remaining === 0;
    if (remaining === 0 && !id) show('Demo full', 'All five demo tries have been used. You can still explore the page.');
  }
  const check = async () => {
    if (!id) return true;
    const result = z.object({ status: z.enum(['pending', 'completed', 'rejected']), count: z.number().optional(), sum: z.number().optional(), reason: z.string().optional() }).parse(await request(`/api/jobs/${id}`));
    if (result.status === 'pending') return false;
    if (result.status === 'completed') { show('Completed', 'Your file was processed successfully.', 'completed'); count.textContent = String(result.count); sum.textContent = String(result.sum); summary.hidden = false; }
    else show('Rejected', result.reason ?? 'The file did not match the expected format.', 'error');
    refresh.hidden = true;
    return true;
  }
  file.addEventListener('change', async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    if (selected.size > 65536) { show('File too large', 'Choose a file smaller than 64 KiB.', 'error'); file.value = ''; return; }
    try { editor.value = await selected.text(); show('Ready', `Selected ${selected.name}.`); } catch { show('Unable to read file', 'Please choose the file again.', 'error'); }
  });
  refresh.addEventListener('click', async () => { try { if (!(await check())) show('Processing', 'Still waiting. You can check again in a moment.'); } catch (error) { show('Unable to check', error instanceof Error ? error.message : 'Please try again.', 'error'); } });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || remaining === 0) return;
    if (new TextEncoder().encode(editor.value).length > 65536) { show('File too large', 'Maximum upload size is 64 KiB.', 'error'); return; }
    busy = true; submit.disabled = true; editor.disabled = true; file.disabled = true; refresh.hidden = true; summary.hidden = true; job.hidden = true; id = '';
    try {
      show('Uploading', 'Sending your JSON file…');
      id = z.object({ id: z.string().regex(/^[a-f0-9]{64}$/) }).parse(await request('/api/upload', { method: 'POST', headers: { 'content-type': 'application/json' }, body: editor.value })).id;
      job.textContent = `Job ${id.slice(0, 12)}`; job.hidden = false;
      show('Processing', 'Your file is in the queue. This usually takes a few seconds.');
      await updateTries();
      for (let attempt = 0; attempt < 30; attempt++) { await new Promise(resolve => setTimeout(resolve, 2500)); if (await check()) return; }
      show('Still processing', 'It is taking longer than usual. Check again in a moment.'); refresh.hidden = false;
    } catch (error) { show('Unable to finish', error instanceof Error ? error.message : 'Please try again.', 'error'); refresh.hidden = !id; }
    finally { busy = false; editor.disabled = false; file.disabled = false; try { await updateTries(); } catch { submit.disabled = true; tries.textContent = 'Unable to check remaining tries. Refresh the page to reconnect.'; } }
  });
  try { await updateTries(); } catch { show('Unable to connect', 'Refresh the page to try again.', 'error'); }
}
void main();
