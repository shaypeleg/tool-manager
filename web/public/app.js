import MarkdownIt from '/vendor/markdown-it.mjs';
import { createChatMarkdown } from '/chat-markdown.mjs';
import { createFlowView, readChatStream } from '/flow.js';

const markdown = createChatMarkdown(MarkdownIt);
const get = id => document.getElementById(id);
const form = get('composer');
const input = get('message');
const send = get('send');
const reset = get('reset');
const messages = get('messages');
const notice = get('notice');
const welcome = get('welcome');
const sending = get('sending');
const flow = createFlowView();
let pending = false;
let conversationId;

function syncControls() {
  send.disabled = pending || !input.value.trim();
  reset.disabled = pending || !messages.childElementCount;
  sending.hidden = !pending;
}

function showError(message = '') {
  notice.textContent = message;
  notice.hidden = !message;
}

function appendMessage(role, text) {
  const row = document.createElement('li');
  row.className = `message ${role}`;
  const label = document.createElement('span');
  label.className = 'message-label';
  label.textContent = role === 'user' ? 'You' : 'Assistant';
  const body = document.createElement('div');
  body.className = 'message-text';
  if (role === 'assistant') {
    body.classList.add('markdown');
    body.innerHTML = markdown.render(text);
  } else {
    body.textContent = text;
  }
  row.append(label, body);
  messages.append(row);
  welcome.hidden = true;
  get('chat-body').scrollTop = get('chat-body').scrollHeight;
  return row;
}

async function submit(message) {
  if (pending || !message) return;
  pending = true;
  showError();
  const userMessage = appendMessage('user', message);
  input.value = '';
  syncControls();
  flow.begin();
  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ message, conversationId }),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    const data = await readChatStream(response, event => flow.receive(event));
    conversationId = data.conversationId;
    appendMessage('assistant', data.answer);
  } catch (error) {
    flow.fail();
    userMessage.remove();
    welcome.hidden = Boolean(messages.childElementCount);
    input.value = message;
    showError(error instanceof TypeError ? 'Could not reach the local app. Try again.' : error.message);
  } finally {
    pending = false;
    syncControls();
  }
}

input.addEventListener('input', syncControls);
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});
form.addEventListener('submit', event => {
  event.preventDefault();
  void submit(input.value.trim());
});
for (const button of document.querySelectorAll('[data-prompt]')) {
  button.addEventListener('click', () => { void submit(button.dataset.prompt); });
}
reset.addEventListener('click', () => {
  conversationId = undefined;
  messages.replaceChildren();
  welcome.hidden = false;
  input.value = '';
  showError();
  flow.clear();
  syncControls();
  input.focus();
});

try {
  const response = await fetch('/api/status');
  if (!response.ok) throw new Error();
  const { mode } = await response.json();
  get('mode').dataset.mode = mode;
  get('mode-label').textContent = mode === 'watsonx' ? 'WxO · UTCP runtime' : 'Local preview';
} catch {
  get('mode').dataset.mode = 'offline';
  get('mode-label').textContent = 'Local app unavailable';
}
