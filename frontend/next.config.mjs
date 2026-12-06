const API = process.env.API_URL || 'http://127.0.0.1:4000';
export default {
  poweredByHeader: false,
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${API}/api/:path*` }];
  },
};
