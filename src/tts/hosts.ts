/**
 * The text of a listening test is copyrighted, so it may only be sent to models we run ourselves.
 * A hostname that is not obviously ours is refused rather than trusted: loopback, private networks,
 * the tailnet (Tailscale's 100.64.0.0/10 and `*.ts.net`), in-cluster names and `.local`. Anything
 * else needs an explicit entry in SELF_HOSTED_HOSTS (a comma-separated list of host names or `.suffix`es).
 */

function ipv4(host: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? (parts as [number, number, number, number]) : null;
}

export function isSelfHostedHost(hostname: string, extra: readonly string[] = []): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const v4 = ipv4(host);
  if (v4) {
    const [a, b] = v4;
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  if (host.includes(":")) return host === "::1" || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".svc") || host.endsWith(".svc.cluster.local") || host.endsWith(".ts.net")) return true;
  return extra.some((e) => {
    const x = e.trim().toLowerCase();
    return x !== "" && (x.startsWith(".") ? host.endsWith(x) : host === x);
  });
}

/** Throws unless `url` points at something we host. `name` is the setting it came from, for the message. */
export function assertSelfHosted(url: string, name: string, env: Record<string, string | undefined> = process.env): void {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error(`${name} is not a URL: ${url}`);
  }
  const extra = (env.SELF_HOSTED_HOSTS ?? "").split(",");
  if (!isSelfHostedHost(host, extra)) {
    throw new Error(`${name} points at ${host}, which is not one of our own hosts: listening transcripts are copyrighted and only go to self-hosted models (add the host to SELF_HOSTED_HOSTS if it really is ours)`);
  }
}
