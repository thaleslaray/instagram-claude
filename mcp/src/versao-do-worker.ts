// A versão do Worker (webhook-fila/) contra a do conector: o conector avisa, sem bloquear nada, quando o Worker publicado está atrasado.
// Comparação de semver simples (X.Y.Z). Um Worker de antes da 0.11.1 não manda `versao` em `GET /estado`.

import { VERSAO_SERVIDOR } from "./versao.ts";

/** A primeira versão cujo Worker informa a própria versão. */
export const PRIMEIRA_VERSAO_COM_NUMERO = "0.11.1";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** -1, 0 ou 1; `null` se algum dos dois não for X.Y.Z. */
export function compararVersoes(a: string, b: string): -1 | 0 | 1 | null {
  const pa = SEMVER.exec(a.trim());
  const pb = SEMVER.exec(b.trim());
  if (!pa || !pb) return null;
  for (let i = 1; i <= 3; i++) {
    const x = Number(pa[i]);
    const y = Number(pb[i]);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** O aviso curto quando o Worker não traz versão (ou traz uma ilegível) ou traz uma menor que a do conector; `null` quando está em dia (ou é mais novo). */
export function avisoDeWorkerAtrasado(versaoDoWorker: unknown, versaoDoConector: string = VERSAO_SERVIDOR): string | null {
  const lida = typeof versaoDoWorker === "string" ? versaoDoWorker.trim() : "";
  const comparacao = SEMVER.test(lida) ? compararVersoes(lida, versaoDoConector) : null;
  if (comparacao !== null && comparacao >= 0) return null;
  const doWorker = comparacao === null ? `de antes da ${PRIMEIRA_VERSAO_COM_NUMERO}` : `da versão ${lida}`;
  return `O teu Worker é ${doWorker}, e o conector é da ${versaoDoConector}. Publique o Worker de novo para ter as novidades (peça: "atualizar o Worker").`;
}
