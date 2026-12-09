// 0.10.0: a ficha do cliente. Um texto livre por conta ("não fala preço por DM", "trata por você"), guardado no computador do dono em
// `contas/<id>/ficha.md`, ao lado dos outros arquivos da conta. Quem cuida de vários clientes lê a ficha antes de escrever por uma conta
// (ig_ficha) e segue. Sem formulário: é uma nota local, não muda nada na Meta.

import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pastaDaConta } from "./config.ts";
import type { Contexto } from "./contexto.ts";

export const MAXIMO_DA_FICHA = 4_000;

/** A pasta de dados do conector: a mesma onde mora o configuracao.json. */
const pastaDeDadosDe = (base: Contexto): string => dirname(base.caminhoConfiguracao);

export const caminhoDaFicha = (base: Contexto, contaId: string): string => join(pastaDaConta(contaId, pastaDeDadosDe(base)), "ficha.md");

/** O texto da ficha, ou null quando a conta não tem (arquivo ausente, vazio ou ilegível). */
export function lerFicha(base: Contexto, contaId: string): string | null {
  try {
    const texto = readFileSync(caminhoDaFicha(base, contaId), "utf8");
    return texto.trim() === "" ? null : texto;
  } catch {
    return null;
  }
}

export const temFicha = (base: Contexto, contaId: string): boolean => lerFicha(base, contaId) !== null;

/** Grava a ficha (substitui a de antes). Texto vazio apaga a ficha. Devolve o tamanho em caracteres. */
export function gravarFicha(base: Contexto, contaId: string, texto: string): number {
  const letras = [...texto].length;
  if (letras > MAXIMO_DA_FICHA) throw new Error(`A ficha tem ${letras.toLocaleString("pt-BR")} caracteres; o máximo é ${MAXIMO_DA_FICHA.toLocaleString("pt-BR")}. Encurte e tente de novo. Nada foi guardado.`);
  const caminho = caminhoDaFicha(base, contaId);
  if (texto.trim() === "") {
    if (existsSync(caminho)) rmSync(caminho, { force: true });
    // A pasta da conta fica só se tiver outra coisa dentro (rmdir recusa pasta cheia).
    try {
      rmdirSync(dirname(caminho));
    } catch {
      /* cheia ou já não existe */
    }
    return 0;
  }
  mkdirSync(dirname(caminho), { recursive: true, mode: 0o700 });
  const temporario = `${caminho}.${process.pid}.tmp`;
  writeFileSync(temporario, texto, { encoding: "utf8", mode: 0o600 });
  renameSync(temporario, caminho);
  return letras;
}
