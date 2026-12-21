/** The platform's token service, fixed to the `prod` environment (ADR-0010). */
export const TOKEN_URL = 'https://token.svc.prod.osaas.io/servicetoken';

/** Open Replay's own service id on the platform: the token Strom sends back when it downloads a local file is minted for it (#240). */
export const SERVICE_ID = 'eyevinn-open-replay';

/** A service token and when it expires (seconds since the epoch, as the token service reports it). */
export interface ServiceToken {
  token: string;
  expiry: number;
}

/**
 * Exchanges the OSC access token for a short-lived token for `serviceId`. Not cached: a caller that wants a cache keeps its own. The token service
 * answers badly now and then, so a failure is retried (five attempts, `retryDelayMs` apart) before the last error is thrown.
 */
export async function exchangeServiceToken(accessToken: string, serviceId: string, retryDelayMs = 800): Promise<ServiceToken> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-pat-jwt': `Bearer ${accessToken}` },
        body: JSON.stringify({ serviceId }),
      });
      if (!res.ok) throw new Error(`token service answered ${res.status}`);
      return (await res.json()) as ServiceToken;
    } catch (err) {
      if (attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }
}
