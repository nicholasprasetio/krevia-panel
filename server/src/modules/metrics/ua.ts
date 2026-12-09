/** Tiny User-Agent classifier (browser / OS / device / bot) — no external database needed. */
export interface UaInfo {
  browser: string;
  os: string;
  device: 'desktop' | 'mobile' | 'tablet';
  /** bot name or null for humans */
  bot: string | null;
}

const BOTS: [RegExp, string][] = [
  [/googlebot|google-inspectiontool|googleother|adsbot-google|mediapartners-google/i, 'Googlebot'],
  [/bingbot|bingpreview|msnbot/i, 'Bingbot'],
  [/baiduspider/i, 'Baidu'],
  [/yandex(bot|images)?/i, 'Yandex'],
  [/duckduckbot/i, 'DuckDuckGo'],
  [/ahrefsbot/i, 'AhrefsBot'],
  [/semrushbot/i, 'SemrushBot'],
  [/mj12bot/i, 'MJ12bot'],
  [/dotbot/i, 'DotBot'],
  [/petalbot/i, 'PetalBot'],
  [/bytespider/i, 'Bytespider'],
  [/gptbot|chatgpt-user|oai-searchbot/i, 'OpenAI'],
  [/claudebot|anthropic-ai|claude-web/i, 'Anthropic'],
  [/facebookexternalhit|facebot/i, 'Facebook'],
  [/twitterbot/i, 'Twitterbot'],
  [/whatsapp/i, 'WhatsApp'],
  [/telegrambot/i, 'Telegram'],
  [/applebot/i, 'Applebot'],
  [/uptimerobot|pingdom|statuscake|site24x7|betteruptime|zabbix/i, 'Monitoring uptime'],
  [/curl\/|wget\/|python-requests|python-urllib|go-http-client|libwww-perl|okhttp\/|java\/|httpclient|axios\/|node-fetch|scrapy|headlesschrome/i, 'Skrip/HTTP client'],
  [/bot|crawl|spider|slurp|scan|fetch|monitor/i, 'Bot lain'],
];

const cache = new Map<string, UaInfo>();

export function parseUa(raw: string): UaInfo {
  const ua = raw.length > 400 ? raw.slice(0, 400) : raw;
  const hit = cache.get(ua);
  if (hit) return hit;
  const info = classify(ua);
  if (cache.size > 5000) cache.clear();
  cache.set(ua, info);
  return info;
}

function classify(ua: string): UaInfo {
  if (!ua || ua === '-') return { browser: 'Tidak diketahui', os: 'Tidak diketahui', device: 'desktop', bot: 'Tanpa User-Agent' };
  for (const [re, name] of BOTS) if (re.test(ua)) return { browser: name, os: 'Bot', device: 'desktop', bot: name };
  let os = 'Lainnya';
  if (/windows/i.test(ua)) os = 'Windows';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/iphone|ipad|ipod|cpu (iphone )?os/i.test(ua)) os = 'iOS';
  else if (/cros/i.test(ua)) os = 'ChromeOS';
  else if (/mac os x|macintosh/i.test(ua)) os = 'macOS';
  else if (/linux|x11/i.test(ua)) os = 'Linux';
  let browser = 'Lainnya';
  if (/edg(e|a|ios)?\//i.test(ua)) browser = 'Edge';
  else if (/opr\/|opera/i.test(ua)) browser = 'Opera';
  else if (/samsungbrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/ucbrowser|ucweb/i.test(ua)) browser = 'UC Browser';
  else if (/miuibrowser/i.test(ua)) browser = 'MIUI Browser';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/chrome|crios|chromium/i.test(ua)) browser = 'Chrome';
  else if (/safari/i.test(ua)) browser = 'Safari';
  else if (/trident|msie/i.test(ua)) browser = 'Internet Explorer';
  let device: UaInfo['device'] = 'desktop';
  if (/ipad|tablet|sm-t\d|kindle/i.test(ua) || (/android/i.test(ua) && !/mobile/i.test(ua))) device = 'tablet';
  else if (/mobile|iphone|ipod|android/i.test(ua)) device = 'mobile';
  return { browser, os, device, bot: null };
}
