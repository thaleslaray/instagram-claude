// 0.10.0: os tokens que a página de contas adiciona. Ficam num item separado do cofre do computador (Keychain: conta `tokens-extras`,
// mesmo serviço `instagram-mcp`; Windows: `tokens-extras.dpapi`), como lista por vírgula. A sincronia do campo da extensão só mexe em
// `token-suat`: nunca neste item. Ordem final dos tokens: primeiro os do campo, depois os da página, na ordem em que foram adicionados.
// Nada aqui mostra ou devolve o valor de um token.

import { createHash } from "node:crypto";
import { gravarNoKeychain } from "./cadastro.ts";
import { CofreKeychain, CONTA_TOKENS_EXTRAS, lerTokensDoCofre, SEPARADOR_DE_TOKENS, separarTokens, SERVICO_KEYCHAIN, conferirNomeKeychain, type Cofre } from "./cofre.ts";
import { apagarDoCofreDoWindows, caminhoDosExtrasNoWindows, CofreWindows, gravarNoCofreDoWindows } from "./cofre-windows.ts";
import { ehBaseLocal, type Config } from "./config.ts";
import { log } from "./log.ts";
import { registrar } from "./segredos.ts";
import { executarReal, type Executor } from "./sistema.ts";

export interface ArmazemDeExtras {
  /** Os tokens adicionados pela página, na ordem em que entraram. Vazio quando não há nenhum. */
  ler(): Promise<string[]>;
  /** Troca a lista inteira. Lista vazia apaga o item. */
  gravar(tokens: readonly string[]): Promise<void>;
}

/** Em memória: os testes, o autoteste e a Graph falsa (nunca toca o cofre de verdade). */
export class ArmazemDeExtrasEmMemoria implements ArmazemDeExtras {
  #tokens: string[];
  constructor(tokens: readonly string[] = []) {
    this.#tokens = [...tokens];
    for (const t of tokens) registrar(t);
  }
  async ler(): Promise<string[]> {
    return [...this.#tokens];
  }
  async gravar(tokens: readonly string[]): Promise<void> {
    for (const t of tokens) registrar(t);
    this.#tokens = [...tokens];
  }
}

export class ArmazemDeExtrasKeychain implements ArmazemDeExtras {
  readonly #executar: Executor;
  readonly #servico: string;
  constructor(opcoes: { executar?: Executor; servico?: string } = {}) {
    this.#executar = opcoes.executar ?? executarReal;
    this.#servico = conferirNomeKeychain(opcoes.servico ?? SERVICO_KEYCHAIN);
  }
  async ler(): Promise<string[]> {
    return separarTokens((await new CofreKeychain({ executar: this.#executar, servico: this.#servico }).ler(CONTA_TOKENS_EXTRAS)) ?? "").tokens;
  }
  async gravar(tokens: readonly string[]): Promise<void> {
    if (tokens.length > 0) return gravarNoKeychain(CONTA_TOKENS_EXTRAS, tokens.join(SEPARADOR_DE_TOKENS), { executar: this.#executar, servico: this.#servico });
    // 44 = o item já não existe: tudo certo.
    const r = await this.#executar("security", ["delete-generic-password", "-s", this.#servico, "-a", CONTA_TOKENS_EXTRAS]);
    if (r.codigo !== 0 && r.codigo !== 44) throw new Error(`O security recusou apagar ${CONTA_TOKENS_EXTRAS} (código ${r.codigo}).`);
  }
}

export class ArmazemDeExtrasWindows implements ArmazemDeExtras {
  readonly #executar: Executor;
  readonly #caminho: string;
  constructor(opcoes: { executar?: Executor; caminho?: string } = {}) {
    this.#executar = opcoes.executar ?? executarReal;
    this.#caminho = opcoes.caminho ?? caminhoDosExtrasNoWindows();
  }
  async ler(): Promise<string[]> {
    return separarTokens((await new CofreWindows({ executar: this.#executar, caminho: this.#caminho }).ler(CONTA_TOKENS_EXTRAS)) ?? "").tokens;
  }
  async gravar(tokens: readonly string[]): Promise<void> {
    const opcoes = { executar: this.#executar, caminho: this.#caminho, conta: CONTA_TOKENS_EXTRAS };
    if (tokens.length > 0) return gravarNoCofreDoWindows(tokens.join(SEPARADOR_DE_TOKENS), opcoes);
    await apagarDoCofreDoWindows(opcoes);
  }
}

/** O armazém da instalação: com a Graph falsa em 127.0.0.1, em memória; senão o cofre do sistema (Mac ou Windows). */
export function escolherArmazemDeExtras(config: Config, executar?: Executor, plataforma: string = process.platform): ArmazemDeExtras {
  if (ehBaseLocal(config.graphBase)) return new ArmazemDeExtrasEmMemoria();
  if (plataforma === "win32") return new ArmazemDeExtrasWindows(executar ? { executar } : {});
  return new ArmazemDeExtrasKeychain(executar ? { executar } : {});
}

export interface ListaDeTokens {
  /** Todos os tokens, na ordem: os do campo da extensão e depois os da página. Sem repetidos. */
  tokens: string[];
  /** Quantos dos primeiros vêm do campo da extensão. */
  doCampo: number;
}

/**
 * A lista que vale agora: os tokens do campo (cofre) e depois os da página (armazém), sem repetir. Se o armazém não puder ser lido,
 * seguem só os do campo (a falha vai para o log, sem valor nenhum).
 */
export async function lerListaDeTokens(cofre: Cofre, armazem: ArmazemDeExtras): Promise<ListaDeTokens> {
  const campo = await lerTokensDoCofre(cofre);
  let extras: string[] = [];
  try {
    extras = await armazem.ler();
  } catch (erro) {
    log(`[instagram-mcp] não consegui ler os tokens adicionados pela página de contas: ${erro instanceof Error ? erro.message : String(erro)}`);
  }
  const tokens = [...campo];
  for (const t of extras) if (!tokens.includes(t)) tokens.push(t);
  for (const t of tokens) registrar(t);
  return { tokens, doCampo: campo.length };
}

/** Um identificador curto de um token, que não revela o token: serve para a página apontar qual remover. */
export const refDoToken = (token: string): string => createHash("sha256").update(token).digest("hex").slice(0, 16);
