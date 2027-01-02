/** Signing in with a passkey on the issuer's own form: the browser's side of WebAuthn, over `/oauth/passkey`. */

const bytes = (text: string): ArrayBuffer => {
  const plain = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(plain, (one) => one.charCodeAt(0)).buffer;
};
const text = (data: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(data))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function asked<T>(body: object): Promise<T> {
  const answer = await fetch('/oauth/passkey', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const said = await answer.json().catch(() => null) as (T & { error?: { message?: string } }) | null;
  if (!answer.ok || !said) throw new Error(said?.error?.message ?? 'The sign-in service is not answering. Try again in a minute.');
  return said;
}

interface Options { challenge: string; rpId: string; timeout: number; userVerification: UserVerificationRequirement }

/** Ask the person's device for a passkey and sign in with it. Gives the address to go on to, or null when they closed the prompt. */
export async function passkeySignIn(challenge: string): Promise<string | null> {
  const { options } = await asked<{ options: Options }>({ challenge });
  let found: PublicKeyCredential | null;
  try {
    found = await navigator.credentials.get({ publicKey: { ...options, challenge: bytes(options.challenge), allowCredentials: [] } }) as PublicKeyCredential | null;
  } catch (problem) {
    if (problem instanceof DOMException && problem.name === 'NotAllowedError') return null;
    throw problem;
  }
  if (!found) return null;
  const response = found.response as AuthenticatorAssertionResponse;
  const credential = {
    id: found.id, rawId: text(found.rawId), type: found.type,
    response: {
      clientDataJSON: text(response.clientDataJSON), authenticatorData: text(response.authenticatorData),
      signature: text(response.signature), userHandle: response.userHandle ? text(response.userHandle) : null,
    },
  };
  return (await asked<{ redirect_to: string }>({ challenge, credential })).redirect_to;
}
