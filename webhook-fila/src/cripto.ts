// Peças de criptografia do Worker, todas em cima do Web Crypto (o mesmo em Workers e no Node dos testes):
// - comparação em tempo constante e HMAC-SHA256 (assinatura da Meta e assinatura das rotas de administração);
// - cifra do token do Instagram guardado no Durable Object: AES-GCM com chave derivada (HKDF-SHA256) do ADMIN_SECRET.
//   Quem cifra e decifra é o Worker; o Durable Object só guarda o texto cifrado e nunca vê o segredo.

const enc = new TextEncoder();
const dec = new TextDecoder();

export function hex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function paraBase64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function deBase64(texto: string): Uint8Array<ArrayBuffer> {
  const s = atob(texto);
  const bytes = new Uint8Array(new ArrayBuffer(s.length));
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

/** Comparação em tempo constante: tira o SHA-256 dos dois lados (tamanho fixo) e faz XOR. */
export async function iguaisConstante(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!;
  return diff === 0;
}

/** HMAC-SHA256 em hexadecimal minúsculo. */
export async function hmacHex(segredo: string, mensagem: string): Promise<string> {
  const chave = await crypto.subtle.importKey("raw", enc.encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", chave, enc.encode(mensagem)));
}

/** A assinatura do webhook da Meta: `sha256=` + HMAC do corpo bruto com o APP_SECRET. */
export async function assinaturaValida(segredo: string | undefined, corpo: string, cabecalho: string | null): Promise<boolean> {
  if (!segredo || !cabecalho || !cabecalho.startsWith("sha256=")) return false;
  return iguaisConstante(`sha256=${await hmacHex(segredo, corpo)}`, cabecalho.toLowerCase());
}

/** O texto que o conector assina nas rotas de administração: método, caminho (com a query), corpo bruto e carimbo de hora. */
export const mensagemDaAssinaturaAdmin = (metodo: string, caminho: string, corpo: string, carimbo: string): string => `${metodo.toUpperCase()}\n${caminho}\n${corpo}\n${carimbo}`;

// ---- o token cifrado ----

const SAL = enc.encode("instagram-webhook-fila/v1");
const INFO = enc.encode("token-do-instagram");

async function chaveDoToken(segredo: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey("raw", enc.encode(segredo), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: SAL, info: INFO }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Cifra o texto com AES-GCM (IV novo a cada vez). Devolve `v1.<iv>.<cifrado>` em base64. */
export async function cifrar(segredo: string, texto: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await chaveDoToken(segredo), enc.encode(texto)));
  return `v1.${paraBase64(iv)}.${paraBase64(cifrado)}`;
}

/** Decifra o que `cifrar` fez. Segredo trocado ou texto adulterado: null (nunca lança). */
export async function decifrar(segredo: string, blob: string): Promise<string | null> {
  try {
    const [versao, iv, cifrado] = blob.split(".");
    if (versao !== "v1" || !iv || !cifrado) return null;
    const aberto = await crypto.subtle.decrypt({ name: "AES-GCM", iv: deBase64(iv) }, await chaveDoToken(segredo), deBase64(cifrado));
    return dec.decode(aberto);
  } catch {
    return null;
  }
}
