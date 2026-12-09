export function authCallbackHost(value) {
  if (!value) return '';
  const url = URL.parse(value);
  if (url?.protocol !== 'https:' || !/^[a-z0-9.-]+$/u.test(url.hostname) || !url.hostname.includes('.') ||
      url.hostname.endsWith('.') || url.hostname === 'auth.pos-pro.android.invalid' ||
      url.port || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/auth/android' || value !== url.href) {
    throw new Error('VITE_ANDROID_AUTH_CALLBACK_URL must be an HTTPS domain followed by /auth/android.');
  }
  return url.hostname;
}
