const raw = process.env.API_URL;
const production = process.env.NODE_ENV === 'production';
if (production && !raw) throw new Error('API_URL is required in production');
const api = new URL(raw || 'http://127.0.0.1:4000');
if (!['http:', 'https:'].includes(api.protocol) || api.username || api.password || api.search || api.hash || api.pathname !== '/') {
  throw new Error('API_URL must be an HTTP(S) origin');
}
if (production && (api.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(api.hostname))) {
  throw new Error('Production API_URL must use a remote HTTPS origin');
}
export default {
  poweredByHeader: false,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${api.origin}/api/:path*` }];
  },
};
