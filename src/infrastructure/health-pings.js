// Bounded in-memory history of requests to GET /health.
//
// The liveness probe must stay trivial and must never touch Mongo, so the pings
// are kept in a small ring buffer on the instance. The list resets on restart;
// the keep-warm job keeps the instance up, so it normally covers weeks.

const MAX_PINGS = 200;

const pings = [];

const classifySource = (userAgent) => {
  const ua = String(userAgent || "").trim();

  if (!ua) {
    return "unknown";
  }

  if (/github/i.test(ua)) {
    return "GitHub Actions";
  }

  if (/^curl\//i.test(ua)) {
    return "curl";
  }

  if (/render/i.test(ua)) {
    return "Render";
  }

  return ua.length > 80 ? `${ua.slice(0, 77)}...` : ua;
};

const record = ({ status = 200, durationMs = 0, userAgent = "" } = {}) => {
  const ping = {
    at: new Date().toISOString(),
    status: Number(status) || 200,
    durationMs: Math.round((Number(durationMs) || 0) * 10) / 10,
    source: classifySource(userAgent),
  };

  pings.unshift(ping);

  if (pings.length > MAX_PINGS) {
    pings.length = MAX_PINGS;
  }

  return ping;
};

const recent = (limit = 50) => {
  const size = Math.min(Math.max(Number(limit) || 50, 1), MAX_PINGS);
  return pings.slice(0, size);
};

const clear = () => {
  pings.length = 0;
};

module.exports = {
  MAX_PINGS,
  record,
  recent,
  clear,
};
