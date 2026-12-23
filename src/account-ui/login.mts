function requireElement<T extends HTMLElement>(id: string, elementType: { new (): T }): T {
  const element = document.getElementById(id);
  if (!(element instanceof elementType)) throw Error('登录页结构不完整。');
  return element;
}
const form = requireElement('login', HTMLFormElement),
  scope = requireElement('session', HTMLElement),
  status = requireElement('status', HTMLElement),
  email = requireElement('email', HTMLInputElement),
  password = requireElement('password', HTMLInputElement),
  logout = requireElement('logout', HTMLButtonElement);
const login = form.querySelector('button');
if (!login) throw Error('登录页结构不完整。');
class LoginNotice extends Error {
  readonly checkCredentials: boolean;
  constructor(text: string, checkCredentials = false) {
    super(text);
    this.checkCredentials = checkCredentials;
  }
}
const statusUnknown = '暂时无法确认登录状态。请检查网络后刷新页面。';
const message = (error: unknown) => (error instanceof LoginNotice ? error.message : statusUnknown);

async function refresh() {
  const response = await fetch('/api/account/status');
  if (!response.ok) throw new LoginNotice(statusUnknown);
  const value: unknown = await response.json();
  if (
    !value ||
    typeof value !== 'object' ||
    !('authenticated' in value) ||
    typeof value.authenticated !== 'boolean'
  )
    throw new LoginNotice(statusUnknown);
  form.hidden = value.authenticated;
  scope.hidden = !value.authenticated;
}
async function submit(path: string, body: object) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (response.ok) return;
  if (response.status === 429) throw new LoginNotice('请求过于频繁，请稍后再试。');
  // The same guidance covers all rejected credentials and account states.
  // Never expose the authentication provider's response or guess which field failed.
  if (path === '/api/auth/sign-in/email' && response.status === 401)
    throw new LoginNotice('登录操作未完成。请核对账号邮箱和密码，再试一次。', true);
  throw new LoginNotice(statusUnknown);
}
const stillAtAction = (...controls: HTMLElement[]) =>
  !document.activeElement ||
  document.activeElement === document.body ||
  controls.some((control) => control === document.activeElement);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (login.disabled) return;
  login.disabled = true;
  status.textContent = '';
  try {
    await submit('/api/auth/sign-in/email', { email: email.value, password: password.value });
    await refresh();
    if (!scope.hidden && stillAtAction(login, password))
      scope.querySelector<HTMLAnchorElement>('a')?.focus();
  } catch (error) {
    status.textContent = message(error);
    if (error instanceof LoginNotice && error.checkCredentials && stillAtAction(login, password))
      password.focus();
  } finally {
    password.value = '';
    login.disabled = false;
  }
});
logout.addEventListener('click', async () => {
  if (logout.disabled) return;
  logout.disabled = true;
  status.textContent = '';
  try {
    await submit('/api/auth/sign-out', {});
    await refresh();
    if (!form.hidden && stillAtAction(logout)) email.focus();
  } catch (error) {
    status.textContent = message(error);
  } finally {
    logout.disabled = false;
  }
});
refresh().catch((error: unknown) => {
  status.textContent = message(error);
});
