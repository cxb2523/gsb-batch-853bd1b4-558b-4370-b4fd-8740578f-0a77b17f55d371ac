// The links on a profile, so people who meet in town can find each other outside it.
// Pure: the room checks them before saving (worker/social.js), and the profile screen runs the same
// rules to say what is wrong before sending (src/social.js).
//
// Three, all optional:
//   github    true shows the account's own GitHub login, the one proven at login (nobody can type
//             someone else's); off by default, since a login is shown to its owner only
//   linkedin  only the end of linkedin.com/in/<handle>: the address is always LinkedIn's
//   site      any https address, cut to its origin and path: not an IP, a port, a password in the
//             address, a link shortener, a local-only name, or a name the word filter refuses
// The word filter is passed in by the room (worker/moderation.js), so its list stays out of the browser:
// the profile screen checks everything else, and the room checks it all again.

export const SITE_MAX = 100; // characters of the site's address
const LINKEDIN = /^[a-z0-9][a-z0-9-]{1,98}[a-z0-9]$/;
// a shortener hides where a link goes: on a profile it has to say it
const SHORTENERS = new Set("bit.ly tinyurl.com t.co goo.gl is.gd ow.ly buff.ly cutt.ly rebrand.ly shorturl.at tiny.cc rb.gy t.ly s.id lnkd.in".split(" "));
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const LOCAL = /\.(localhost|local|internal|lan|home|arpa|test|invalid|example)$/; // names that only mean something on one network

/** The address of a LinkedIn handle. */
export const linkedinUrl = (handle) => `https://www.linkedin.com/in/${handle}`;
/** The address of a GitHub login. */
export const githubUrl = (login) => `https://github.com/${login}`;

/**
 * Checks what the owner typed.
 * @param {{github?: boolean, linkedin?: string, site?: string}} input
 * @param {(name: string) => boolean} [refused] the word filter (badName); the room always passes it
 * @returns {{links: {github: boolean, linkedin: string, site: string}} | {error: string}}
 *   empty strings for what was left out
 */
export function cleanLinks(input, refused = () => false) {
  const github = input?.github === true;
  const linkedin = cleanLinkedin(input?.linkedin, refused);
  if (linkedin === null) return { error: "that linkedin is not valid: only the part after linkedin.com/in/" };
  const site = cleanSite(input?.site, refused);
  if (site === null) return { error: "that site is not allowed: use an https address of your own (no ip, port or short link)" };
  return { links: { github, linkedin, site } };
}

// "", a handle, or the whole address pasted ("https://www.linkedin.com/in/ana-dev/") -> "ana-dev"; null when not valid
function cleanLinkedin(raw, refused) {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string" || raw.length > 200) return null;
  const handle = raw.trim().toLowerCase().replace(/^(https?:\/\/)?([a-z]{2,3}\.)?linkedin\.com\/in\//, "").replace(/[/?#].*$/, "");
  if (!handle) return "";
  return LINKEDIN.test(handle) && !refused(handle) ? handle : null;
}

// "", or the site's https address without what comes after the path; null when not allowed
function cleanSite(raw, refused) {
  if (raw == null || raw === "") return "";
  if (typeof raw !== "string" || raw.length > 300) return null;
  let text = raw.trim();
  if (!text) return "";
  if (/[\s\\]/.test(text)) return null; // the URL parser would quietly drop a line break or turn a backslash into a slash
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = "https://" + text; // "ana.dev" means https://ana.dev
  let url;
  try { url = new URL(text); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!host.includes(".") || host.endsWith(".") || IPV4.test(host) || host.startsWith("[") || LOCAL.test(host)) return null;
  if (SHORTENERS.has(host.replace(/^www\./, "")) || refused(host)) return null;
  const site = (url.origin + url.pathname).replace(/\/$/, "");
  return site.length <= SITE_MAX ? site : null;
}

/** What a profile shows of the saved links. The login is only there when its owner chose to show it. */
export function shownLinks(saved, login) {
  return {
    ...(saved?.github && login && !login.startsWith("-gone-") && { github: login }),
    ...(saved?.linkedin && { linkedin: saved.linkedin }),
    ...(saved?.site && { site: saved.site }),
  };
}
